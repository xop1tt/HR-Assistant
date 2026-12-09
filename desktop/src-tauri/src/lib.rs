//! Настольный клиент AI-ассистента рекрутера.
//!
//! Главное окно открывает веб-интерфейс сервера компании (данные и ИИ остаются на сервере).
//! Окно «Настройки» — локальная страница программы: адрес сервера, канал обновлений
//! (стабильный по умолчанию, бета только по выбору пользователя) и автоскачивание.
//!
//! Обновления: манифест канала с GitHub Pages, установщик только из GitHub Releases этого
//! репозитория и только по HTTPS. Программа сверяет размер и SHA-256 скачанного файла с
//! манифестом и без совпадения его не предлагает. Установку запускает пользователь.
//! Цифровой подписи обновлений нет: целостность держится на учётной записи GitHub и HTTPS
//! (см. docs/RELEASING.md). В стабильном канале бета-версии отклоняются, даже если их
//! подсунут в манифест.

use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Emitter, Manager, Runtime, State, Url, WebviewUrl, WebviewWindowBuilder, Wry,
};
use tauri_plugin_opener::OpenerExt;

/// Манифесты каналов публикует workflow «Update manifests».
const MANIFEST_URL: &str = "https://xop1tt.github.io/HR-Assistant/updates/desktop/{channel}.json";
/// Установщики скачиваются только отсюда: релизы этого репозитория на GitHub.
const DOWNLOAD_PREFIX: &str = "https://github.com/xop1tt/HR-Assistant/releases/download/";
const MAX_MANIFEST: usize = 1024 * 1024;
const MAX_INSTALLER: u64 = 600 * 1024 * 1024;
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
const MAIN: &str = "main";
const SETTINGS: &str = "settings";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Beta,
}

impl Channel {
    fn as_str(self) -> &'static str {
        match self {
            Channel::Stable => "stable",
            Channel::Beta => "beta",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub server_url: String,
    pub channel: Channel,
    pub auto_download: bool,
}

impl Default for Settings {
    fn default() -> Self {
        // Стабильный канал по умолчанию: на бету пользователь переходит только сам.
        Self { server_url: String::new(), channel: Channel::Stable, auto_download: true }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Idle,
    Checking,
    Downloading,
    Ready,
    Installing,
}

#[derive(Clone, Debug, Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
    date: Option<String>,
}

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

/// Чем устанавливается скачанный файл.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    /// Установщик NSIS: программа запускает его и закрывается.
    WindowsSetup,
    /// Образ диска: программа открывает его, приложение перетаскивают в «Программы».
    MacDmg,
    /// AppImage: программа заменяет свой файл и перезапускается.
    AppImage,
    /// Пакет deb: открывается в центре приложений.
    Deb,
}

impl Kind {
    fn current() -> Option<(Kind, &'static str)> {
        if cfg!(target_os = "windows") {
            Some((Kind::WindowsSetup, "windows-x86_64"))
        } else if cfg!(target_os = "macos") {
            Some((Kind::MacDmg, "macos-universal"))
        } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            if std::env::var_os("APPIMAGE").is_some() {
                Some((Kind::AppImage, "linux-x86_64-appimage"))
            } else {
                Some((Kind::Deb, "linux-x86_64-deb"))
            }
        } else {
            None
        }
    }

    fn label(self) -> &'static str {
        match self {
            Kind::WindowsSetup => "Установить и перезапустить",
            Kind::MacDmg => "Открыть образ диска",
            Kind::AppImage => "Заменить и перезапустить",
            Kind::Deb => "Открыть пакет для установки",
        }
    }
}

struct Pending {
    version: String,
    path: PathBuf,
    kind: Kind,
}

struct UpdState {
    phase: Phase,
    available: Option<UpdateInfo>,
    error: String,
    last_check: Option<u64>,
    downloaded: u64,
    total: Option<u64>,
    pending: Option<Pending>,
}

