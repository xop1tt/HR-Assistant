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
//! Программа» и «О программе». Интерфейс открыт с адреса движка или сервера и команд Tauri
//! не получает; вместо этого он переходит на служебные адреса /__desktop/<команда>, программа
//! перехватывает переход (страница не уходит) и отвечает вызовом window.__hraDesktopState(...)
//! (см. bridge). Настройки открываются только в запущенной программе: пока идёт запуск или он не удался,
//! пункты «Настройки…» и «Проверить обновления» в меню недоступны, а стартовая страница предлагает
//! «Повторить» и (для сервера) «Работать на этом компьютере». Локальная страница settings.html остаётся
//! для интерфейса сервера старой версии, у которого нет своего раздела «Программа».
//!
//! Работа в фоне: программа держит значок в области уведомлений (трей). Закрытие окна крестиком
//! прячет его, а программа и локальный движок продолжают работать; «Выход» в меню значка закрывает
//! её вместе с движком. Копия программы может быть только одна: повторный
//! запуск (ярлык, меню «Пуск») не открывает вторую, а разворачивает и выводит вперёд окно первой.
//!
//! Рамки Windows у главного окна нет: заголовок с поиском и кнопками окна рисует страница, кнопки — команды
//! win. У интерфейса сервера старой версии своего заголовка нет, для него рамка возвращается (frame).
//! Строки меню тоже нет, её пункты — в меню значка. Язык и тему страница передаёт командой look.
//!
//! Обновления: манифест канала с GitHub Pages, установщик только из GitHub Releases этого
//! репозитория и только по HTTPS. Программа сверяет размер и SHA-256 скачанного файла с
//! манифестом и без совпадения его не предлагает. С автоустановкой скачанная версия ставится,
//! когда программу закрывают (установщик NSIS в тихом режиме); «Установить сейчас» — сразу
//! с перезапуском.
//! Цифровой подписи обновлений нет: целостность держится на учётной записи GitHub и HTTPS
//! (см. wiki, «Выпуск релизов»). В стабильном канале бета-версии отклоняются, даже если их
//! подсунут в манифест.
//!
//! При запуске программа сначала проверяет канал (check_on_start). Есть новая
//! версия и включена автоустановка — скачивает её (стартовая страница показывает ход и «Открыть без
//! обновления»), ставит и перезапускается; новой версии нет, нет связи или ответа дольше 15 с —
//! открывает рабочее место. Скачанное обновление ставится и тогда, когда компьютером не пользуются
//! 20 минут; если окно было спрятано в трей, новая версия запускается тоже в трее.
//!
//! Окно ключа (keys): страница провайдера ИИ, где выдают API-ключ, открывается внутри программы.
//! Скрипт окна замечает, что человек скопировал на этой странице, и программа передаёт текст форме
//! «Добавить провайдера» в рабочем месте (window.__hraDesktopKey). Команд Tauri окно не получает.

use std::{
    collections::HashMap,
    fs,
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
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{Color, DownloadEvent, NewWindowResponse, PageLoadEvent},
    AppHandle, Emitter, Manager, State, Theme, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
    Wry,
};
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncWriteExt;

mod applog;
mod crashes;
mod engine;
mod i18n;
pub mod policy;
#[cfg(test)]
mod testing;

/// Манифесты каналов публикует workflow «Update manifests».
const MANIFEST_URL: &str = "https://xop1tt.github.io/HR-Assistant/updates/desktop/{channel}.json";
/// Установщики скачиваются только отсюда: релизы этого репозитория на GitHub.
const DOWNLOAD_PREFIX: &str = "https://github.com/xop1tt/HR-Assistant/releases/download/";
const MAX_MANIFEST: usize = 1024 * 1024;
const MAX_INSTALLER: u64 = 600 * 1024 * 1024;
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
const MAIN: &str = "main";
const TRAY: &str = "tray";
const APP_TITLE: &str = "AI-ассистент рекрутера";
/// Программу закрывают по-настоящему («Выход»): окно больше не прячется в трей, а закрывается.
static QUITTING: AtomicBool = AtomicBool::new(false);
/// Служебные адреса интерфейса: переход на них программа перехватывает и выполняет команду.
const BRIDGE_PREFIX: &str = "/__desktop/";
/// Сколько при запуске ждать ответа о новой версии; дольше — рабочее место открывается, проверка идёт в фоне.
const STARTUP_CHECK_TIMEOUT: Duration = Duration::from_secs(15);
/// Сколько компьютер должен простаивать (без мыши и клавиатуры), чтобы поставить скачанное обновление.
const IDLE_INSTALL_AFTER: Duration = Duration::from_secs(20 * 60);
const IDLE_POLL: Duration = Duration::from_secs(60);
/// Метка «запуститься в трее» после установки в простое: одноразовая, действует 30 минут.
const START_HIDDEN_FILE: &str = "start-hidden";
const START_HIDDEN_FOR: u64 = 30 * 60;
/// Окно страницы ключа провайдера ИИ.
const KEYS: &str = "keys";
/// Служебный адрес: скрипт окна ключа переходит на него со скопированным текстом, переход отменяется.
const KEY_CAPTURE_HOST: &str = "hra-key.invalid";
/// Сайты провайдеров, где выдают ключи: только их программа открывает в окне ключа и только там
/// замечает скопированное.
const KEY_SITES: &[&str] = &["sber.ru", "yandex.cloud", "cloud.ru"];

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
    /// Проверять обновления при запуске и, если включена автоустановка, ставить их до открытия рабочего места.
    pub check_on_start: bool,
    /// Язык и тема из «Настройки → Внешний вид» рабочего места: для стартовой страницы, меню значка и рамок окон.
    pub language: Language,
    pub theme: Look,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Ru,
    En,
}

/// Тема оформления: system — как в Windows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    #[default]
    Dark,
    Light,
    System,
}

impl Settings {
    fn tr(&self, text: &str) -> String {
        i18n::tr(self.language == Language::En, text)
    }

    /// Тема окна; None — как в системе.
    fn window_theme(&self) -> Option<Theme> {
        match self.theme {
            Look::Dark => Some(Theme::Dark),
            Look::Light => Some(Theme::Light),
            Look::System => None,
        }
    }
}

/// Цвет окна до первой отрисовки страницы: тот же, что фон страницы в этой теме.
fn window_color(theme: Theme) -> Color {
    match theme {
        Theme::Light => Color(0xF5, 0xF6, 0xF8, 0xFF),
        _ => Color(0x1C, 0x1C, 0x1D, 0xFF),
    }
}

