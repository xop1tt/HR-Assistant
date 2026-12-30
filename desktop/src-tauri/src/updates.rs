//! Обновления: манифест канала, проверка записи о файле, скачивание со сверкой размера и SHA-256.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Url};
use tokio::io::AsyncWriteExt;

use crate::{
    applog, engine,
    install::{mode_of, UpdateMode},
    net::http_client,
    settings::Channel,
    state::{emit_state, now, set_phase, AppState, Pending, Phase, UpdateInfo},
};

/// Манифесты каналов публикует workflow «Update manifests».
const MANIFEST_URL: &str = "https://xop1tt.github.io/HR-Assistant/updates/desktop/{channel}.json";
/// Установщики скачиваются только отсюда: релизы этого репозитория на GitHub.
const DOWNLOAD_PREFIX: &str = "https://github.com/xop1tt/HR-Assistant/releases/download/";
const MAX_MANIFEST: usize = 1024 * 1024;
const MAX_INSTALLER: u64 = 600 * 1024 * 1024;
/// Платформа в манифесте обновления: программа выпускается только для Windows x64.
const PLATFORM: &str = "windows-x86_64";

/// Манифест канала (update.json релиза, см. scripts/release/desktop_manifest.py).
#[derive(Debug, Deserialize)]
pub struct Manifest {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub pub_date: Option<String>,
    #[serde(default)]
    pub platforms: HashMap<String, Asset>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Asset {
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

#[cfg(debug_assertions)]
const DEBUG_DOWNLOAD_PREFIX: &str = "HRA_DEBUG_DOWNLOAD_PREFIX";
#[cfg(debug_assertions)]
const DEBUG_MANIFEST_URL: &str = "HRA_DEBUG_MANIFEST_URL";

fn download_prefix() -> String {
    // Отладочная сборка: адрес манифеста и источник установщиков можно подменить для проверки.
    #[cfg(debug_assertions)]
    if let Ok(p) = std::env::var(DEBUG_DOWNLOAD_PREFIX) {
        return p;
    }
    DOWNLOAD_PREFIX.to_string()
}

fn manifest_url(channel: Channel) -> String {
    #[cfg(debug_assertions)]
    if let Ok(u) = std::env::var(DEBUG_MANIFEST_URL) {
        return u.replace("{channel}", channel.as_str());
    }
    MANIFEST_URL.replace("{channel}", channel.as_str())
}

pub mod semver_like {
    pub use semver::Version;
}

/// Пускать ли обновление в выбранном канале: только новее текущей версии, а в
/// стабильном канале — только стабильные версии.
pub fn accept_update(
    channel: Channel,
    current: &semver_like::Version,
    update: &semver_like::Version,
) -> bool {
    update > current && (channel == Channel::Beta || update.pre.is_empty())
}

/// Проверка записи манифеста до скачивания: адрес только из релизов репозитория,
/// SHA-256 в виде 64 шестнадцатеричных цифр, разумный размер. Возвращает имя файла.
pub fn check_asset(asset: &Asset, prefix: &str) -> Result<String, String> {
    let bad = |what: &str| Err(format!("Манифест обновления отклонён: {what}"));
    let Some(rest) = asset.url.strip_prefix(prefix) else {
        return bad("файл не из релизов GitHub этого репозитория");
    };
    if Url::parse(&asset.url).is_err()
        || rest.contains("..")
        || rest.contains('?')
        || rest.contains('#')
    {
        return bad("неверный адрес файла");
    }
    let name = rest.rsplit('/').next().unwrap_or("");
    let name_ok = !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !name_ok || rest.matches('/').count() != 1 {
        return bad("неверное имя файла");
    }
    if asset.sha256.len() != 64
        || !asset
            .sha256
            .chars()
            .all(|c| matches!(c, '0'..='9' | 'a'..='f'))
    {
        return bad("нет контрольной суммы SHA-256");
    }
    if asset.size == 0 || asset.size > MAX_INSTALLER {
        return bad("неверный размер файла");
    }
    Ok(name.to_string())
}

async fn fetch_manifest(client: &reqwest::Client, url: &str) -> Result<Manifest, String> {
    let mut resp = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?;
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_MANIFEST {
            return Err("манифест слишком большой".into());
        }
    }
    serde_json::from_slice(&body).map_err(|e| format!("неверный манифест: {e}"))
}

/// Скачать файл в dir/name, сверяя размер и SHA-256. Неполный или чужой файл удаляется.
async fn download_verified(
    client: &reqwest::Client,
    asset: &Asset,
    dir: &Path,
    name: &str,
    mut progress: impl FnMut(u64, u64),
) -> Result<PathBuf, String> {
    let _ = tokio::fs::remove_dir_all(dir).await; // прежние скачанные версии больше не нужны
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| e.to_string())?;
    let part = dir.join(format!("{name}.part"));
    let dest = dir.join(name);
    let result = async {
        let mut resp = client
            .get(&asset.url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| e.to_string())?;
        if resp.content_length().is_some_and(|n| n != asset.size) {
            return Err("размер файла не совпадает с манифестом".to_string());
        }
        let mut file = tokio::fs::File::create(&part)
            .await
            .map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut done = 0u64;
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            done += chunk.len() as u64;
            if done > asset.size {
                return Err("файл больше, чем указано в манифесте".to_string());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            progress(done, asset.size);
        }
        file.sync_all().await.map_err(|e| e.to_string())?;
        if done != asset.size {
            return Err("файл скачан не полностью".to_string());
        }
        if engine::hex(&hasher.finalize()) != asset.sha256 {
            return Err("контрольная сумма SHA-256 не совпала".to_string());
        }
        drop(file);
        tokio::fs::rename(&part, &dest)
            .await
            .map_err(|e| e.to_string())
    }
    .await;
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(e);
    }
    Ok(dest)
}