pub struct AppState {
    settings: Mutex<Settings>,
    upd: Mutex<UpdState>,
    config_path: PathBuf,
    checking: AtomicBool,
    install_item: Mutex<Option<MenuItem<Wry>>>,
    /// Почему не удалось открыть сервер (пусто, если всё в порядке).
    server_error: Mutex<String>,
    /// Идёт проверка подключения к серверу.
    connecting: AtomicBool,
}

#[derive(Clone, Serialize)]
struct StateOut {
    app_version: String,
    settings: Settings,
    updates_supported: bool,
    install_label: String,
    phase: Phase,
    available: Option<UpdateInfo>,
    error: String,
    last_check: Option<u64>,
    downloaded: u64,
    total: Option<u64>,
    ready_version: Option<String>,
    server_error: String,
    connecting: bool,
}

fn download_prefix() -> String {
    // Отладочная сборка: адрес манифеста и источник установщиков можно подменить для проверки.
    #[cfg(debug_assertions)]
    if let Ok(p) = std::env::var("HRA_DEBUG_DOWNLOAD_PREFIX") {
        return p;
    }
    DOWNLOAD_PREFIX.to_string()
}

fn manifest_url(channel: Channel) -> String {
    #[cfg(debug_assertions)]
    if let Ok(u) = std::env::var("HRA_DEBUG_MANIFEST_URL") {
        return u.replace("{channel}", channel.as_str());
    }
    MANIFEST_URL.replace("{channel}", channel.as_str())
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Адрес сервера: https, либо http только для localhost (разработка).
pub fn validate_server_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    let url = Url::parse(raw).map_err(|_| "Неверный адрес сервера".to_string())?;
    let local = matches!(url.host_str(), Some("localhost") | Some("127.0.0.1"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("Адрес сервера должен начинаться с https://".into()),
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err("Неверный адрес сервера".into());
    }
    let mut s = url.origin().ascii_serialization();
    let path = url.path().trim_end_matches('/');
    s.push_str(path);
    Ok(s)
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// Пускать ли обновление в выбранном канале: только новее текущей версии, а в
/// стабильном канале — только стабильные версии.
pub fn accept_update(channel: Channel, current: &semver_like::Version, update: &semver_like::Version) -> bool {
    update > current && (channel == Channel::Beta || update.pre.is_empty())
}

pub mod semver_like {
    pub use semver::Version;
}

/// Проверка записи манифеста до скачивания: адрес только из релизов репозитория,
/// SHA-256 в виде 64 шестнадцатеричных цифр, разумный размер. Возвращает имя файла.
pub fn check_asset(asset: &Asset, prefix: &str) -> Result<String, String> {
    let bad = |what: &str| Err(format!("Манифест обновления отклонён: {what}"));
    let Some(rest) = asset.url.strip_prefix(prefix) else {
        return bad("файл не из релизов GitHub этого репозитория");
    };
    if Url::parse(&asset.url).is_err() || rest.contains("..") || rest.contains('?') || rest.contains('#') {
        return bad("неверный адрес файла");
    }
    let name = rest.rsplit('/').next().unwrap_or("");
    let name_ok = !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !name_ok || rest.matches('/').count() != 1 {
        return bad("неверное имя файла");
    }
    if asset.sha256.len() != 64 || !asset.sha256.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')) {
        return bad("нет контрольной суммы SHA-256");
    }
    if asset.size == 0 || asset.size > MAX_INSTALLER {
        return bad("неверный размер файла");
    }
    Ok(name.to_string())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn ensure_crypto() {
    // ring помечен устаревшим только из-за отсутствия постквантовых алгоритмов; aws-lc
    // требует cmake и усложняет сборку под три системы.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default(); // уже установлен — не ошибка
}

/// Текст ошибки reqwest вместе с причинами (сертификат, отказ в соединении, DNS и т. п.).
fn describe(e: &reqwest::Error) -> String {
    let mut parts = vec![e.to_string()];
    let mut src = std::error::Error::source(e);
    while let Some(s) = src {
        let t = s.to_string();
        if !parts.iter().any(|p| p.contains(&t)) {
            parts.push(t);
        }
        src = s.source();
    }
    parts.join(": ")
}

/// Отвечает ли сервер по адресу из настроек. Без этой проверки при недоступном сервере
/// или неверном сертификате главное окно остаётся просто белым.
async fn probe_server(app: &AppHandle, url: &str) -> Result<(), String> {
    ensure_crypto();
    let client = reqwest::Client::builder()
        .user_agent(format!("HR-Assistant-Desktop/{}", app.package_info().version))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(url).send().await.map_err(|e| describe(&e))?;
    let status = resp.status();
    if status.is_server_error() || status == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("сервер ответил {status}"));
    }
    Ok(())
}

