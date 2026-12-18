//! Настольный клиент AI-ассистента рекрутера.
//!
//! Главное окно открывается сразу. Два режима работы:
//! - на этом компьютере (по умолчанию): программа запускает свой локальный движок (engine.rs) —
//!   один пользователь, данные в папке программы, сервер не нужен;
//! - сервер компании (адрес в настройках): окно открывает веб-интерфейс сервера, где одновременно
//!   работают несколько рекрутеров.
//!
//! Отдельного окна настроек нет. Настройки программы (режим работы, канал обновлений, автоскачивание
//! и автоустановка) показывает сам интерфейс в окне настроек поверх рабочего места: «Настройки →
//! Программа» и «Состояние системы». Интерфейс открыт с адреса движка или сервера и команд Tauri
//! не получает; вместо этого он переходит на служебные адреса /__desktop/<команда>, программа
//! перехватывает переход (страница не уходит) и отвечает вызовом window.__hraDesktopState(...)
//! (см. bridge). Если рабочее место не открылось, те же настройки — локальная страница settings.html
//! в главном окне.
//!
//! Обновления: манифест канала с GitHub Pages, установщик только из GitHub Releases этого
//! репозитория и только по HTTPS. Программа сверяет размер и SHA-256 скачанного файла с
//! манифестом и без совпадения его не предлагает. С автоустановкой скачанная версия ставится,
//! когда программу закрывают (Windows — установщик в тихом режиме, macOS — замена приложения
//! из образа диска, AppImage — замена файла); «Установить сейчас» — сразу с перезапуском.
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
    AppHandle, Emitter, Manager, State, Url, WebviewUrl, WebviewWindowBuilder, Wry,
};
use tauri_plugin_opener::OpenerExt;

mod applog;
mod engine;
pub mod policy;

/// Манифесты каналов публикует workflow «Update manifests».
const MANIFEST_URL: &str = "https://xop1tt.github.io/HR-Assistant/updates/desktop/{channel}.json";
/// Установщики скачиваются только отсюда: релизы этого репозитория на GitHub.
const DOWNLOAD_PREFIX: &str = "https://github.com/xop1tt/HR-Assistant/releases/download/";
const MAX_MANIFEST: usize = 1024 * 1024;
const MAX_INSTALLER: u64 = 600 * 1024 * 1024;
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
const MAIN: &str = "main";
/// Служебные адреса интерфейса: переход на них программа перехватывает и выполняет команду.
const BRIDGE_PREFIX: &str = "/__desktop/";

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
    /// Ставить скачанное обновление при закрытии программы, не спрашивая.
    pub auto_install: bool,
}

impl Default for Settings {
    fn default() -> Self {
        // Стабильный канал по умолчанию: на бету пользователь переходит только сам.
        Self { server_url: String::new(), channel: Channel::Stable, auto_download: true, auto_install: true }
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
            Kind::WindowsSetup | Kind::MacDmg | Kind::AppImage => "Установить и перезапустить",
            Kind::Deb => "Открыть пакет для установки",
        }
    }

    /// Можно ли поставить обновление без участия пользователя (пакет deb требует прав администратора).
    fn silent(self) -> bool {
        !matches!(self, Kind::Deb)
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
    /// Почему не удалось открыть рабочее место: сервер или локальный движок (пусто, если всё в порядке).
    server_error: Mutex<String>,
    /// Идёт запуск движка или проверка подключения к серверу.
    connecting: AtomicBool,
    /// Запущенный локальный движок.
    engine: Mutex<Option<engine::Running>>,
    /// Адрес, который главное окно сейчас показывает (движок или сервер); всё остальное — во внешнем браузере.
    allowed: Mutex<Option<Url>>,
    /// Адреса рабочего места, которым уже разрешено перетаскивать окно за свой заголовок (macOS).
    drag_origins: Mutex<Vec<String>>,
    /// Обновление, которое надо поставить после закрытия программы, и перезапускать ли её.
    install_on_exit: Mutex<Option<(Pending, bool)>>,
    /// Политика администратора (реестр или policy.json): заданные ею настройки пользователь не меняет.
    policy: policy::Policy,
    /// Может ли программа сама заменить свои файлы (нет, если её поставили на компьютер в Program Files).
    install_writable: bool,
    /// Папка журналов программы и движка.
    log_dir: PathBuf,
}

/// Как программа обновляется: сама, только сообщает о новой версии или не обращается за обновлениями.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateMode {
    Auto,
    Notify,
    Off,
}