impl Default for Settings {
    fn default() -> Self {
        // Стабильный канал по умолчанию: на бету пользователь переходит только сам.
        Self {
            server_url: String::new(),
            channel: Channel::Stable,
            auto_download: true,
            auto_install: true,
            check_on_start: true,
            language: Language::Ru,
            theme: Look::Dark,
        }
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

/// Платформа в манифесте обновления: программа выпускается только для Windows x64.
const PLATFORM: &str = "windows-x86_64";

struct Pending {
    version: String,
    path: PathBuf,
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
    /// Пункты меню, которые открывают настройки: доступны, только когда рабочее место открыто.
    settings_items: Mutex<Vec<MenuItem<Wry>>>,
    /// Почему не удалось открыть рабочее место: сервер или локальный движок (пусто, если всё в порядке).
    server_error: Mutex<String>,
    /// Идёт запуск движка или проверка подключения к серверу.
    connecting: AtomicBool,
    /// Главное окно развёрнуто на весь экран: кнопка в заголовке показывает «Восстановить».
    maximized: AtomicBool,
    /// Запущенный локальный движок.
    engine: Mutex<Option<engine::Running>>,
    /// Адрес, который главное окно сейчас показывает (движок или сервер); всё остальное — во внешнем браузере.
    allowed: Mutex<Option<Url>>,
    /// Обновление, которое надо поставить после закрытия программы, и перезапускать ли её.
    install_on_exit: Mutex<Option<(Pending, bool)>>,
    /// Политика администратора (реестр или policy.json): заданные ею настройки пользователь не меняет.
    policy: policy::Policy,
    /// Может ли программа сама заменить свои файлы (нет, если её поставили на компьютер в Program Files).
    install_writable: bool,
    /// Папка журналов программы и движка.
    log_dir: PathBuf,
    /// Непоказанные отчёты о сбоях: читаются по команде интерфейса «crashes».
    crashes: Mutex<Vec<serde_json::Value>>,
    /// Идёт проверка обновлений перед открытием рабочего места (стартовая страница показывает ход).
    startup_check: AtomicBool,
    /// «Открыть без обновления» на стартовой странице.
    skip_startup: AtomicBool,
    /// Программа запущена в трее (после установки в простое): окно не показывается, пока его не откроют.
    start_hidden: AtomicBool,
    /// Метка «запуститься в трее».
    start_hidden_mark: PathBuf,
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
pub fn update_mode(policy: &policy::Policy, install_writable: bool) -> UpdateMode {
    if policy.updates_enabled == Some(false) {
        UpdateMode::Off
    } else if !install_writable {
        UpdateMode::Notify
    } else {
        UpdateMode::Auto
    }
}

fn mode_of(st: &AppState) -> UpdateMode {
    update_mode(&st.policy, st.install_writable)
}

/// Подставить в настройки значения из политики.
pub fn enforce(s: &mut Settings, p: &policy::Policy) {
    if let Some(u) = &p.server_url {
        s.server_url.clone_from(u);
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
    let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
    else {
        return true;
    };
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
fn with_proxy(
    b: reqwest::ClientBuilder,
    app: &AppHandle,
) -> Result<reqwest::ClientBuilder, String> {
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
    maximized: bool,
    /// local — работа на этом компьютере, server — сервер компании.
    mode: &'static str,
    /// Есть ли в установке локальный движок.
    local_available: bool,
    /// auto — обновляется сама, notify — только сообщает о новой версии, off — обновления выключены.
    update_mode: UpdateMode,
    /// Настройки, заданные политикой администратора.
    locked: policy::Locked,
    /// Есть ли политика администратора.
    managed: bool,
    /// Папка журналов (для обращения в поддержку).
    log_dir: String,
    /// Идёт проверка обновлений перед запуском.
    startup_check: bool,
    /// Отчёты о сбоях, которые ещё не предлагали отправить.
    crashes: Vec<serde_json::Value>,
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
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Адрес сервера: https, либо http только для localhost (разработка).
pub fn validate_server_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    let url = Url::parse(raw).map_err(|_| "Неверный адрес сервера".to_string())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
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
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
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
        .user_agent(format!(
            "HR-Assistant-Desktop/{}",
            app.package_info().version
        ))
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
/// Пока идёт запуск, окно показывает стартовую страницу; при ошибке — причину и кнопку «Повторить»
/// (а не белое окно). Настроек на стартовой странице нет: они открываются в запущенной программе.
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
        let alive = eng
            .as_mut()
            .is_some_and(|r| matches!(r.child.try_wait(), Ok(None)));
        if !alive {
            *eng = Some(
                engine::spawn(app).map_err(|e| format!("Не удалось запустить программу: {e}"))?,
            );
        }
        eng.as_ref()
            .map(|r| (r.base.clone(), r.login_url()))
            .unwrap()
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
        let detail = if tail.is_empty() {
            String::new()
        } else {
            format!("\n\n{tail}")
        };
        return Err(format!(
            "Не удалось запустить программу: {e}. Журнал: {}{detail}",
            log.display()
        ));
    }
    let origin: Url = base
        .parse()
        .map_err(|_| "неверный адрес движка".to_string())?;
    *st.allowed.lock().unwrap() = Some(origin);
    let url: Url = login
        .parse()
        .map_err(|_| "неверный адрес движка".to_string())?;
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
        .user_agent(format!(
            "HR-Assistant-Desktop/{}",
            app.package_info().version
        ))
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

fn load_settings(path: &PathBuf) -> Settings {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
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
        updates_supported: mode_of(st) != UpdateMode::Off,
        install_label: settings.tr("Установить и перезапустить"),
        phase: u.phase,
        available: u.available.clone(),
        error: settings.tr(&u.error),
        last_check: u.last_check,
        downloaded: u.downloaded,
        total: u.total,
        ready_version: u.pending.as_ref().map(|p| p.version.clone()),
        server_error: settings.tr(&st.server_error.lock().unwrap()),
        connecting: st.connecting.load(Ordering::SeqCst),
        maximized: st.maximized.load(Ordering::SeqCst),
        mode: if settings.server_url.is_empty() {
            "local"
        } else {
            "server"
        },
        local_available: engine::engine_dir(app).is_ok_and(|d| d.join("web").is_dir()),
        update_mode: mode_of(st),
        locked: st.policy.locked(),
        managed: !st.policy.is_empty(),
        log_dir: st.log_dir.display().to_string(),
        startup_check: st.startup_check.load(Ordering::SeqCst),
        crashes: st.crashes.lock().unwrap().clone(),
        settings,
    }
}

fn emit_state(app: &AppHandle) {
    let st = app.state::<AppState>();
    let out = snapshot(app, &st);
    let ready = out.ready_version.clone();
    let started = st.allowed.lock().unwrap().is_some();
    // Пункты берём копией: их методы ждут главный поток, а он сам может ждать эту блокировку.
    let settings_items = st.settings_items.lock().unwrap().clone();
    let install_item = st.install_item.lock().unwrap().clone();
    for item in &settings_items {
        let _ = item.set_enabled(started);
    }
    if let Some(item) = install_item.as_ref() {
        let _ = item.set_enabled(ready.is_some() && out.phase == Phase::Ready);
        let _ = item.set_text(out.settings.tr(&match &ready {
            Some(v) => format!("Установить обновление {v}"),
            None => "Нет готовых обновлений".to_string(),
        }));
    }
    #[cfg(debug_assertions)]
    eprintln!(
        "update-state: {:?} available={:?} ready={:?} error={:?} server_error={:?}",
        out.phase,
        out.available.as_ref().map(|a| &a.version),
        out.ready_version,
        out.error,
        out.server_error
    );
    push_to_page(app, &out, None);
    let _ = app.emit("update-state", out);
}

/// Передать состояние интерфейсу рабочего места (страница движка или сервера команд Tauri не получает).
/// reply — ответ на команду страницы: номер запроса и ошибка (пусто — выполнено).
fn push_to_page(app: &AppHandle, out: &StateOut, reply: Option<(&str, &str)>) {
    let Some(w) = app.get_webview_window(MAIN) else {
        return;
    };
    if app.state::<AppState>().allowed.lock().unwrap().is_none() {
        return;
    }
    let mut msg = serde_json::json!({ "type": "state", "state": out });
    if let Some((id, error)) = reply {
        msg["reply"] = serde_json::json!({ "id": id, "error": error });
    }
    let _ = w.eval(format!(
        "window.__hraDesktopState && window.__hraDesktopState({msg})"
    ));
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
            if let Some(v) = flag("check_on_start") {
                s.check_on_start = v;
            }
            if let Some(url) = q.get("server_url") {
                s.server_url.clone_from(url);
            }
            apply_settings(app, &st, s).map(|_| ())
        }
        // Кнопки заголовка окна: рамку Windows программа не показывает.
        "win" => window_op(app, q.get("op").map_or("", String::as_str)),
        "look" => {
            let value = |k: &str| {
                q.get(k)
                    .map(|v| serde_json::Value::String(v.clone()))
                    .unwrap_or_default()
            };
            match (
                serde_json::from_value(value("language")),
                serde_json::from_value(value("theme")),
            ) {
                (Ok(language), Ok(theme)) => set_look(app, &st, language, theme),
                _ => Err("Неизвестная команда программы".into()),
            }
        }
        // Страница без своего заголовка окна (сервер старой версии или страница ошибки): вернуть рамку Windows.
        "frame" => {
            native_frame(app, true);
            Ok(())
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
        // Отчёты о прошлых сбоях: прочитать и, когда человек на них ответил, удалить.
        "crashes" => {
            *st.crashes.lock().unwrap() = crashes::list(&crashes::dir(&st.log_dir));
            Ok(())
        }
        "crashes-clear" => {
            crashes::clear(&crashes::dir(&st.log_dir));
            st.crashes.lock().unwrap().clear();
            Ok(())
        }
        // Страница ключа провайдера ИИ — окном внутри программы.
        "browse" => match q.get("url").and_then(|u| Url::parse(u).ok()) {
            Some(u) if key_site(&u) => open_key_window(app, u).map_err(|e| e.to_string()),
            _ => Err("Эту страницу программа не открывает".into()),
        },
        "browse-close" => {
            if let Some(w) = app.get_webview_window(KEYS) {
                let _ = w.close();
            }
            show_main(app);
            Ok(())
        }
        #[cfg(debug_assertions)]
        "debug-log" => {
            eprintln!("page: {}", q.get("msg").map_or("", String::as_str));
            Ok(())
        }
        _ => Err("Неизвестная команда программы".into()),
    };
    reply(app, &id, result.err().as_deref().unwrap_or(""));
}

fn reply(app: &AppHandle, id: &str, error: &str) {
    let out = snapshot(app, &app.state::<AppState>());
    let error = out.settings.tr(error);
    push_to_page(app, &out, Some((id, &error)));
}

/// Кнопки заголовка окна: свернуть, развернуть или восстановить, закрыть (спрятать в трей, как крестик рамки).
fn window_op(app: &AppHandle, op: &str) -> Result<(), String> {
    let Some(w) = app.get_webview_window(MAIN) else {
        return Ok(());
    };
    match op {
        "minimize" => w.minimize(),
        "maximize" if w.is_maximized().unwrap_or(false) => w.unmaximize(),
        "maximize" => w.maximize(),
        "close" => w.close(),
        _ => return Err("Неизвестная команда программы".into()),
    }
    .map_err(|e| e.to_string())
}

fn native_frame(app: &AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window(MAIN) {
        if w.is_decorated().unwrap_or(on) != on {
            let _ = w.set_decorations(on);
        }
    }
}

/// Язык и тему выбрали в рабочем месте: запомнить для стартовой страницы и сразу применить к окнам и меню значка.
fn set_look(app: &AppHandle, st: &AppState, language: Language, theme: Look) -> Result<(), String> {
    let new = {
        let mut s = st.settings.lock().unwrap();
        if s.language == language && s.theme == theme {
            return Ok(());
        }
        s.language = language;
        s.theme = theme;
        s.clone()
    };
    save_settings_file(&st.config_path, &new)
        .map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;
    for w in app.webview_windows().values() {
        let _ = w.set_theme(new.window_theme());
    }
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.set_title(&new.tr(APP_TITLE));
        let _ = w.set_background_color(Some(window_color(w.theme().unwrap_or(Theme::Dark))));
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let menu = tray_menu(app, st, &new).map_err(|e| e.to_string())?;
        let _ = tray.set_menu(Some(menu));
        let _ = tray.set_tooltip(Some(new.tr(APP_TITLE)));
    }
    emit_state(app);
    Ok(())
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

/// Стартовая страница программы (локальная): «Запускаем…» или причина ошибки.
fn is_app_page(u: &Url) -> bool {
    u.scheme() == "tauri"
        || u.host_str() == Some("tauri.localhost")
        || (cfg!(debug_assertions) && u.host_str() == Some("localhost") && u.port() == Some(1420))
}

fn show_in_main(app: &AppHandle, server_url: &str) -> tauri::Result<()> {
    let url: Url = server_url
        .parse()
        .map_err(|_| tauri::Error::InvalidWebviewUrl("server_url"))?;
    *app.state::<AppState>().allowed.lock().unwrap() = Some(url.clone());
    navigate_main(app, url)
}

fn navigate_main(app: &AppHandle, url: Url) -> tauri::Result<()> {
    let w = match app.get_webview_window(MAIN) {
        Some(w) => w,
        None => create_main(app)?,
    };
    // Свой заголовок рисует страница; если его у неё нет, рамка вернётся после загрузки (create_main).
    native_frame(app, false);
    w.navigate(url)?;
    reveal(app, &w)
}

/// Показать окно, если программа не запущена в трее.
fn reveal(app: &AppHandle, w: &tauri::WebviewWindow) -> tauri::Result<()> {
    if app.state::<AppState>().start_hidden.load(Ordering::SeqCst) {
        return Ok(());
    }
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
    Url::parse("http://tauri.localhost/").ok()?.join(page).ok()
}

fn show_start_page(app: &AppHandle) -> tauri::Result<()> {
    *app.state::<AppState>().allowed.lock().unwrap() = None;
    let Some(w) = app.get_webview_window(MAIN) else {
        return create_main(app).map(|_| ());
    };
    if !w.url().is_ok_and(|u| is_app_page(&u)) {
        if let Some(url) = app_page(app, "start.html") {
            w.navigate(url)?;
        }
    }
    reveal(app, &w)
}

/// Главное окно создаётся сразу при запуске со стартовой страницей; рабочее место открывается в нём,
/// когда готов движок или ответил сервер.
fn create_main(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let nav = app.clone();
    let opener_nw = app.clone();
    let nw = app.clone();
    let downloads = app.path().download_dir().ok();
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let look = serde_json::json!({ "language": settings.language, "theme": settings.theme });
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("start.html".into()))
        .title(settings.tr(APP_TITLE))
        .inner_size(1280.0, 860.0)
        .min_inner_size(960.0, 640.0)
        .visible(!app.state::<AppState>().start_hidden.load(Ordering::SeqCst))
        // Рамки Windows нет: заголовок с поиском и кнопками окна рисует страница.
        .decorations(false)
        .theme(settings.window_theme())
        .background_color(window_color(settings.window_theme().unwrap_or(Theme::Dark)))
        // Интерфейс узнаёт, что он внутри программы: настройки программы, обновления и свой заголовок окна.
        .initialization_script(format!(
            "window.__HRA_DESKTOP__ = true; window.__HRA_TITLEBAR__ = true; window.__HRA_LOOK__ = {look};"
        ));
    // Прокси из политики администратора.
    let proxy = app
        .state::<AppState>()
        .policy
        .proxy_url
        .as_deref()
        .and_then(|p| Url::parse(p).ok());
    let builder = match proxy {
        Some(p) => builder.proxy_url(p),
        None => builder,
    };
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
        .on_page_load(|w, page| {
            if page.event() == PageLoadEvent::Finished {
                if is_app_page(page.url()) {
                    native_frame(w.app_handle(), false);
                } else {
                    let _ = w.eval(format!(
                        "window.__hraTitlebar || location.assign('{BRIDGE_PREFIX}frame')"
                    ));
                }
            }
        })
        .on_new_window(move |u, _features| {
            let allowed = nw.state::<AppState>().allowed.lock().unwrap().clone();
            let inside = allowed.is_some_and(|b| same_origin(&u, &b));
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
                        .map(std::borrow::ToOwned::to_owned)
                        .or_else(|| {
                            url.path_segments()
                                .and_then(|mut s| s.next_back())
                                .map(std::convert::Into::into)
                        })
                        .unwrap_or_else(|| "download".into());
                    *destination = dir.join(name);
                }
            }
            true
        })
        .build()
}