/// Открыть сервер в главном окне, если он отвечает; иначе — окно настроек с причиной.
async fn connect(app: AppHandle, url: String) {
    let st = app.state::<AppState>();
    if st.connecting.swap(true, Ordering::SeqCst) {
        return;
    }
    st.server_error.lock().unwrap().clear();
    emit_state(&app);
    let result = match probe_server(&app, &url).await {
        Ok(()) => open_main(&app, &url).map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    if let Err(e) = result {
        *st.server_error.lock().unwrap() = format!("Не удалось открыть {url}: {e}");
        if let Some(w) = app.get_webview_window(MAIN) {
            let _ = w.hide();
        }
        let _ = open_settings(&app);
    }
    st.connecting.store(false, Ordering::SeqCst);
    emit_state(&app);
}

fn http_client(app: &AppHandle) -> Result<reqwest::Client, String> {
    // Только HTTPS, в том числе при переадресации GitHub на хранилище файлов.
    let https_only = !cfg!(debug_assertions);
    ensure_crypto();
    reqwest::Client::builder()
        .user_agent(format!("HR-Assistant-Desktop/{}", app.package_info().version))
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::custom(move |a| {
            if a.previous().len() >= 5 {
                a.error("слишком много переадресаций")
            } else if https_only && a.url().scheme() != "https" {
                a.error("переадресация не на HTTPS")
            } else {
                a.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

async fn fetch_manifest(client: &reqwest::Client, url: &str) -> Result<Manifest, String> {
    let mut resp = client.get(url).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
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
    let _ = fs::remove_dir_all(dir); // прежние скачанные версии больше не нужны
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let part = dir.join(format!("{name}.part"));
    let dest = dir.join(name);
    let result = async {
        let mut resp =
            client.get(&asset.url).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
        if resp.content_length().is_some_and(|n| n != asset.size) {
            return Err("размер файла не совпадает с манифестом".to_string());
        }
        let mut file = fs::File::create(&part).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut done = 0u64;
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            done += chunk.len() as u64;
            if done > asset.size {
                return Err("файл больше, чем указано в манифесте".to_string());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            progress(done, asset.size);
        }
        file.sync_all().map_err(|e| e.to_string())?;
        if done != asset.size {
            return Err("файл скачан не полностью".to_string());
        }
        if hex(&hasher.finalize()) != asset.sha256 {
            return Err("контрольная сумма SHA-256 не совпала".to_string());
        }
        fs::rename(&part, &dest).map_err(|e| e.to_string())
    }
    .await;
    if let Err(e) = result {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    Ok(dest)
}

fn load_settings(path: &PathBuf) -> Settings {
    fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_settings_file(path: &PathBuf, s: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(s).unwrap()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn snapshot(app: &AppHandle, st: &AppState) -> StateOut {
    let settings = st.settings.lock().unwrap().clone();
    let u = st.upd.lock().unwrap();
    StateOut {
        app_version: app.package_info().version.to_string(),
        settings,
        updates_supported: Kind::current().is_some(),
        install_label: Kind::current().map(|(k, _)| k.label()).unwrap_or("").to_string(),
        phase: u.phase,
        available: u.available.clone(),
        error: u.error.clone(),
        last_check: u.last_check,
        downloaded: u.downloaded,
        total: u.total,
        ready_version: u.pending.as_ref().map(|p| p.version.clone()),
        server_error: st.server_error.lock().unwrap().clone(),
        connecting: st.connecting.load(Ordering::SeqCst),
    }
}

fn emit_state(app: &AppHandle) {
    let st = app.state::<AppState>();
    let out = snapshot(app, &st);
    let ready = out.ready_version.clone();
    if let Some(item) = st.install_item.lock().unwrap().as_ref() {
        let _ = item.set_enabled(ready.is_some() && out.phase == Phase::Ready);
        let _ = item.set_text(match &ready {
            Some(v) => format!("Установить обновление {v}"),
            None => "Нет готовых обновлений".to_string(),
        });
    }
    #[cfg(debug_assertions)]
    eprintln!("update-state: {:?} available={:?} ready={:?} error={:?} server_error={:?}", out.phase,
              out.available.as_ref().map(|a| &a.version), out.ready_version, out.error, out.server_error);
    let _ = app.emit("update-state", out);
}

fn set_phase(app: &AppHandle, f: impl FnOnce(&mut UpdState)) {
    {
        let st = app.state::<AppState>();
        let mut u = st.upd.lock().unwrap();
        f(&mut u);
    }
    emit_state(app);
}

/// Проверить канал; скачать, если включено автоскачивание или download=true.
async fn check(app: AppHandle, force_download: bool) {
    let st = app.state::<AppState>();
    if st.checking.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = check_inner(&app, force_download).await;
    if let Err(e) = result {
        set_phase(&app, |u| {
            u.phase = if u.pending.is_some() { Phase::Ready } else { Phase::Idle };
            u.error = e;
            u.last_check = Some(now());
        });
    }
    app.state::<AppState>().checking.store(false, Ordering::SeqCst);
}

async fn check_inner(app: &AppHandle, force_download: bool) -> Result<(), String> {
    let Some((kind, platform)) = Kind::current() else {
        return Err("Для этой системы автоматических обновлений нет. Скачайте программу со страницы релизов".into());
    };
    let (channel, auto) = {
        let s = app.state::<AppState>().settings.lock().unwrap().clone();
        (s.channel, s.auto_download)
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
            u.phase = if u.pending.is_some() { Phase::Ready } else { Phase::Idle };
        });
        return Ok(());
    }
    let asset = manifest
        .platforms
        .get(platform)
        .cloned()
        .ok_or_else(|| format!("В версии {remote} нет файла для этой системы"))?;
    let name = check_asset(&asset, &download_prefix())?;
    let version = remote.to_string();
    let info = UpdateInfo { version: version.clone(), notes: manifest.notes.clone(), date: manifest.pub_date.clone() };
    let already = {
        let st = app.state::<AppState>();
        let u = st.upd.lock().unwrap();
        u.pending.as_ref().map(|p| p.version == version).unwrap_or(false)
    };
    if already || !(auto || force_download) {
        set_phase(app, |u| {
            u.available = Some(info);
            u.last_check = Some(now());
            u.phase = if u.pending.is_some() { Phase::Ready } else { Phase::Idle };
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
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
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
    set_phase(app, |u| {
        u.pending = Some(Pending { version, path, kind });
        u.phase = Phase::Ready;
    });
    Ok(())
}

fn open_main(app: &AppHandle, server_url: &str) -> tauri::Result<()> {
    let url: Url = server_url.parse().map_err(|_| tauri::Error::InvalidWebviewUrl("server_url"))?;
    if let Some(w) = app.get_webview_window(MAIN) {
        w.navigate(url)?;
        w.show()?;
        return w.set_focus();
    }
    let base = url.clone();
    let base_nw = url.clone();
    let opener = app.clone();
    let opener_nw = app.clone();
    let downloads = app.path().download_dir().ok();
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .title("AI-ассистент рекрутера")
        .inner_size(1280.0, 860.0)
        .min_inner_size(960.0, 640.0)
        // Внутри окна — только сервер компании; остальные ссылки открываются в браузере.
        .on_navigation(move |u| {
            if same_origin(u, &base) {
                return true;
            }
            if matches!(u.scheme(), "http" | "https" | "mailto") {
                let _ = opener.opener().open_url(u.as_str(), None::<&str>);
            }
            false
        })
        .on_new_window(move |u, _features| {
            if !same_origin(&u, &base_nw) && matches!(u.scheme(), "http" | "https" | "mailto") {
                let _ = opener_nw.opener().open_url(u.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_w, event| {
            if let DownloadEvent::Requested { url, destination } = event {
                if let Some(dir) = &downloads {
                    let name = destination
                        .file_name()
                        .map(|n| n.to_owned())
                        .or_else(|| url.path_segments().and_then(|mut s| s.next_back()).map(|n| n.into()))
                        .unwrap_or_else(|| "download".into());
                    *destination = dir.join(name);
                }
            }
            true
        })
        .build()?;
    Ok(())
}

fn open_settings<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(SETTINGS) {
        w.show()?;
        return w.set_focus();
    }
    WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App("settings.html".into()))
        .title("Настройки")
        .inner_size(580.0, 800.0)
        .min_inner_size(480.0, 520.0)
        .build()?;
    Ok(())
}

#[tauri::command]
fn get_state(app: AppHandle, state: State<'_, AppState>) -> StateOut {
    snapshot(&app, &state)
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> Result<StateOut, String> {
    let server_url = validate_server_url(&settings.server_url)?;
    let new = Settings { server_url, ..settings };
    let old = state.settings.lock().unwrap().clone();
    save_settings_file(&state.config_path, &new).map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;
    *state.settings.lock().unwrap() = new.clone();

    if new.channel != old.channel {
        // Скачанное для другого канала больше не предлагаем.
        let mut u = state.upd.lock().unwrap();
        u.pending = None;
        u.available = None;
        u.error.clear();
        if u.phase == Phase::Ready {
            u.phase = Phase::Idle;
        }
    }
    // Подключаемся заново при новом адресе или если прошлая попытка не удалась.
    let retry = !state.server_error.lock().unwrap().is_empty();
    if !new.server_url.is_empty() && (new.server_url != old.server_url || retry) {
        tauri::async_runtime::spawn(connect(app.clone(), new.server_url.clone()));
    }
    if new.channel != old.channel || (new.auto_download && !old.auto_download) {
        tauri::async_runtime::spawn(check(app.clone(), false));
    }
    emit_state(&app);
    Ok(snapshot(&app, &state))
}

#[tauri::command]
fn check_now(app: AppHandle, download: bool) {
    tauri::async_runtime::spawn(check(app, download));
}

#[tauri::command]
fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    install(&app, &state)
}

fn install(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let pending = {
        let mut u = state.upd.lock().unwrap();
        if u.phase != Phase::Ready || u.pending.is_none() {
            return Err("Нет скачанного обновления".into());
        }
        u.phase = Phase::Installing;
        u.error.clear();
        u.pending.take().unwrap()
    };
    emit_state(app);
    match run_installer(app, &pending) {
        Ok(true) => app.exit(0), // установщик запущен или файл заменён: программа закрывается
        Ok(false) => {
            // Образ диска или пакет открыт: дальше установку завершает пользователь.
            set_phase(app, |u| {
                u.pending = Some(pending);
                u.phase = Phase::Ready;
            });
        }
        Err(e) => {
            let msg = format!("Не удалось установить обновление: {e}. Файл: {}", pending.path.display());
            set_phase(app, |u| {
                u.pending = Some(pending);
                u.phase = Phase::Ready;
                u.error = msg.clone();
            });
            return Err(msg);
        }
    }
    Ok(())
}

/// Запустить установку. true — программе нужно закрыться (или она уже перезапускается).
fn run_installer(app: &AppHandle, p: &Pending) -> Result<bool, String> {
    match p.kind {
        Kind::WindowsSetup => {
            std::process::Command::new(&p.path).spawn().map_err(|e| e.to_string())?;
            Ok(true)
        }
        Kind::MacDmg | Kind::Deb => {
            app.opener().open_path(p.path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())?;
            Ok(false)
        }
        Kind::AppImage => {
            let target = PathBuf::from(std::env::var_os("APPIMAGE").ok_or("программа запущена не из AppImage")?);
            let tmp = target.with_extension("AppImage.new");
            fs::copy(&p.path, &tmp).map_err(|e| format!("нет доступа к {}: {e}", target.display()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
            }
            fs::rename(&tmp, &target).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                e.to_string()
            })?;
            std::process::Command::new(&target).spawn().map_err(|e| e.to_string())?;
            Ok(true)
        }
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<(Menu<Wry>, MenuItem<Wry>)> {
    let settings = MenuItem::with_id(app, "settings", "Настройки…", true, Some("CmdOrCtrl+,"))?;
    let install = MenuItem::with_id(app, "install", "Нет готовых обновлений", false, None::<&str>)?;
    let check = MenuItem::with_id(app, "check", "Проверить обновления", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "Обновить страницу", true, Some("CmdOrCtrl+R"))?;
    let browser = MenuItem::with_id(app, "browser", "Открыть сервер в браузере", true, None::<&str>)?;
    let app_menu = Submenu::with_items(
        app,
        "HR Assistant",
        true,
        &[
            &settings,
            &check,
            &install,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::quit(app, Some("Выйти"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Правка",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("Отменить"))?,
            &PredefinedMenuItem::redo(app, Some("Повторить"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Вырезать"))?,
            &PredefinedMenuItem::copy(app, Some("Копировать"))?,
            &PredefinedMenuItem::paste(app, Some("Вставить"))?,
            &PredefinedMenuItem::select_all(app, Some("Выделить всё"))?,
        ],
    )?;
    let view = Submenu::with_items(app, "Вид", true, &[&reload, &browser])?;
    Ok((Menu::with_items(app, &[&app_menu, &edit, &view])?, install))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![get_state, save_settings, check_now, install_update])
        .setup(|app| {
            let handle = app.handle().clone();
            let config_path = app.path().app_config_dir()?.join("settings.json");
            let settings = load_settings(&config_path);
            let (menu, install_item) = build_menu(&handle)?;
            app.set_menu(menu)?;
            app.manage(AppState {
                settings: Mutex::new(settings.clone()),
                upd: Mutex::new(UpdState {
                    phase: Phase::Idle,
                    available: None,
                    error: String::new(),
                    last_check: None,
                    downloaded: 0,
                    total: None,
                    pending: None,
                }),
                config_path,
                checking: AtomicBool::new(false),
                install_item: Mutex::new(Some(install_item)),
                server_error: Mutex::new(String::new()),
                connecting: AtomicBool::new(false),
            });
            if settings.server_url.is_empty() {
                open_settings(&handle)?; // первый запуск: спросить адрес сервера
            } else {
                tauri::async_runtime::spawn(connect(handle.clone(), settings.server_url.clone()));
            }
            // Фоновая проверка канала: через 20 с после запуска и дальше раз в 6 часов.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(FIRST_CHECK_DELAY).await;
                loop {
                    check(handle.clone(), false).await;
                    tokio::time::sleep(CHECK_EVERY).await;
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "settings" => {
                let _ = open_settings(app);
            }
            "check" => {
                tauri::async_runtime::spawn(check(app.clone(), false));
                let _ = open_settings(app);
            }
            "install" => {
                let st = app.state::<AppState>();
                let _ = install(app, &st);
            }
            "browser" => {
                let url = app.state::<AppState>().settings.lock().unwrap().server_url.clone();
                if url.is_empty() {
                    let _ = open_settings(app);
                } else {
                    let _ = app.opener().open_url(url, None::<&str>);
                }
            }
            "reload" => {
                if let Some(w) = app.get_webview_window(MAIN) {
                    let _ = w.eval("location.reload()");
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running HR Assistant");
}

#[cfg(test)]
mod tests {
    use super::*;
    use semver_like::Version;

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn stable_channel_never_takes_beta() {
        assert!(accept_update(Channel::Stable, &v("0.2.0"), &v("0.2.1")));
        assert!(!accept_update(Channel::Stable, &v("0.2.0"), &v("0.3.0-beta.1")));
        assert!(!accept_update(Channel::Stable, &v("0.2.0"), &v("0.2.0")));
        assert!(!accept_update(Channel::Stable, &v("0.2.0"), &v("0.1.9")));
    }

    #[test]
    fn beta_channel_takes_newer_beta_and_stable() {
        assert!(accept_update(Channel::Beta, &v("0.2.0"), &v("0.3.0-beta.1")));
        assert!(accept_update(Channel::Beta, &v("0.3.0-beta.1"), &v("0.3.0-beta.2")));
        assert!(accept_update(Channel::Beta, &v("0.3.0-beta.2"), &v("0.3.0")));
        assert!(!accept_update(Channel::Beta, &v("0.3.0"), &v("0.3.0-beta.9")));
    }

    #[test]
    fn default_settings_are_stable_with_auto_download() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(s.channel, Channel::Stable);
        assert!(s.auto_download);
        assert_eq!(Settings::default(), s);
    }

    #[test]
    fn server_url_validation() {
        assert_eq!(validate_server_url("https://hr.example.ru/").unwrap(), "https://hr.example.ru");
        assert_eq!(validate_server_url(" https://hr.example.ru:8443/app/ ").unwrap(), "https://hr.example.ru:8443/app");
        assert_eq!(validate_server_url("http://localhost:5173").unwrap(), "http://localhost:5173");
        assert!(validate_server_url("http://hr.example.ru").is_err());
        assert!(validate_server_url("https://user:pw@hr.example.ru").is_err());
        assert!(validate_server_url("file:///etc/passwd").is_err());
        assert_eq!(validate_server_url("").unwrap(), "");
    }

    fn asset(url: &str, sha: &str, size: u64) -> Asset {
        Asset { url: url.into(), sha256: sha.into(), size }
    }

    #[test]
    fn assets_only_from_this_repo_releases() {
        let sha = "a".repeat(64);
        let ok = format!("{DOWNLOAD_PREFIX}v0.2.0-beta.1/HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe");
        assert_eq!(check_asset(&asset(&ok, &sha, 10), DOWNLOAD_PREFIX).unwrap(),
                   "HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe");
        for url in [
            "https://github.com/someone/HR-Assistant/releases/download/v1.0.0/x.exe".to_string(),
            "http://github.com/xop1tt/HR-Assistant/releases/download/v1.0.0/x.exe".to_string(),
            "https://github.com.evil.ru/xop1tt/HR-Assistant/releases/download/v1.0.0/x.exe".to_string(),
            format!("{DOWNLOAD_PREFIX}v1.0.0/../../x.exe"),
            format!("{DOWNLOAD_PREFIX}v1.0.0/x.exe?y=1"),
            format!("{DOWNLOAD_PREFIX}x.exe"),
            format!("{DOWNLOAD_PREFIX}v1.0.0/a b.exe"),
        ] {
            assert!(check_asset(&asset(&url, &sha, 10), DOWNLOAD_PREFIX).is_err(), "{url}");
        }
    }

    #[test]
    fn assets_need_sha256_and_size() {
        let url = format!("{DOWNLOAD_PREFIX}v1.0.0/x.exe");
        assert!(check_asset(&asset(&url, "", 10), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"A".repeat(64), 10), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"a".repeat(63), 10), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"a".repeat(64), 0), DOWNLOAD_PREFIX).is_err());
        assert!(check_asset(&asset(&url, &"a".repeat(64), MAX_INSTALLER + 1), DOWNLOAD_PREFIX).is_err());
    }

    #[test]
    fn manifest_parses_release_format() {
        let m: Manifest = serde_json::from_str(r#"{"version":"0.2.0-beta.1","notes":"n","pub_date":"2026-12-09T00:00:00Z",
            "platforms":{"windows-x86_64":{"url":"u","sha256":"s","size":1}}}"#).unwrap();
        assert_eq!(m.version, "0.2.0-beta.1");
        assert_eq!(m.platforms["windows-x86_64"].size, 1);
        let empty: Manifest = serde_json::from_str(r#"{"version":"0.0.0"}"#).unwrap();
        assert!(empty.platforms.is_empty());
    }

    #[test]
    fn sha256_hex() {
        assert_eq!(hex(&Sha256::digest(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