/// Режим обновлений: выключены политикой или для этой системы; только уведомления, если файлы программы
/// недоступны пользователю для записи (установка на компьютер администратором, MSI); иначе — сами.
pub fn update_mode(policy: &policy::Policy, supported: bool, install_writable: bool) -> UpdateMode {
    if !supported || policy.updates_enabled == Some(false) {
        UpdateMode::Off
    } else if !install_writable {
        UpdateMode::Notify
    } else {
        UpdateMode::Auto
    }
}

fn mode_of(st: &AppState) -> UpdateMode {
    update_mode(&st.policy, Kind::current().is_some(), st.install_writable)
}

/// Подставить в настройки значения из политики.
pub fn enforce(s: &mut Settings, p: &policy::Policy) {
    if let Some(u) = &p.server_url {
        s.server_url = u.clone();
    }
    if let Some(c) = p.update_channel {
        s.channel = c;
    }
    if let Some(v) = p.auto_download {
        s.auto_download = v;
    }
    if let Some(v) = p.auto_install {
        s.auto_install = v;
    }
}

const LOCKED_MSG: &str = "Эту настройку задаёт администратор компании";

/// Проверить, что пользователь не меняет настройки, заданные политикой. Возвращает итоговые настройки.
pub fn check_locked(requested: Settings, p: &policy::Policy) -> Result<Settings, String> {
    let mut out = requested.clone();
    enforce(&mut out, p);
    if out != requested {
        return Err(LOCKED_MSG.into());
    }
    Ok(out)
}