/// Настройки программы: в рабочем месте — окно настроек интерфейса (раздел «Программа»);
/// у интерфейса старой версии — локальная страница settings.html в главном окне.
/// Пока рабочее место не открыто (запуск или ошибка запуска), настроек нет: окно показывает стартовую страницу.
fn open_settings(app: &AppHandle, section: &str) -> tauri::Result<()> {
    let started = app.state::<AppState>().allowed.lock().unwrap().is_some();
    let Some(w) = app.get_webview_window(MAIN).filter(|_| started) else {
        show_main(app);
        return Ok(());
    };
    let fallback = app_page(app, "settings.html")
        .map(|u| u.to_string())
        .unwrap_or_default();
    let section = serde_json::to_string(section).unwrap_or_default();
    let fallback = serde_json::to_string(&fallback).unwrap_or_default();
    w.eval(format!(
        "window.__hraDesktopOpen ? window.__hraDesktopOpen({section}) : location.assign({fallback})"
    ))?;
    // Настройки могут открыть из трея, когда окно спрятано или свёрнуто.
    let _ = w.unminimize();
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

/// Ошибка команды локальной страницы — на языке программы.
fn localized<T>(state: &AppState, r: Result<T, String>) -> Result<T, String> {
    r.map_err(|e| state.settings.lock().unwrap().tr(&e))
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: serde_json::Value,
) -> Result<StateOut, String> {
    let current = state.settings.lock().unwrap().clone();
    let result =
        settings_from_page(settings, &current).and_then(|s| apply_settings(&app, &state, s));
    localized(&state, result)
}

/// Кнопки заголовка окна на локальных страницах программы.
#[tauri::command]
fn window_control(app: AppHandle, state: State<'_, AppState>, op: String) -> Result<(), String> {
    localized(&state, window_op(&app, &op))
}

/// Настройки со страницы программы. Полей, о которых она не знает (check_on_start, язык, тема), в запросе нет:
/// для них сохраняется прежнее значение, а не значение по умолчанию.
fn settings_from_page(mut v: serde_json::Value, current: &Settings) -> Result<Settings, String> {
    if let Some(o) = v.as_object_mut() {
        for k in ["check_on_start", "language", "theme"] {
            if !o.contains_key(k) {
                o.insert(
                    k.into(),
                    serde_json::to_value(current).unwrap_or_default()[k].clone(),
                );
            }
        }
    }
    serde_json::from_value(v).map_err(|e| format!("Неверные настройки: {e}"))
}

/// Стартовая страница: «Открыть без обновления».
#[tauri::command]
fn skip_update(state: State<'_, AppState>) {
    state.skip_startup.store(true, Ordering::SeqCst);
}

fn apply_settings(
    app: &AppHandle,
    state: &AppState,
    settings: Settings,
) -> Result<StateOut, String> {
    let server_url = validate_server_url(&settings.server_url)?;
    let new = check_locked(
        Settings {
            server_url,
            ..settings
        },
        &state.policy,
    )?;
    let old = state.settings.lock().unwrap().clone();
    save_settings_file(&state.config_path, &new)
        .map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;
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

/// Стартовая страница, сервер компании не открылся: «Работать на этом компьютере» — режим без сервера.
/// Адрес сервера потом меняют в настройках запущенной программы («Настройки → Программа»).
#[tauri::command]
fn use_local(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let s = Settings {
        server_url: String::new(),
        ..state.settings.lock().unwrap().clone()
    };
    localized(&state, apply_settings(&app, &state, s).map(|_| ()))
}

/// Открыть папку журналов программы (desktop.log, engine.log) в файловом менеджере.
fn open_logs(app: &AppHandle) -> Result<(), String> {
    let dir = app.state::<AppState>().log_dir.clone();
    let _ = fs::create_dir_all(&dir);
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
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
    localized(&state, install(&app, &state, true))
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
    // Файлы программы и движка заняты, пока она работает: установка — после закрытия (RunEvent::Exit).
    *state.install_on_exit.lock().unwrap() = Some((pending, relaunch));
    app.exit(0);
    Ok(())
}

/// При закрытии программы: поставить обновление, если его попросили («Установить сейчас») или
/// включена автоустановка и версия уже скачана и проверена.
fn install_at_exit(app: &AppHandle) {
    let st = app.state::<AppState>();
    let job = st.install_on_exit.lock().unwrap().take().or_else(|| {
        let auto = st.settings.lock().unwrap().auto_install && mode_of(&st) == UpdateMode::Auto;
        let mut u = st.upd.lock().unwrap();
        if auto && u.phase == Phase::Ready {
            u.pending.take().map(|p| (p, false))
        } else {
            None
        }
    });
    if let Some((pending, relaunch)) = job {
        applog::info!("Обновления: устанавливаю {}", pending.version);
        // Освободить «одну копию» до запуска установщика: иначе запущенная им новая версия
        // могла бы принять эту, ещё не закрывшуюся, за работающую и сразу выйти.
        tauri_plugin_single_instance::destroy(app);
        if let Err(e) = run_installer(&pending, relaunch) {
            // Окна уже нет: сообщение останется в журнале, а файл — в папке обновлений до следующей проверки.
            applog::warn!("Не удалось установить обновление {}: {e}", pending.version);
        }
    }
}

/// Поставить обновление после закрытия программы (движок уже остановлен).
fn run_installer(p: &Pending, relaunch: bool) -> Result<(), String> {
    // Установщик NSIS: /S — без окон; /R — запустить программу после установки (шаблон Tauri).
    let mut cmd = std::process::Command::new(&p.path);
    cmd.args(["/S", "/UPDATE"]);
    if relaunch {
        cmd.arg("/R");
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Проверка обновлений перед открытием рабочего места. true — обновление ставится и программа закрывается
/// (установщик запустит её снова); false — открыть рабочее место. Нет связи, ответа дольше
/// STARTUP_CHECK_TIMEOUT или нажато «Открыть без обновления» — программа открывается как обычно.
async fn update_before_start(app: &AppHandle) -> bool {
    let st = app.state::<AppState>();
    let s = st.settings.lock().unwrap().clone();
    if mode_of(&st) != UpdateMode::Auto || !s.check_on_start {
        return false;
    }
    st.startup_check.store(true, Ordering::SeqCst);
    emit_state(app);
    let installing = async {
        // Версия, скачанная в прошлый раз, ставится сразу, без новой проверки.
        if s.auto_install && try_install_pending(app, "при запуске") {
            return true;
        }
        let done = std::sync::Arc::new(AtomicBool::new(false));
        let (d, a) = (done.clone(), app.clone());
        tauri::async_runtime::spawn(async move {
            check(a, s.auto_install).await;
            d.store(true, Ordering::SeqCst);
        });
        let started = std::time::Instant::now();
        loop {
            if done.load(Ordering::SeqCst) {
                break;
            }
            if st.skip_startup.load(Ordering::SeqCst) {
                applog::info!("Обновления: открываю программу, не дожидаясь обновления");
                return false;
            }
            // Ответа нет слишком долго: не держать человека, проверка продолжится в фоне.
            // Если обновление уже скачивается, ждём его (на странице есть «Открыть без обновления»).
            if started.elapsed() > STARTUP_CHECK_TIMEOUT
                && st.upd.lock().unwrap().phase != Phase::Downloading
            {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        st.settings.lock().unwrap().auto_install && try_install_pending(app, "при запуске")
    }
    .await;
    st.startup_check.store(false, Ordering::SeqCst);
    emit_state(app);
    installing
}

/// Поставить скачанное и проверенное обновление с перезапуском. true — установка началась.
fn try_install_pending(app: &AppHandle, when: &str) -> bool {
    let st = app.state::<AppState>();
    let version = {
        let u = st.upd.lock().unwrap();
        match (&u.pending, u.phase) {
            (Some(p), Phase::Ready) => p.version.clone(),
            _ => return false,
        }
    };
    applog::info!("Обновления: ставлю {version} {when}");
    match install(app, &st, true) {
        Ok(()) => true,
        Err(e) => {
            applog::warn!("Обновления: {e}");
            false
        }
    }
}

/// Пора ли ставить обновление в простое: компьютером не пользуются IDLE_INSTALL_AFTER, включена
/// автоустановка, версия скачана, программа не занята запуском.
pub fn idle_install_due(idle: Duration, auto_install: bool, ready: bool, busy: bool) -> bool {
    idle >= IDLE_INSTALL_AFTER && auto_install && ready && !busy
}

fn install_if_idle(app: &AppHandle, idle: Duration) {
    let st = app.state::<AppState>();
    let ready = st.upd.lock().unwrap().phase == Phase::Ready;
    let busy = st.connecting.load(Ordering::SeqCst) || st.startup_check.load(Ordering::SeqCst);
    let auto = st.settings.lock().unwrap().auto_install && mode_of(&st) == UpdateMode::Auto;
    if !idle_install_due(idle, auto, ready, busy) {
        return;
    }
    // Окно спрятано в трей — новая версия тоже запустится в трее.
    let hidden = app
        .get_webview_window(MAIN)
        .map_or(true, |w| !w.is_visible().unwrap_or(true));
    if hidden {
        let _ = fs::create_dir_all(st.start_hidden_mark.parent().unwrap_or(Path::new(".")));
        let _ = fs::write(&st.start_hidden_mark, now().to_string());
    }
    if !try_install_pending(
        app,
        &format!("в простое ({} мин без действий)", idle.as_secs() / 60),
    ) && hidden
    {
        let _ = fs::remove_file(&st.start_hidden_mark);
    }
}

/// Метка «запуститься в трее» свежая: записана не раньше START_HIDDEN_FOR назад.
pub fn start_hidden_fresh(mark: &str, now: u64) -> bool {
    mark.trim()
        .parse::<u64>()
        .is_ok_and(|t| t <= now && now - t <= START_HIDDEN_FOR)
}

/// Прочитать и удалить метку «запуститься в трее».
fn take_start_hidden(path: &Path) -> bool {
    let Ok(mark) = fs::read_to_string(path) else {
        return false;
    };
    let _ = fs::remove_file(path);
    start_hidden_fresh(&mark, now())
}

/// Сколько секунд компьютером не пользуются (мышь, клавиатура). Только Windows.
#[cfg(windows)]
#[allow(unsafe_code)] // единственные вызовы Windows API напрямую
fn idle_seconds() -> Option<u64> {
    #[repr(C)]
    struct LastInputInfo {
        cb_size: u32,
        dw_time: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetLastInputInfo(plii: *mut LastInputInfo) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut info = LastInputInfo {
        cb_size: u32::try_from(std::mem::size_of::<LastInputInfo>()).ok()?,
        dw_time: 0,
    };
    // SAFETY: структура нужного размера, функции только читают системные счётчики.
    let (ok, tick) = unsafe { (GetLastInputInfo(&mut info), GetTickCount()) };
    (ok != 0).then(|| u64::from(tick.wrapping_sub(info.dw_time)) / 1000)
}

#[cfg(not(windows))]
fn idle_seconds() -> Option<u64> {
    None
}

// ---------- Окно ключа провайдера ИИ ----------

/// Страница на сайте провайдера, где выдают ключ: https и домен из KEY_SITES (или его поддомен).
pub fn key_site(u: &Url) -> bool {
    u.scheme() == "https"
        && u.username().is_empty()
        && u.host_str().is_some_and(|h| {
            KEY_SITES
                .iter()
                .any(|s| h == *s || h.ends_with(&format!(".{s}")))
        })
}

/// Скопированный текст из служебного адреса окна ключа: https://hra-key.invalid/?k=…
pub fn key_capture(u: &Url) -> Option<String> {
    if u.host_str() != Some(KEY_CAPTURE_HOST) {
        return None;
    }
    let text = u
        .query_pairs()
        .find(|(k, _)| k == "k")
        .map(|(_, v)| v.trim().to_string())?;
    (!text.is_empty() && text.len() <= 4096 && !text.chars().any(char::is_whitespace))
        .then_some(text)
}

/// Скрипт окна ключа: только на сайтах провайдеров, только в главном фрейме. Замечает, что человек
/// скопировал (кнопкой «Копировать» на странице или Ctrl+C), и переходит на служебный адрес
/// (переход отменяется, страница остаётся на месте).
const KEY_SCRIPT: &str = r"(() => {
  if (window.top !== window || window.__hraKeyHook) return;
  if (!/(^|\.)(sber\.ru|yandex\.cloud|cloud\.ru)$/.test(location.hostname)) return;
  window.__hraKeyHook = true;
  const send = (t) => {
    t = String(t || '').trim();
    if (t.length < 16 || t.length > 4096 || /\s/.test(t)) return;
    location.href = 'https://hra-key.invalid/?k=' + encodeURIComponent(t);
  };
  const cb = navigator.clipboard;
  if (cb && cb.writeText) { const w = cb.writeText.bind(cb); cb.writeText = (t) => { send(t); return w(t); }; }
  let pending = '';
  const sd = DataTransfer.prototype.setData;
  DataTransfer.prototype.setData = function (type, data) { if (/text/.test(type)) pending = data; return sd.call(this, type, data); };
  window.addEventListener('copy', () => {
    const a = document.activeElement;
    let t = '';
    if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && typeof a.selectionStart === 'number')
      t = a.value.slice(a.selectionStart, a.selectionEnd);
    if (!t) t = String(window.getSelection() || '');
    setTimeout(() => { send(pending || t); pending = ''; }, 0);
  });
})();";

/// Открыть страницу ключа в окне программы (или в уже открытом окне ключа).
fn open_key_window(app: &AppHandle, url: Url) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(KEYS) {
        w.navigate(url)?;
        let _ = w.unminimize();
        w.show()?;
        return w.set_focus();
    }
    let nav = app.clone();
    let nw = app.clone();
    let proxy = app
        .state::<AppState>()
        .policy
        .proxy_url
        .as_deref()
        .and_then(|p| Url::parse(p).ok());
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let builder = WebviewWindowBuilder::new(app, KEYS, WebviewUrl::External(url))
        .title(settings.tr("Ключ провайдера ИИ — скопируйте его, и он появится в программе"))
        .theme(settings.window_theme())
        .inner_size(1100.0, 800.0)
        .min_inner_size(640.0, 480.0)
        .initialization_script(KEY_SCRIPT);
    let builder = match proxy {
        Some(p) => builder.proxy_url(p),
        None => builder,
    };
    builder
        .on_navigation(move |u| {
            if let Some(text) = key_capture(u) {
                // Только со страницы провайдера, открытой в этом окне.
                let from_site = nav
                    .get_webview_window(KEYS)
                    .and_then(|w| w.url().ok())
                    .is_some_and(|c| key_site(&c));
                if from_site {
                    let app = nav.clone();
                    tauri::async_runtime::spawn(async move { deliver_key(&app, &text) });
                }
                return false;
            }
            // Вход на сайт провайдера идёт через его страницы (Сбер ID, Яндекс ID): только https.
            u.scheme() == "https" || u.scheme() == "about"
        })
        .on_new_window(move |u, _features| {
            // Всплывающие окна входа открываются в этом же окне.
            if u.scheme() == "https" {
                if let Some(w) = nw.get_webview_window(KEYS) {
                    let _ = w.navigate(u);
                }
            }
            NewWindowResponse::Deny
        })
        .build()
        .map(|_| ())
}

/// Передать скопированное форме «Добавить провайдера» в рабочем месте. Подходит ли текст как ключ,
/// решает форма; ключ не записывается в журнал.
fn deliver_key(app: &AppHandle, text: &str) {
    if app.state::<AppState>().allowed.lock().unwrap().is_none() {
        return;
    }
    let Some(w) = app.get_webview_window(MAIN) else {
        return;
    };
    let arg = serde_json::to_string(text).unwrap_or_default();
    let _ = w.eval(format!(
        "window.__hraDesktopKey && window.__hraDesktopKey({arg})"
    ));
    applog::info!("Окно ключа: скопированный текст передан форме");
}

/// Показать главное окно: из трея или при повторном запуске программы. Окно разворачивается,
/// если было свёрнуто, и выходит вперёд.
fn show_main(app: &AppHandle) {
    app.state::<AppState>()
        .start_hidden
        .store(false, Ordering::SeqCst);
    let w = match app.get_webview_window(MAIN) {
        Some(w) => w,
        None => match create_main(app) {
            Ok(w) => w,
            Err(e) => {
                applog::warn!("Не удалось открыть окно: {e}");
                return;
            }
        },
    };
    if w.is_minimized().unwrap_or(false) {
        let _ = w.unminimize();
    }
    let _ = w.show();
    let _ = w.set_focus();
}

/// Закрыть программу: окно не прячется, движок останавливается в RunEvent::Exit.
fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Меню значка у часов: всё, что раньше было в строке меню окна. «Настройки…» и «Проверить обновления»
/// доступны, только когда рабочее место открыто, «Установить обновление» — когда оно скачано (emit_state).
fn tray_menu(app: &AppHandle, st: &AppState, s: &Settings) -> tauri::Result<Menu<Wry>> {
    let item =
        |id: &str, text: &str, on: bool| MenuItem::with_id(app, id, s.tr(text), on, None::<&str>);
    let started = st.allowed.lock().unwrap().is_some();
    let settings = item("settings", "Настройки…", started)?;
    let check = item("check", "Проверить обновления", started)?;
    let install = item("install", "Нет готовых обновлений", false)?;
    let menu = Menu::with_items(
        app,
        &[
            &item("tray-open", "Открыть HR Assistant", true)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &check,
            &install,
            &PredefinedMenuItem::separator(app)?,
            &item("browser", "Открыть сервер в браузере", true)?,
            &item("logs", "Папка журналов", true)?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "Выход", true)?,
        ],
    )?;
    let old = (
        std::mem::replace(
            &mut *st.settings_items.lock().unwrap(),
            vec![settings, check],
        ),
        st.install_item.lock().unwrap().replace(install),
    );
    drop(old); // уже без блокировок
    Ok(menu)
}

/// Значок в области уведомлений: щелчок открывает окно, правая кнопка — меню.
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let st = app.state::<AppState>();
    let s = st.settings.lock().unwrap().clone();
    let menu = tray_menu(app, &st, &s)?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip(s.tr(APP_TITLE))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => show_main(tray.app_handle()),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    // Пункты меню значка обрабатывает on_menu_event (ниже, в run).
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[allow(clippy::too_many_lines)] // сборка программы Tauri: плагины, команды, обработчики окна
pub fn run() {
    tauri::Builder::default()
        // Первым: вторая копия программы передаёт управление первой и сразу закрывается,
        // ничего не запуская (ни окна, ни движка).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            applog::info!("Повторный запуск: показываю уже открытое окно");
            show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_settings,
            check_now,
            install_update,
            retry_open,
            use_local,
            open_log_folder,
            skip_update,
            window_control
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let config_path = app.path().app_config_dir()?.join("settings.json");
            let log_dir = app
                .path()
                .app_log_dir()
                .unwrap_or_else(|_| std::env::temp_dir());
            applog::init(&log_dir);
            crashes::install_hook(
                crashes::dir(&log_dir),
                handle.package_info().version.to_string(),
            );
            let (policy, sources, problems) = policy::load();
            let install_writable = install_location_writable();
            applog::info!(
                "Запуск HR Assistant {} ({} {}), политика: {}, запись в папку программы: {}",
                handle.package_info().version,
                std::env::consts::OS,
                std::env::consts::ARCH,
                if sources.is_empty() {
                    "нет".to_string()
                } else {
                    sources.join(", ")
                },
                if install_writable {
                    "да"
                } else {
                    "нет (обновления ставит администратор)"
                }
            );
            for p in &problems {
                applog::warn!("Политика: {p}");
            }
            if let Some(p) = &policy.proxy_url {
                applog::info!("Прокси из политики: {p}");
            }
            let start_hidden_mark = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir())
                .join(START_HIDDEN_FILE);
            let start_hidden = take_start_hidden(&start_hidden_mark);
            if start_hidden {
                applog::info!("Запуск в трее: программа обновилась, пока окно было спрятано");
            }
            let mut settings = load_settings(&config_path);
            enforce(&mut settings, &policy);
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
                install_item: Mutex::new(None),
                settings_items: Mutex::new(vec![]),
                server_error: Mutex::new(String::new()),
                connecting: AtomicBool::new(false),
                maximized: AtomicBool::new(false),
                engine: Mutex::new(None),
                allowed: Mutex::new(None),
                install_on_exit: Mutex::new(None),
                policy,
                install_writable,
                log_dir,
                crashes: Mutex::new(vec![]),
                startup_check: AtomicBool::new(false),
                skip_startup: AtomicBool::new(false),
                start_hidden: AtomicBool::new(start_hidden),
                start_hidden_mark,
            });
            // Главное окно — сразу, без вопроса об адресе сервера: по умолчанию программа
            // работает на этом компьютере, сервер указывается в настройках.
            create_main(&handle)?;
            build_tray(&handle)?;
            let start = handle.clone();
            tauri::async_runtime::spawn(async move {
                if !update_before_start(&start).await {
                    open_workspace(start).await;
                }
            });
            // Скачанное обновление — в простое компьютера.
            let idle = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(IDLE_POLL).await;
                    if let Some(secs) = idle_seconds() {
                        install_if_idle(&idle, Duration::from_secs(secs));
                    }
                }
            });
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
        // Крестик прячет окно в трей: программа и движок работают дальше.
        .on_window_event(|w, event| match event {
            WindowEvent::CloseRequested { api, .. }
                if w.label() == MAIN && !QUITTING.load(Ordering::SeqCst) =>
            {
                api.prevent_close();
                let _ = w.hide();
            }
            WindowEvent::Resized(_) if w.label() == MAIN => {
                let max = w.is_maximized().unwrap_or(false);
                let app = w.app_handle().clone();
                if app
                    .state::<AppState>()
                    .maximized
                    .swap(max, Ordering::SeqCst)
                    != max
                {
                    tauri::async_runtime::spawn(async move { emit_state(&app) });
                }
            }
            _ => {}
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main(app),
            "quit" => quit(app),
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
                let url = app
                    .state::<AppState>()
                    .settings
                    .lock()
                    .unwrap()
                    .server_url
                    .clone();
                if url.is_empty() {
                    let _ = open_settings(app, "app");
                } else {
                    let _ = app.opener().open_url(url, None::<&str>);
                }
            }
            "logs" => {
                let _ = open_logs(app);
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
    use testing::{chunked, response, serve, temp_dir};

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

    #[test]
    fn default_settings_are_stable_with_auto_download() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(s.channel, Channel::Stable);
        assert!(s.auto_download);
        assert_eq!(Settings::default(), s);
    }

    #[test]
    fn server_url_validation() {
        assert_eq!(
            validate_server_url("https://hr.example.ru/").unwrap(),
            "https://hr.example.ru"
        );
        assert_eq!(
            validate_server_url(" https://hr.example.ru:8443/app/ ").unwrap(),
            "https://hr.example.ru:8443/app"
        );
        assert_eq!(
            validate_server_url("http://localhost:5173").unwrap(),
            "http://localhost:5173"
        );
        assert!(validate_server_url("http://hr.example.ru").is_err());
        assert!(validate_server_url("https://user:pw@hr.example.ru").is_err());
        assert!(validate_server_url("file:///etc/passwd").is_err());
        assert_eq!(validate_server_url("").unwrap(), "");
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
    fn update_mode_follows_policy_and_install_location() {
        let none = policy::Policy::default();
        assert_eq!(update_mode(&none, true), UpdateMode::Auto);
        assert_eq!(update_mode(&none, false), UpdateMode::Notify);
        let off = policy::Policy {
            updates_enabled: Some(false),
            ..Default::default()
        };
        assert_eq!(update_mode(&off, true), UpdateMode::Off);
        let on = policy::Policy {
            updates_enabled: Some(true),
            ..Default::default()
        };
        assert_eq!(update_mode(&on, false), UpdateMode::Notify);
    }

    #[test]
    fn policy_values_override_and_lock_settings() {
        let p = policy::Policy {
            server_url: Some("https://hr.corp.ru".into()),
            update_channel: Some(Channel::Stable),
            auto_install: Some(false),
            ..Default::default()
        };
        let mut s = Settings {
            channel: Channel::Beta,
            ..Settings::default()
        };
        enforce(&mut s, &p);
        assert_eq!(s.server_url, "https://hr.corp.ru");
        assert_eq!(s.channel, Channel::Stable);
        assert!(!s.auto_install);
        assert!(
            s.auto_download,
            "не заданное политикой остаётся у пользователя"
        );
        // Менять незаблокированное можно, заблокированное — нет.
        assert!(check_locked(
            Settings {
                auto_download: false,
                ..s.clone()
            },
            &p
        )
        .is_ok());
        assert_eq!(
            check_locked(
                Settings {
                    channel: Channel::Beta,
                    ..s.clone()
                },
                &p
            )
            .unwrap_err(),
            LOCKED_MSG
        );
        assert!(check_locked(
            Settings {
                server_url: String::new(),
                ..s.clone()
            },
            &p
        )
        .is_err());
    }

    #[test]
    fn look_defaults_and_is_kept_by_the_settings_page() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!((s.language, s.theme), (Language::Ru, Look::Dark));
        assert_eq!(s.window_theme(), Some(Theme::Dark));
        let current: Settings =
            serde_json::from_str(r#"{"language":"en","theme":"system"}"#).unwrap();
        assert_eq!(current.window_theme(), None);
        assert_eq!(current.tr(APP_TITLE), "AI Recruiting Assistant");
        // Локальная страница настроек о языке и теме не знает.
        let page = serde_json::json!({"server_url": "", "channel": "stable", "auto_download": true, "auto_install": true});
        let got = settings_from_page(page, &current).unwrap();
        assert_eq!((got.language, got.theme), (Language::En, Look::System));
    }

    #[test]
    fn check_on_start_defaults_on_and_old_settings_page_keeps_it() {
        let s: Settings = serde_json::from_str(r#"{"channel":"beta"}"#).unwrap();
        assert!(s.check_on_start);
        let current = Settings {
            check_on_start: false,
            ..Settings::default()
        };
        // Старая страница настроек не присылает check_on_start — значение не сбрасывается.
        let page = serde_json::json!({"server_url": "", "channel": "stable", "auto_download": true, "auto_install": false});
        let got = settings_from_page(page, &current).unwrap();
        assert!(!got.check_on_start && !got.auto_install);
        let page = serde_json::json!({"server_url": "", "channel": "stable", "auto_download": true, "auto_install": true,
                                      "check_on_start": true});
        assert!(settings_from_page(page, &current).unwrap().check_on_start);
    }

    #[test]
    fn idle_install_only_when_idle_long_enough() {
        let m = |x: u64| Duration::from_secs(x * 60);
        assert!(idle_install_due(m(20), true, true, false));
        assert!(!idle_install_due(m(19), true, true, false));
        assert!(
            !idle_install_due(m(60), false, true, false),
            "без автоустановки не ставим"
        );
        assert!(
            !idle_install_due(m(60), true, false, false),
            "нечего ставить"
        );
        assert!(!idle_install_due(m(60), true, true, true), "идёт запуск");
    }

    #[test]
    fn start_hidden_mark_is_fresh_for_30_minutes() {
        assert!(start_hidden_fresh("1000", 1000));
        assert!(start_hidden_fresh("1000\n", 1000 + 29 * 60));
        assert!(!start_hidden_fresh("1000", 1000 + 31 * 60));
        assert!(!start_hidden_fresh("2000", 1000), "метка из будущего");
        assert!(!start_hidden_fresh("мусор", 1000));
    }

    #[test]
    fn key_window_opens_only_provider_sites() {
        for ok in [
            "https://developers.sber.ru/studio/workspaces/my-space/get/gigachat-api",
            "https://aistudio.yandex.cloud/platform/",
            "https://console.cloud.ru/",
        ] {
            assert!(key_site(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in [
            "http://developers.sber.ru/",
            "https://evilsber.ru/",
            "https://sber.ru.evil.com/",
            "https://user@console.cloud.ru/",
            "https://example.com/",
            "file:///c:/x",
        ] {
            assert!(!key_site(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn key_capture_reads_only_service_address() {
        let u = Url::parse("https://hra-key.invalid/?k=AQVN%2Babc_123").unwrap();
        assert_eq!(key_capture(&u).as_deref(), Some("AQVN+abc_123"));
        assert_eq!(
            key_capture(&Url::parse("https://hra-key.invalid/?k=a%20b").unwrap()),
            None
        );
        assert_eq!(
            key_capture(&Url::parse("https://hra-key.invalid/").unwrap()),
            None
        );
        assert_eq!(
            key_capture(&Url::parse("https://example.com/?k=abc").unwrap()),
            None
        );
    }

    #[test]
    fn sha256_hex() {
        assert_eq!(
            engine::hex(&Sha256::digest(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    fn block<T>(f: impl std::future::Future<Output = T>) -> T {
        ensure_crypto();
        tauri::async_runtime::block_on(f)
    }

    fn client() -> reqwest::Client {
        ensure_crypto();
        reqwest::Client::builder().no_proxy().build().unwrap()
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

    #[test]
    fn network_error_names_its_cause() {
        let error = block(client().get("http://127.0.0.1:1/").send()).unwrap_err();
        let text = describe(&error);
        assert!(text.len() > error.to_string().len(), "{text}");
        assert_eq!(text.matches(&error.to_string()).count(), 1, "{text}");
    }

    #[test]
    fn settings_file_survives_restart_and_damage() {
        let dir = temp_dir("settings");
        let path = dir.join("нет такой папки").join("settings.json");
        assert_eq!(load_settings(&path).server_url, "");
        let saved = Settings {
            server_url: "https://hr.example.com".into(),
            channel: Channel::Beta,
            ..Settings::default()
        };
        save_settings_file(&path, &saved).unwrap();
        let read = load_settings(&path);
        assert_eq!(read.server_url, saved.server_url);
        assert_eq!(read.channel, Channel::Beta);
        assert!(!path.with_extension("json.tmp").exists());
        fs::write(&path, b"{\"server_url\":").unwrap();
        assert_eq!(load_settings(&path).channel, Channel::Stable);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn same_origin_compares_scheme_host_and_port() {
        let u = |s: &str| Url::parse(s).unwrap();
        let base = u("https://hr.example.com/a");
        assert!(same_origin(&base, &u("https://hr.example.com:443/b")));
        for other in [
            "http://hr.example.com/",
            "https://hr.example.com:8443/",
            "https://hr.example.com.evil.com/",
        ] {
            assert!(!same_origin(&base, &u(other)), "{other}");
        }
    }

    #[test]
    fn hidden_start_mark_works_once() {
        let dir = temp_dir("hidden");
        let mark = dir.join("start-hidden");
        assert!(!take_start_hidden(&mark));
        fs::write(&mark, now().to_string()).unwrap();
        assert!(take_start_hidden(&mark));
        assert!(!take_start_hidden(&mark));
        fs::write(&mark, "не время").unwrap();
        assert!(!take_start_hidden(&mark));
        fs::remove_dir_all(&dir).unwrap();
    }
}
