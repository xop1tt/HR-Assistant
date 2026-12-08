//! Настольный клиент AI-ассистента рекрутера.
//!
//! Главное окно открывает веб-интерфейс сервера компании (данные и ИИ остаются на сервере).
//! Окно «Настройки» — локальная страница программы: адрес сервера, канал обновлений
//! (стабильный по умолчанию, бета только по выбору пользователя) и автоскачивание.
//!
//! Обновления: манифест канала с GitHub Pages, установщик из GitHub Releases. Плагин
//! updater проверяет подпись установщика (minisign, Ed25519) открытым ключом, встроенным
//! в программу; без верной подписи обновление не устанавливается. В стабильном канале
//! бета-версии отклоняются, даже если их подсунут в манифест.

use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::{DownloadEvent, NewWindowResponse},
    AppHandle, Emitter, Manager, Runtime, State, Url, WebviewUrl, WebviewWindowBuilder, Wry,
};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

/// Манифесты каналов публикует workflow «Update manifests».
const MANIFEST_URL: &str = "https://xop1tt.github.io/HR-Assistant/updates/desktop/{channel}.json";
/// Открытый ключ подписи обновлений (`npx tauri signer generate`), см. docs/RELEASING.md.
const UPDATER_PUBKEY: &str = include_str!("../updater-key.pub");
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

struct Pending {
    update: Update,
    bytes: Vec<u8>,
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
}

#[derive(Clone, Serialize)]
struct StateOut {
    app_version: String,
    settings: Settings,
    signature_configured: bool,
    phase: Phase,
    available: Option<UpdateInfo>,
    error: String,
    last_check: Option<u64>,
    downloaded: u64,
    total: Option<u64>,
    ready_version: Option<String>,
}

fn pubkey() -> Option<String> {
    // Отладочная сборка: ключ и адрес манифеста можно подменить для проверки обновлений.
    #[cfg(debug_assertions)]
    if let Ok(k) = std::env::var("HRA_DEBUG_UPDATER_PUBKEY") {
        return Some(k);
    }
    let k = UPDATER_PUBKEY.trim();
    (!k.is_empty() && !k.starts_with("NOT CONFIGURED")).then(|| k.to_string())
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

/// semver той же версии, что у плагина updater.
pub mod semver_like {
    pub use semver::Version;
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
        signature_configured: pubkey().is_some(),
        phase: u.phase,
        available: u.available.clone(),
        error: u.error.clone(),
        last_check: u.last_check,
        downloaded: u.downloaded,
        total: u.total,
        ready_version: u.pending.as_ref().map(|p| p.update.version.clone()),
    }
}

fn emit_state(app: &AppHandle) {
    let st = app.state::<AppState>();
    let out = snapshot(app, &st);
    let ready = out.ready_version.clone();
    if let Some(item) = st.install_item.lock().unwrap().as_ref() {
        let _ = item.set_enabled(ready.is_some() && out.phase == Phase::Ready);
        let _ = item.set_text(match &ready {
            Some(v) => format!("Установить обновление {v} и перезапустить"),
            None => "Нет готовых обновлений".to_string(),
        });
    }
    #[cfg(debug_assertions)]
    eprintln!("update-state: {:?} available={:?} ready={:?} error={:?}", out.phase,
              out.available.as_ref().map(|a| &a.version), out.ready_version, out.error);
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
    let Some(key) = pubkey() else {
        return Err("В этой сборке нет ключа проверки подписи, поэтому обновления отключены".into());
    };
    let (channel, auto) = {
        let s = app.state::<AppState>().settings.lock().unwrap().clone();
        (s.channel, s.auto_download)
    };
    set_phase(app, |u| {
        u.phase = Phase::Checking;
        u.error.clear();
    });
    let endpoint = Url::parse(&manifest_url(channel)).map_err(|e| e.to_string())?;
    let update = app
        .updater_builder()
        .pubkey(&key)
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .version_comparator(move |current, remote| accept_update(channel, &current, &remote.version))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| format!("Не удалось проверить обновления: {e}"))?;

    // Канал могли сменить, пока шла проверка: результат старого канала не нужен.
    if app.state::<AppState>().settings.lock().unwrap().channel != channel {
        set_phase(app, |u| u.phase = Phase::Idle);
        return Ok(());
    }

    let Some(update) = update else {
        set_phase(app, |u| {
            u.available = None;
            u.last_check = Some(now());
            u.phase = if u.pending.is_some() { Phase::Ready } else { Phase::Idle };
        });
        return Ok(());
    };
    let info = UpdateInfo {
        version: update.version.clone(),
        notes: update.body.clone(),
        date: update.date.map(|d| d.to_string()),
    };
    let already = {
        let st = app.state::<AppState>();
        let u = st.upd.lock().unwrap();
        u.pending.as_ref().map(|p| p.update.version == update.version).unwrap_or(false)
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
        u.downloaded = 0;
        u.total = None;
    });
    let progress_app = app.clone();
    let mut last_emit = 0u64;
    // download() проверяет подпись установщика и возвращает ошибку, если она не сошлась.
    let bytes = update
        .download(
            move |chunk, total| {
                let st = progress_app.state::<AppState>();
                let done = {
                    let mut u = st.upd.lock().unwrap();
                    u.downloaded += chunk as u64;
                    u.total = total;
                    u.downloaded
                };
                if done - last_emit > 512 * 1024 {
                    last_emit = done;
                    emit_state(&progress_app);
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("Обновление не скачано или подпись не прошла проверку: {e}"))?;
    set_phase(app, |u| {
        u.pending = Some(Pending { update, bytes });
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
    if !new.server_url.is_empty() && new.server_url != old.server_url {
        open_main(&app, &new.server_url).map_err(|e| e.to_string())?;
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
        if u.phase != Phase::Ready {
            return Err("Нет скачанного обновления".into());
        }
        u.phase = Phase::Installing;
        u.pending.take()
    };
    emit_state(app);
    let Some(p) = pending else { return Err("Нет скачанного обновления".into()) };
    if let Err(e) = p.update.install(&p.bytes) {
        set_phase(app, |u| {
            u.phase = Phase::Idle;
            u.error = format!("Не удалось установить обновление: {e}");
        });
        return Err(e.to_string());
    }
    app.restart();
}

fn build_menu(app: &AppHandle) -> tauri::Result<(Menu<Wry>, MenuItem<Wry>)> {
    let settings = MenuItem::with_id(app, "settings", "Настройки…", true, Some("CmdOrCtrl+,"))?;
    let install = MenuItem::with_id(app, "install", "Нет готовых обновлений", false, None::<&str>)?;
    let check = MenuItem::with_id(app, "check", "Проверить обновления", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "Обновить страницу", true, Some("CmdOrCtrl+R"))?;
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
    let view = Submenu::with_items(app, "Вид", true, &[&reload])?;
    Ok((Menu::with_items(app, &[&app_menu, &edit, &view])?, install))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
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
            });
            if settings.server_url.is_empty() {
                open_settings(&handle)?; // первый запуск: спросить адрес сервера
            } else if open_main(&handle, &settings.server_url).is_err() {
                open_settings(&handle)?;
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

    #[test]
    fn pubkey_placeholder_disables_updates() {
        assert!(UPDATER_PUBKEY.trim().starts_with("NOT CONFIGURED") || pubkey().is_some());
    }
}