/// Проверить канал; скачать, если включено автоскачивание или download=true.
pub async fn check(app: AppHandle, force_download: bool) {
    let st = app.state::<AppState>();
    if mode_of(&st) == UpdateMode::Off || st.checking.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = check_inner(&app, force_download).await;
    if let Err(e) = &result {
        applog::warn!("Обновления: {e}");
    }
    if let Err(e) = result {
        set_phase(&app, |u| {
            u.phase = if u.pending.is_some() {
                Phase::Ready
            } else {
                Phase::Idle
            };
            u.error = e;
            u.last_check = Some(now());
        });
    }
    app.state::<AppState>()
        .checking
        .store(false, Ordering::SeqCst);
}

#[allow(clippy::too_many_lines)] // один сценарий: проверить, скачать, сверить, поставить
async fn check_inner(app: &AppHandle, force_download: bool) -> Result<(), String> {
    let (channel, auto) = {
        let s = app.state::<AppState>().settings.lock().unwrap().clone();
        (s.channel, s.auto_download)
    };
    // Программу поставил администратор: обновление скачивать незачем, поставить его можно только с правами
    // администратора. Программа лишь сообщает о новой версии.
    let notify_only = mode_of(&app.state::<AppState>()) == UpdateMode::Notify;
    let (auto, force_download) = if notify_only {
        (false, false)
    } else {
        (auto, force_download)
    };
    set_phase(app, |u| {
        u.phase = Phase::Checking;
        u.error.clear();
    });
    let client = http_client(app)?;
    let manifest = fetch_manifest(&client, &manifest_url(channel))
        .await
        .map_err(|e| format!("Не удалось проверить обновления: {e}"))?;

    // Канал могли сменить, пока шла проверка: результат старого канала не нужен.
    if app.state::<AppState>().settings.lock().unwrap().channel != channel {
        set_phase(app, |u| u.phase = Phase::Idle);
        return Ok(());
    }

    let current = app.package_info().version.clone();
    let remote = semver::Version::parse(manifest.version.trim_start_matches('v'))
        .map_err(|_| "Манифест обновления отклонён: неверный номер версии".to_string())?;
    if !accept_update(channel, &current, &remote) {
        set_phase(app, |u| {
            u.available = None;
            u.last_check = Some(now());
            u.phase = if u.pending.is_some() {
                Phase::Ready
            } else {
                Phase::Idle
            };
        });
        return Ok(());
    }
    let asset = manifest
        .platforms
        .get(PLATFORM)
        .cloned()
        .ok_or_else(|| format!("В версии {remote} нет файла для этой системы"))?;
    let name = check_asset(&asset, &download_prefix())?;
    let version = remote.to_string();
    applog::info!(
        "Обновления: в канале {} доступна версия {version}",
        channel.as_str()
    );
    let info = UpdateInfo {
        version: version.clone(),
        notes: manifest.notes.clone(),
        date: manifest.pub_date.clone(),
    };
    let already = {
        let st = app.state::<AppState>();
        let u = st.upd.lock().unwrap();
        u.pending.as_ref().is_some_and(|p| p.version == version)
    };
    if already || !(auto || force_download) {
        set_phase(app, |u| {
            u.available = Some(info);
            u.last_check = Some(now());
            u.phase = if u.pending.is_some() {
                Phase::Ready
            } else {
                Phase::Idle
            };
        });
        return Ok(());
    }

    set_phase(app, |u| {
        u.available = Some(info);
        u.last_check = Some(now());
        u.phase = Phase::Downloading;
        u.pending = None;
        u.downloaded = 0;
        u.total = Some(asset.size);
    });
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("updates");
    let progress_app = app.clone();
    let mut last_emit = 0u64;
    let path = download_verified(&client, &asset, &dir, &name, move |done, total| {
        {
            let st = progress_app.state::<AppState>();
            let mut u = st.upd.lock().unwrap();
            u.downloaded = done;
            u.total = Some(total);
        }
        if done - last_emit > 512 * 1024 {
            last_emit = done;
            emit_state(&progress_app);
        }
    })
    .await
    .map_err(|e| format!("Обновление не скачано или не прошло проверку: {e}"))?;
    applog::info!("Обновления: версия {version} скачана, SHA-256 совпала");
    set_phase(app, |u| {
        u.pending = Some(Pending { version, path });
        u.phase = Phase::Ready;
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{block, chunked, client, response, serve, temp_dir};
    use semver_like::Version;
    use std::fs;

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn stable_channel_never_takes_beta() {
        assert!(accept_update(Channel::Stable, &v("0.2.0"), &v("0.2.1")));
        assert!(!accept_update(
            Channel::Stable,
            &v("0.2.0"),
            &v("0.3.0-beta.1")
        ));
        assert!(!accept_update(Channel::Stable, &v("0.2.0"), &v("0.2.0")));
        assert!(!accept_update(Channel::Stable, &v("0.2.0"), &v("0.1.9")));
    }

    #[test]
    fn beta_channel_takes_newer_beta_and_stable() {
        assert!(accept_update(
            Channel::Beta,
            &v("0.2.0"),
            &v("0.3.0-beta.1")
        ));
        assert!(accept_update(
            Channel::Beta,
            &v("0.3.0-beta.1"),
            &v("0.3.0-beta.2")
        ));
        assert!(accept_update(
            Channel::Beta,
            &v("0.3.0-beta.2"),
            &v("0.3.0")
        ));
        assert!(!accept_update(
            Channel::Beta,
            &v("0.3.0"),
            &v("0.3.0-beta.9")
        ));
    }

    fn asset(url: &str, sha: &str, size: u64) -> Asset {
        Asset {
            url: url.into(),
            sha256: sha.into(),
            size,
        }
    }

    #[test]
    fn assets_only_from_this_repo_releases() {
        let sha = "a".repeat(64);
        let ok = format!(
            "{DOWNLOAD_PREFIX}v0.2.0-beta.1/HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe"
        );
        assert_eq!(
            check_asset(&asset(&ok, &sha, 10), DOWNLOAD_PREFIX).unwrap(),
            "HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe"
        );
        for url in [
            "https://github.com/someone/HR-Assistant/releases/download/v1.0.0/x.exe".to_string(),
            "http://github.com/xop1tt/HR-Assistant/releases/download/v1.0.0/x.exe".to_string(),
            "https://github.com.evil.ru/xop1tt/HR-Assistant/releases/download/v1.0.0/x.exe"
                .to_string(),
            format!("{DOWNLOAD_PREFIX}v1.0.0/../../x.exe"),
            format!("{DOWNLOAD_PREFIX}v1.0.0/x.exe?y=1"),
            format!("{DOWNLOAD_PREFIX}x.exe"),
            format!("{DOWNLOAD_PREFIX}v1.0.0/a b.exe"),
        ] {
            assert!(
                check_asset(&asset(&url, &sha, 10), DOWNLOAD_PREFIX).is_err(),
                "{url}"
            );
        }
    }

    #[test]
    fn assets_need_sha256_and_size() {
        let url = format!("{DOWNLOAD_PREFIX}v1.0.0/x.exe");
        assert!(check_asset(&asset(&url, "", 10), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"A".repeat(64), 10), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"a".repeat(63), 10), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"a".repeat(64), 0), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(
            &asset(&url, &"a".repeat(64), MAX_INSTALLER + 1),
            DOWNLOAD_PREFIX
        )
        .is_err());
    }

    #[test]
    fn manifest_parses_release_format() {
        let m: Manifest = serde_json::from_str(
            r#"{"version":"0.2.0-beta.1","notes":"n","pub_date":"2026-12-09T00:00:00Z",
            "platforms":{"windows-x86_64":{"url":"u","sha256":"s","size":1}}}"#,
        )
        .unwrap();
        assert_eq!(m.version, "0.2.0-beta.1");
        assert_eq!(m.platforms["windows-x86_64"].size, 1);
        let empty: Manifest = serde_json::from_str(r#"{"version":"0.0.0"}"#).unwrap();
        assert!(empty.platforms.is_empty());
    }

    #[test]
    fn sha256_hex() {
        assert_eq!(
            engine::hex(&Sha256::digest(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    const FILE: &[u8] = b"installer";

    fn file_asset(url: &str, body: &[u8]) -> Asset {
        asset(url, &engine::hex(&Sha256::digest(body)), body.len() as u64)
    }

    #[test]
    fn verified_download_replaces_older_versions() {
        let dir = temp_dir("download");
        fs::write(dir.join("old-setup.exe"), b"old").unwrap();
        let server = serve(vec![response(200, FILE)]);
        let mut seen = vec![];
        let path = block(download_verified(
            &client(),
            &file_asset(&server.base, FILE),
            &dir,
            "setup.exe",
            |done, total| seen.push((done, total)),
        ))
        .unwrap();
        assert_eq!(path, dir.join("setup.exe"));
        assert_eq!(fs::read(&path).unwrap(), FILE);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        assert_eq!(seen.last(), Some(&(9, 9)));
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Подменённый, лишний или оборванный файл не остаётся на диске: устанавливать его нельзя.
    #[test]
    fn wrong_download_is_deleted() {
        let cases = [
            (
                response(200, b"installEr"),
                "контрольная сумма SHA-256 не совпала",
            ),
            (
                response(200, b"installer+"),
                "размер файла не совпадает с манифестом",
            ),
            (
                chunked(b"installer+"),
                "файл больше, чем указано в манифесте",
            ),
            (chunked(b"instal"), "файл скачан не полностью"),
            (response(404, b""), "404"),
        ];
        for (answer, expected) in cases {
            let dir = temp_dir("download-wrong");
            let server = serve(vec![answer]);
            let error = block(download_verified(
                &client(),
                &file_asset(&server.base, FILE),
                &dir,
                "setup.exe",
                |_, _| {},
            ))
            .unwrap_err();
            assert!(error.contains(expected), "{error}");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "{expected}");
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn manifest_is_read_with_limits() {
        let good = br#"{"version":"0.8.0","platforms":{"windows-x86_64":{"url":"u","sha256":"s","size":1}}}"#;
        let server = serve(vec![
            response(200, good),
            response(200, b"<html>"),
            response(200, &vec![b' '; MAX_MANIFEST + 1]),
            response(500, b""),
        ]);
        let get = || block(fetch_manifest(&client(), &server.base));
        assert_eq!(get().unwrap().version, "0.8.0");
        for expected in ["неверный манифест", "манифест слишком большой", "500"]
        {
            let error = get().map(|m| m.version).unwrap_err();
            assert!(error.contains(expected), "{error}");
        }
    }
}