/// Можно ли записывать туда, где лежит программа: иначе обновление поставить нельзя.
fn install_location_writable() -> bool {
    let dir = match Kind::current().map(|(k, _)| k) {
        Some(Kind::WindowsSetup) => std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)),
        Some(Kind::MacDmg) => mac_bundle().ok().and_then(|b| b.parent().map(Path::to_path_buf)),
        Some(Kind::AppImage) => std::env::var_os("APPIMAGE").and_then(|a| PathBuf::from(a).parent().map(Path::to_path_buf)),
        Some(Kind::Deb) | None => return true,
    };
    let Some(dir) = dir else { return true };
    let probe = dir.join(format!(".hra-write-test-{}", std::process::id()));
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Прокси из политики для запросов программы (обновления, проверка сервера).
fn with_proxy(b: reqwest::ClientBuilder, app: &AppHandle) -> Result<reqwest::ClientBuilder, String> {
    match &app.state::<AppState>().policy.proxy_url {
        Some(p) => Ok(b.proxy(reqwest::Proxy::all(p).map_err(|e| format!("прокси {p}: {e}"))?)),
        None => Ok(b),
    }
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
    /// local — работа на этом компьютере, server — сервер компании.
    mode: &'static str,
    /// Есть ли в установке локальный движок.
    local_available: bool,
    /// Ставит ли программа обновление сама (не deb).
    silent_install: bool,
    /// auto — обновляется сама, notify — только сообщает о новой версии, off — обновления выключены.
    update_mode: UpdateMode,
    /// Настройки, заданные политикой администратора.
    locked: policy::Locked,
    /// Есть ли политика администратора.
    managed: bool,
    /// Папка журналов (для обращения в поддержку).
    log_dir: String,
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

pub(crate) fn ensure_crypto() {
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
    let client = with_proxy(reqwest::Client::builder(), app)?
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

/// Открыть рабочее место в главном окне: локальный движок или сервер из настроек.
/// Пока идёт запуск, окно показывает стартовую страницу; при ошибке — причину и кнопки
/// «Повторить» и «Настройки» (а не белое окно).
async fn open_workspace(app: AppHandle) {
    let st = app.state::<AppState>();
    if st.connecting.swap(true, Ordering::SeqCst) {
        return;
    }
    st.server_error.lock().unwrap().clear();
    emit_state(&app);
    let server = st.settings.lock().unwrap().server_url.clone();
    let result = if server.is_empty() {
        start_local(&app).await
    } else {
        stop_local(&st);
        match probe_server(&app, &server).await {
            Ok(()) => show_in_main(&app, &server).map_err(|e| e.to_string()),
            Err(e) => Err(format!("Не удалось открыть {server}: {e}")),
        }
    };
    match &result {
        Ok(()) if server.is_empty() => applog::info!("Рабочее место: локальный движок"),
        Ok(()) => applog::info!("Рабочее место: сервер {server}"),
        Err(e) => applog::warn!("Рабочее место не открылось: {e}"),
    }
    if let Err(e) = result {
        *st.server_error.lock().unwrap() = e;
        let _ = show_start_page(&app);
    }
    st.connecting.store(false, Ordering::SeqCst);
    emit_state(&app);
}

/// Запустить локальный движок (или взять уже запущенный) и открыть его в главном окне.
async fn start_local(app: &AppHandle) -> Result<(), String> {
    let st = app.state::<AppState>();
    let running = {
        let mut eng = st.engine.lock().unwrap();
        let alive = eng.as_mut().map(|r| matches!(r.child.try_wait(), Ok(None))).unwrap_or(false);
        if !alive {
            *eng = Some(engine::spawn(app).map_err(|e| format!("Не удалось запустить программу: {e}"))?);
        }
        eng.as_ref().map(|r| (r.base.clone(), r.login_url())).unwrap()
    };
    let (base, login) = running;
    let ready = engine::wait_ready(&base, || {
        let mut eng = st.engine.lock().unwrap();
        match eng.as_mut().map(|r| r.child.try_wait()) {
            Some(Ok(Some(status))) => Some(status.to_string()),
            None => Some("остановлен".into()),
            _ => None,
        }
    })
    .await;
    if let Err(e) = ready {
        stop_local(&st);
        let log = engine::log_path(app);
        let tail = engine::log_tail(&log);
        let detail = if tail.is_empty() { String::new() } else { format!("\n\n{tail}") };
        return Err(format!("Не удалось запустить программу: {e}. Журнал: {}{detail}", log.display()));
    }
    let origin: Url = base.parse().map_err(|_| "неверный адрес движка".to_string())?;
    *st.allowed.lock().unwrap() = Some(origin);
    let url: Url = login.parse().map_err(|_| "неверный адрес движка".to_string())?;
    navigate_main(app, url).map_err(|e| e.to_string())
}

fn stop_local(st: &AppState) {
    if let Some(mut r) = st.engine.lock().unwrap().take() {
        r.stop();
    }
}

fn http_client(app: &AppHandle) -> Result<reqwest::Client, String> {
    // Только HTTPS, в том числе при переадресации GitHub на хранилище файлов.
    let https_only = !cfg!(debug_assertions);
    ensure_crypto();
    with_proxy(reqwest::Client::builder(), app)?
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
        updates_supported: mode_of(st) != UpdateMode::Off,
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
        mode: if st.settings.lock().unwrap().server_url.is_empty() { "local" } else { "server" },
        local_available: engine::engine_dir(app).map(|d| d.join("web").is_dir()).unwrap_or(false),
        silent_install: Kind::current().map(|(k, _)| k.silent()).unwrap_or(false),
        update_mode: mode_of(st),
        locked: st.policy.locked(),
        managed: !st.policy.is_empty(),
        log_dir: st.log_dir.display().to_string(),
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
    push_to_page(app, &out, None);
    let _ = app.emit("update-state", out);
}

/// Передать состояние интерфейсу рабочего места (страница движка или сервера команд Tauri не получает).
/// reply — ответ на команду страницы: номер запроса и ошибка (пусто — выполнено).
fn push_to_page(app: &AppHandle, out: &StateOut, reply: Option<(&str, &str)>) {
    let Some(w) = app.get_webview_window(MAIN) else { return };
    if app.state::<AppState>().allowed.lock().unwrap().is_none() {
        return;
    }
    let mut msg = serde_json::json!({ "type": "state", "state": out });
    if let Some((id, error)) = reply {
        msg["reply"] = serde_json::json!({ "id": id, "error": error });
    }
    let _ = w.eval(format!("window.__hraDesktopState && window.__hraDesktopState({msg})"));
}

/// Команда интерфейса рабочего места: переход на /__desktop/<команда>?id=…&… (страница остаётся на месте).
/// Выполняются только команды, которые есть в стартовой странице и окне настроек программы: состояние,
/// сохранение настроек (адрес сервера проверяется так же), проверка и установка обновлений, повтор.
fn bridge(app: &AppHandle, u: &Url) {
    let cmd = u.path().trim_start_matches(BRIDGE_PREFIX).to_string();
    let q: HashMap<String, String> = u.query_pairs().into_owned().collect();
    let id = q.get("id").cloned().unwrap_or_default();
    let flag = |k: &str| q.get(k).map(|v| v == "1" || v == "true");
    let st = app.state::<AppState>();
    let result: Result<(), String> = match cmd.as_str() {
        "state" => Ok(()),
        "settings" => {
            // Интерфейс старой версии (сервер компании ещё не обновлён): настройки программы — своей страницей.
            show_settings_page(app).map_err(|e| e.to_string())
        }
        "save" => {
            let mut s = st.settings.lock().unwrap().clone();
            if let Some(c) = q.get("channel") {
                s.channel = match c.as_str() {
                    "beta" => Channel::Beta,
                    "stable" => Channel::Stable,
                    _ => return reply(app, &id, "Неизвестный канал обновлений"),
                };
            }
            if let Some(v) = flag("auto_download") {
                s.auto_download = v;
            }
            if let Some(v) = flag("auto_install") {
                s.auto_install = v;
            }
            if let Some(url) = q.get("server_url") {
                s.server_url = url.clone();
            }
            apply_settings(app, &st, s).map(|_| ())
        }
        "check" => {
            tauri::async_runtime::spawn(check(app.clone(), flag("download").unwrap_or(false)));
            Ok(())
        }
        "install" => install(app, &st, true),
        "retry" => {
            tauri::async_runtime::spawn(open_workspace(app.clone()));
            Ok(())
        }
        "logs" => open_logs(app),
        #[cfg(debug_assertions)]
        "debug-log" => {
            eprintln!("page: {}", q.get("msg").map(String::as_str).unwrap_or(""));
            Ok(())
        }
        _ => Err("Неизвестная команда программы".into()),
    };
    reply(app, &id, result.err().as_deref().unwrap_or(""));
}

fn reply(app: &AppHandle, id: &str, error: &str) {
    let out = snapshot(app, &app.state::<AppState>());
    push_to_page(app, &out, Some((id, error)));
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
    if mode_of(&st) == UpdateMode::Off || st.checking.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = check_inner(&app, force_download).await;
    if let Err(e) = &result {
        applog::warn!("Обновления: {e}");
    }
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
    // Программу поставил администратор: обновление скачивать незачем, поставить его можно только с правами
    // администратора. Программа лишь сообщает о новой версии.
    let notify_only = mode_of(&app.state::<AppState>()) == UpdateMode::Notify;
    let (auto, force_download) = if notify_only { (false, false) } else { (auto, force_download) };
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
    applog::info!("Обновления: в канале {} доступна версия {version}", channel.as_str());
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
    applog::info!("Обновления: версия {version} скачана, SHA-256 совпала");
    set_phase(app, |u| {
        u.pending = Some(Pending { version, path, kind });
        u.phase = Phase::Ready;
    });
    Ok(())
}

/// Стартовая страница программы (локальная): «Запускаем…» или причина ошибки.
fn is_app_page(u: &Url) -> bool {
    u.scheme() == "tauri"
        || u.host_str() == Some("tauri.localhost")
        || (cfg!(debug_assertions) && u.host_str() == Some("localhost") && u.port() == Some(1420))
}

fn show_in_main(app: &AppHandle, server_url: &str) -> tauri::Result<()> {
    let url: Url = server_url.parse().map_err(|_| tauri::Error::InvalidWebviewUrl("server_url"))?;
    *app.state::<AppState>().allowed.lock().unwrap() = Some(url.clone());
    navigate_main(app, url)
}

fn navigate_main(app: &AppHandle, url: Url) -> tauri::Result<()> {
    allow_window_drag(app, &url);
    let w = match app.get_webview_window(MAIN) {
        Some(w) => w,
        None => create_main(app)?,
    };
    w.navigate(url)?;
    w.show()?;
    w.set_focus()
}

/// Адрес локальной страницы программы (в отладке — сервер Vite).
fn app_page(app: &AppHandle, page: &str) -> Option<Url> {
    if cfg!(debug_assertions) {
        if let Some(dev) = app.config().build.dev_url.clone() {
            return dev.join(page).ok();
        }
    }
    let base = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    Url::parse(base).ok()?.join(page).ok()
}

fn show_start_page(app: &AppHandle) -> tauri::Result<()> {
    *app.state::<AppState>().allowed.lock().unwrap() = None;
    let Some(w) = app.get_webview_window(MAIN) else {
        return create_main(app).map(|_| ());
    };
    if !w.url().map(|u| is_app_page(&u)).unwrap_or(false) {
        if let Some(url) = app_page(app, "start.html") {
            w.navigate(url)?;
        }
    }
    w.show()?;
    w.set_focus()
}

/// Свой заголовок окна: на macOS системный заголовок скрыт, его место занимает верхняя строка
/// интерфейса (её можно тянуть мышью, двойной щелчок разворачивает окно). В отладочной сборке
/// включается и на других системах (HRA_DEBUG_TITLEBAR=overlay), чтобы проверить вёрстку.
fn overlay_titlebar() -> bool {
    #[cfg(debug_assertions)]
    if std::env::var("HRA_DEBUG_TITLEBAR").as_deref() == Ok("overlay") {
        return true;
    }
    cfg!(target_os = "macos")
}

/// Разрешить странице рабочего места (адрес движка или сервера) только перетаскивание окна
/// за заголовок и разворачивание двойным щелчком (data-tauri-drag-region). Других команд Tauri
/// у страницы нет.
fn allow_window_drag(app: &AppHandle, origin: &Url) {
    if !overlay_titlebar() {
        return;
    }
    let key = origin.origin().ascii_serialization();
    let st = app.state::<AppState>();
    let mut known = st.drag_origins.lock().unwrap();
    if known.contains(&key) {
        return;
    }
    let cap = tauri::ipc::CapabilityBuilder::new(format!("workspace-drag-{}", known.len()))
        .remote(format!("{key}/*"))
        .window(MAIN)
        .permission("core:window:allow-start-dragging")
        .permission("core:window:allow-internal-toggle-maximize");
    match app.add_capability(cap) {
        Ok(()) => known.push(key),
        Err(e) => applog::warn!("Заголовок окна: не удалось разрешить перетаскивание для {key}: {e}"),
    }
}

/// Главное окно создаётся сразу при запуске со стартовой страницей; рабочее место открывается в нём,
/// когда готов движок или ответил сервер.
fn create_main(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let nav = app.clone();
    let opener_nw = app.clone();
    let nw = app.clone();
    let downloads = app.path().download_dir().ok();
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("start.html".into()))
        .title("AI-ассистент рекрутера")
        .inner_size(1280.0, 860.0)
        .min_inner_size(960.0, 640.0)
        // Интерфейс узнаёт, что он внутри программы: настройки программы и обновления, а на macOS —
        // свой заголовок окна (системный скрыт, кнопки окна остаются поверх страницы).
        .initialization_script(format!(
            "window.__HRA_DESKTOP__ = true; window.__HRA_TITLEBAR__ = {};",
            if overlay_titlebar() { "'overlay'" } else { "''" }
        ));
    // Прокси из политики (Windows, Linux). На macOS окно идёт через системный прокси (Системные настройки → Сеть).
    let proxy = app.state::<AppState>().policy.proxy_url.as_deref().and_then(|p| Url::parse(p).ok());
    let builder = match proxy {
        Some(p) if !cfg!(target_os = "macos") => builder.proxy_url(p),
        _ => builder,
    };
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(18.0, 22.0));
    builder
        // Внутри окна — только стартовая страница и текущее рабочее место (движок или сервер);
        // остальные ссылки открываются в браузере. /__desktop/… — команды интерфейса программе.
        .on_navigation(move |u| {
            if is_app_page(u) || u.scheme() == "about" {
                return true;
            }
            let allowed = nav.state::<AppState>().allowed.lock().unwrap().clone();
            if let Some(base) = allowed {
                if same_origin(u, &base) {
                    if u.path().starts_with(BRIDGE_PREFIX) {
                        let app = nav.clone();
                        let u = u.clone();
                        // Команда выполняется вне обработчика перехода: он вызывается из потока окна.
                        tauri::async_runtime::spawn(async move { bridge(&app, &u) });
                        return false;
                    }
                    return true;
                }
            }
            if matches!(u.scheme(), "http" | "https" | "mailto") {
                let _ = nav.opener().open_url(u.as_str(), None::<&str>);
            }
            false
        })
        .on_new_window(move |u, _features| {
            let allowed = nw.state::<AppState>().allowed.lock().unwrap().clone();
            let inside = allowed.map(|b| same_origin(&u, &b)).unwrap_or(false);
            if !inside && matches!(u.scheme(), "http" | "https" | "mailto") {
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
        .build()
}

/// Настройки программы: в рабочем месте — окно настроек интерфейса (раздел «Программа»);
/// если рабочее место не открыто или его интерфейс старой версии — локальная страница settings.html
/// в главном окне.
fn open_settings(app: &AppHandle, section: &str) -> tauri::Result<()> {
    let Some(w) = app.get_webview_window(MAIN) else {
        create_main(app)?;
        return show_settings_page(app);
    };
    if app.state::<AppState>().allowed.lock().unwrap().is_none() {
        return show_settings_page(app);
    }
    let fallback = app_page(app, "settings.html").map(|u| u.to_string()).unwrap_or_default();
    let section = serde_json::to_string(section).unwrap_or_default();
    let fallback = serde_json::to_string(&fallback).unwrap_or_default();
    w.eval(format!(
        "window.__hraDesktopOpen ? window.__hraDesktopOpen({section}) : location.assign({fallback})"
    ))?;
    w.show()?;
    w.set_focus()
}

fn show_settings_page(app: &AppHandle) -> tauri::Result<()> {
    *app.state::<AppState>().allowed.lock().unwrap() = None;
    let w = match app.get_webview_window(MAIN) {
        Some(w) => w,
        None => create_main(app)?,
    };
    if let Some(url) = app_page(app, "settings.html") {
        w.navigate(url)?;
    }
    w.show()?;
    w.set_focus()
}

#[tauri::command]
fn get_state(app: AppHandle, state: State<'_, AppState>) -> StateOut {
    snapshot(&app, &state)
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> Result<StateOut, String> {
    apply_settings(&app, &state, settings)
}

fn apply_settings(app: &AppHandle, state: &AppState, settings: Settings) -> Result<StateOut, String> {
    let server_url = validate_server_url(&settings.server_url)?;
    let new = check_locked(Settings { server_url, ..settings }, &state.policy)?;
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
    // Новый режим или адрес — открыть рабочее место заново; так же, если прошлая попытка не удалась.
    let retry = !state.server_error.lock().unwrap().is_empty();
    if new.server_url != old.server_url || retry {
        tauri::async_runtime::spawn(open_workspace(app.clone()));
    }
    if new.channel != old.channel || (new.auto_download && !old.auto_download) {
        tauri::async_runtime::spawn(check(app.clone(), false));
    }
    emit_state(app);
    Ok(snapshot(app, state))
}

/// Стартовая страница: «Повторить» после ошибки запуска.
#[tauri::command]
fn retry_open(app: AppHandle) {
    tauri::async_runtime::spawn(open_workspace(app));
}

/// Стартовая страница: «Настройки» (страница настроек программы в том же окне).
#[tauri::command]
fn open_settings_window(app: AppHandle) -> Result<(), String> {
    show_settings_page(&app).map_err(|e| e.to_string())
}

/// Открыть папку журналов программы (desktop.log, engine.log) в файловом менеджере.
fn open_logs(app: &AppHandle) -> Result<(), String> {
    let dir = app.state::<AppState>().log_dir.clone();
    let _ = fs::create_dir_all(&dir);
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_log_folder(app: AppHandle) -> Result<(), String> {
    open_logs(&app)
}

#[tauri::command]
fn check_now(app: AppHandle, download: bool) {
    tauri::async_runtime::spawn(check(app, download));
}

#[tauri::command]
fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    install(&app, &state, true)
}

/// Установить скачанное обновление сейчас. relaunch — открыть новую версию после установки.
fn install(app: &AppHandle, state: &AppState, relaunch: bool) -> Result<(), String> {
    if mode_of(state) != UpdateMode::Auto {
        return Err("Обновления этой программы устанавливает администратор компании".into());
    }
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
    if pending.kind.silent() {
        // Файлы программы и движка заняты, пока она работает: установка — после закрытия (RunEvent::Exit).
        *state.install_on_exit.lock().unwrap() = Some((pending, relaunch));
        app.exit(0);
        return Ok(());
    }
    // Пакет deb: открывается в центре приложений, дальше установку завершает пользователь.
    let result = app.opener().open_path(pending.path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string());
    let msg = result
        .as_ref()
        .err()
        .map(|e| format!("Не удалось открыть пакет: {e}. Файл: {}", pending.path.display()));
    set_phase(app, |u| {
        u.pending = Some(pending);
        u.phase = Phase::Ready;
        u.error = msg.clone().unwrap_or_default();
    });
    msg.map_or(Ok(()), Err)
}

/// При закрытии программы: поставить обновление, если его попросили («Установить сейчас») или
/// включена автоустановка и версия уже скачана и проверена.
fn install_at_exit(app: &AppHandle) {
    let st = app.state::<AppState>();
    let job = st.install_on_exit.lock().unwrap().take().or_else(|| {
        let auto = st.settings.lock().unwrap().auto_install && mode_of(&st) == UpdateMode::Auto;
        let mut u = st.upd.lock().unwrap();
        let silent = u.pending.as_ref().map(|p| p.kind.silent()).unwrap_or(false);
        if auto && silent && u.phase == Phase::Ready {
            u.pending.take().map(|p| (p, false))
        } else {
            None
        }
    });
    if let Some((pending, relaunch)) = job {
        applog::info!("Обновления: устанавливаю {}", pending.version);
        if let Err(e) = run_installer(&pending, relaunch) {
            // Окна уже нет: сообщение останется в журнале, а файл — в папке обновлений до следующей проверки.
            applog::warn!("Не удалось установить обновление {}: {e}", pending.version);
        }
    }
}

/// Поставить обновление после закрытия программы (движок уже остановлен).
fn run_installer(p: &Pending, relaunch: bool) -> Result<(), String> {
    match p.kind {
        Kind::WindowsSetup => {
            // Установщик NSIS: /S — без окон; /R — запустить программу после установки (шаблон Tauri).
            let mut cmd = std::process::Command::new(&p.path);
            cmd.args(["/S", "/UPDATE"]);
            if relaunch {
                cmd.arg("/R");
            }
            cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
        }
        Kind::MacDmg => {
            let bundle = mac_bundle()?;
            mac_replace_from_dmg(&p.path, &bundle)?;
            if relaunch {
                std::process::Command::new("/usr/bin/open").arg("-n").arg(&bundle).spawn().map_err(|e| e.to_string())?;
            }
            Ok(())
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
            if relaunch {
                std::process::Command::new(&target).spawn().map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        Kind::Deb => Err("пакет deb устанавливается вручную".into()),
    }
}

/// Папка приложения .app, из которой запущена программа (…/HR Assistant.app/Contents/MacOS/…).
fn mac_bundle() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    exe.ancestors()
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .map(Path::to_path_buf)
        .ok_or_else(|| "программа запущена не из приложения .app".into())
}

/// macOS: подключить образ диска только для чтения, скопировать из него приложение рядом с текущим
/// и заменить текущее. При любой ошибке текущее приложение остаётся на месте.
fn mac_replace_from_dmg(dmg: &Path, bundle: &Path) -> Result<(), String> {
    let run = |cmd: &mut std::process::Command| -> Result<(), String> {
        let out = cmd.output().map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    };
    let mount = dmg.with_extension("mount");
    let _ = fs::remove_dir_all(&mount);
    fs::create_dir_all(&mount).map_err(|e| e.to_string())?;
    run(std::process::Command::new("/usr/bin/hdiutil")
        .args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint"])
        .arg(&mount)
        .arg(dmg))
    .map_err(|e| format!("образ диска не подключился: {e}"))?;
    let result = (|| {
        let app = fs::read_dir(&mount)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .find(|p| p.extension().map(|e| e == "app").unwrap_or(false) && !p.is_symlink())
            .ok_or("в образе нет приложения")?;
        let parent = bundle.parent().ok_or("неверная папка приложения")?;
        let name = bundle.file_name().ok_or("неверная папка приложения")?.to_string_lossy().to_string();
        let staged = parent.join(format!(".{name}.new"));
        let old = parent.join(format!(".{name}.old"));
        let _ = fs::remove_dir_all(&staged);
        let _ = fs::remove_dir_all(&old);
        run(std::process::Command::new("/usr/bin/ditto").arg(&app).arg(&staged))
            .map_err(|e| format!("нет доступа к {}: {e}", parent.display()))?;
        fs::rename(bundle, &old).map_err(|e| e.to_string())?;
        if let Err(e) = fs::rename(&staged, bundle) {
            let _ = fs::rename(&old, bundle);
            return Err(e.to_string());
        }
        let _ = fs::remove_dir_all(&old);
        Ok(())
    })();
    let _ = run(std::process::Command::new("/usr/bin/hdiutil").arg("detach").arg(&mount).arg("-quiet"));
    let _ = fs::remove_dir(&mount);
    result
}

fn build_menu(app: &AppHandle) -> tauri::Result<(Menu<Wry>, MenuItem<Wry>)> {
    let settings = MenuItem::with_id(app, "settings", "Настройки…", true, Some("CmdOrCtrl+,"))?;
    let install = MenuItem::with_id(app, "install", "Нет готовых обновлений", false, None::<&str>)?;
    let check = MenuItem::with_id(app, "check", "Проверить обновления", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "Обновить страницу", true, Some("CmdOrCtrl+R"))?;
    let browser = MenuItem::with_id(app, "browser", "Открыть сервер в браузере", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "Папка журналов", true, None::<&str>)?;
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
    let view = Submenu::with_items(app, "Вид", true, &[&reload, &browser, &PredefinedMenuItem::separator(app)?, &logs])?;
    Ok((Menu::with_items(app, &[&app_menu, &edit, &view])?, install))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_settings,
            check_now,
            install_update,
            retry_open,
            open_settings_window,
            open_log_folder
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let config_path = app.path().app_config_dir()?.join("settings.json");
            let log_dir = app.path().app_log_dir().unwrap_or_else(|_| std::env::temp_dir());
            applog::init(&log_dir);
            let (policy, sources, problems) = policy::load();
            let install_writable = install_location_writable();
            applog::info!(
                "Запуск HR Assistant {} ({} {}), политика: {}, запись в папку программы: {}",
                handle.package_info().version,
                std::env::consts::OS,
                std::env::consts::ARCH,
                if sources.is_empty() { "нет".to_string() } else { sources.join(", ") },
                if install_writable { "да" } else { "нет (обновления ставит администратор)" }
            );
            for p in &problems {
                applog::warn!("Политика: {p}");
            }
            if let Some(p) = &policy.proxy_url {
                applog::info!("Прокси из политики: {p}");
            }
            let mut settings = load_settings(&config_path);
            enforce(&mut settings, &policy);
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
                engine: Mutex::new(None),
                allowed: Mutex::new(None),
                drag_origins: Mutex::new(Vec::new()),
                install_on_exit: Mutex::new(None),
                policy,
                install_writable,
                log_dir,
            });
            // Главное окно — сразу, без вопроса об адресе сервера: по умолчанию программа
            // работает на этом компьютере, сервер указывается в настройках.
            create_main(&handle)?;
            tauri::async_runtime::spawn(open_workspace(handle.clone()));
            // Фоновая проверка канала: через 20 с после запуска и дальше раз в 6 часов.
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(FIRST_CHECK_DELAY).await;
                if mode_of(&handle.state::<AppState>()) == UpdateMode::Off {
                    applog::info!("Обновления выключены");
                    return;
                }
                loop {
                    check(handle.clone(), false).await;
                    tokio::time::sleep(CHECK_EVERY).await;
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "settings" => {
                let _ = open_settings(app, "app");
            }
            "check" => {
                tauri::async_runtime::spawn(check(app.clone(), false));
                let _ = open_settings(app, "system");
            }
            "install" => {
                let st = app.state::<AppState>();
                let _ = install(app, &st, true);
            }
            "browser" => {
                let url = app.state::<AppState>().settings.lock().unwrap().server_url.clone();
                if url.is_empty() {
                    let _ = open_settings(app, "app");
                } else {
                    let _ = app.opener().open_url(url, None::<&str>);
                }
            }
            "logs" => {
                let _ = open_logs(app);
            }
            "reload" => {
                if let Some(w) = app.get_webview_window(MAIN) {
                    let _ = w.eval("location.reload()");
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while running HR Assistant")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Движок закрывается вместе с программой (иначе установщик обновления не заменит его файлы).
                stop_local(&app.state::<AppState>());
                install_at_exit(app);
            }
        });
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
    fn update_mode_follows_policy_and_install_location() {
        let none = policy::Policy::default();
        assert_eq!(update_mode(&none, true, true), UpdateMode::Auto);
        assert_eq!(update_mode(&none, true, false), UpdateMode::Notify);
        assert_eq!(update_mode(&none, false, true), UpdateMode::Off);
        let off = policy::Policy { updates_enabled: Some(false), ..Default::default() };
        assert_eq!(update_mode(&off, true, true), UpdateMode::Off);
        let on = policy::Policy { updates_enabled: Some(true), ..Default::default() };
        assert_eq!(update_mode(&on, true, false), UpdateMode::Notify);
    }

    #[test]
    fn policy_values_override_and_lock_settings() {
        let p = policy::Policy {
            server_url: Some("https://hr.corp.ru".into()),
            update_channel: Some(Channel::Stable),
            auto_install: Some(false),
            ..Default::default()
        };
        let mut s = Settings { channel: Channel::Beta, ..Settings::default() };
        enforce(&mut s, &p);
        assert_eq!(s.server_url, "https://hr.corp.ru");
        assert_eq!(s.channel, Channel::Stable);
        assert!(!s.auto_install);
        assert!(s.auto_download, "не заданное политикой остаётся у пользователя");
        // Менять незаблокированное можно, заблокированное — нет.
        assert!(check_locked(Settings { auto_download: false, ..s.clone() }, &p).is_ok());
        assert_eq!(check_locked(Settings { channel: Channel::Beta, ..s.clone() }, &p).unwrap_err(), LOCKED_MSG);
        assert!(check_locked(Settings { server_url: String::new(), ..s.clone() }, &p).is_err());
    }

    #[test]
    fn sha256_hex() {
        assert_eq!(hex(&Sha256::digest(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
