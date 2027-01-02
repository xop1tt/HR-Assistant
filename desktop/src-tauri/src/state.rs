//! Общее состояние программы (AppState) и его снимок для страниц: стартовой, настроек и рабочего места.

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{menu::MenuItem, AppHandle, Emitter, Manager, Url, Wry};

use crate::{
    bridge::push_to_page,
    engine, hello,
    install::{mode_of, UpdateMode},
    policy,
    settings::Settings,
};

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Idle,
    Checking,
    Downloading,
    Ready,
    Installing,
}

#[derive(Clone, Debug, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

pub struct Pending {
    pub version: String,
    pub path: PathBuf,
}

pub struct UpdState {
    pub phase: Phase,
    pub available: Option<UpdateInfo>,
    pub error: String,
    pub last_check: Option<u64>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub pending: Option<Pending>,
}

pub struct AppState {
    pub settings: Mutex<Settings>,
    pub upd: Mutex<UpdState>,
    pub config_path: PathBuf,
    pub checking: AtomicBool,
    pub install_item: Mutex<Option<MenuItem<Wry>>>,
    /// Пункты меню, которые открывают настройки: доступны, только когда рабочее место открыто.
    pub settings_items: Mutex<Vec<MenuItem<Wry>>>,
    /// Почему не удалось открыть рабочее место: сервер или локальный движок (пусто, если всё в порядке).
    pub server_error: Mutex<String>,
    /// Идёт запуск движка или проверка подключения к серверу.
    pub connecting: AtomicBool,
    /// Главное окно развёрнуто на весь экран: кнопка в заголовке показывает «Восстановить».
    pub maximized: AtomicBool,
    /// Запущенный локальный движок.
    pub engine: Mutex<Option<engine::Running>>,
    /// Адрес, который главное окно сейчас показывает (движок или сервер); всё остальное — во внешнем браузере.
    pub allowed: Mutex<Option<Url>>,
    /// Обновление, которое надо поставить после закрытия программы, и перезапускать ли её.
    pub install_on_exit: Mutex<Option<(Pending, bool)>>,
    /// Политика администратора (реестр или policy.json): заданные ею настройки пользователь не меняет.
    pub policy: policy::Policy,
    /// Может ли программа сама заменить свои файлы (нет, если её поставили на компьютер в Program Files).
    pub install_writable: bool,
    /// Папка журналов программы и движка.
    pub log_dir: PathBuf,
    /// Непоказанные отчёты о сбоях: читаются по команде интерфейса «crashes».
    pub crashes: Mutex<Vec<serde_json::Value>>,
    /// Идёт проверка обновлений перед открытием рабочего места (стартовая страница показывает ход).
    pub startup_check: AtomicBool,
    /// «Открыть без обновления» на стартовой странице.
    pub skip_startup: AtomicBool,
    /// Программа запущена в трее (после установки в простое): окно не показывается, пока его не откроют.
    pub start_hidden: AtomicBool,
    /// Метка «запуститься в трее».
    pub start_hidden_mark: PathBuf,
}

#[derive(Clone, Serialize)]
pub struct StateOut {
    app_version: String,
    pub settings: Settings,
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
    /// Можно ли сменить забытый пароль через Windows Hello.
    hello: bool,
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

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub fn snapshot(app: &AppHandle, st: &AppState) -> StateOut {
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
        hello: hello::SUPPORTED && st.engine.lock().unwrap().is_some(),
        update_mode: mode_of(st),
        locked: st.policy.locked(),
        managed: !st.policy.is_empty(),
        log_dir: st.log_dir.display().to_string(),
        startup_check: st.startup_check.load(Ordering::SeqCst),
        crashes: st.crashes.lock().unwrap().clone(),
        settings,
    }
}

pub fn emit_state(app: &AppHandle) {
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

pub fn set_phase(app: &AppHandle, f: impl FnOnce(&mut UpdState)) {
    {
        let st = app.state::<AppState>();
        let mut u = st.upd.lock().unwrap();
        f(&mut u);
    }
    emit_state(app);
}
