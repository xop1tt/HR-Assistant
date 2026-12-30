//! Команды Tauri для локальных страниц программы (стартовая и настройки) и общие с bridge.rs действия.

use std::{fs, sync::atomic::Ordering};

use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::{
    install::install,
    settings::{
        check_locked, save_settings_file, settings_from_page, validate_server_url, Settings,
    },
    state::{emit_state, snapshot, AppState, Phase, StateOut},
    updates::check,
    window::window_op,
    workspace::open_workspace,
};

#[tauri::command]
pub fn get_state(app: AppHandle, state: State<'_, AppState>) -> StateOut {
    snapshot(&app, &state)
}

/// Ошибка команды локальной страницы — на языке программы.
fn localized<T>(state: &AppState, r: Result<T, String>) -> Result<T, String> {
    r.map_err(|e| state.settings.lock().unwrap().tr(&e))
}

#[tauri::command]
pub fn save_settings(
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
pub fn window_control(
    app: AppHandle,
    state: State<'_, AppState>,
    op: String,
) -> Result<(), String> {
    localized(&state, window_op(&app, &op))
}

/// Стартовая страница: «Открыть без обновления».
#[tauri::command]
pub fn skip_update(state: State<'_, AppState>) {
    state.skip_startup.store(true, Ordering::SeqCst);
}

pub fn apply_settings(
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
    state.settings.lock().unwrap().clone_from(&new);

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
pub fn retry_open(app: AppHandle) {
    tauri::async_runtime::spawn(open_workspace(app));
}

/// Стартовая страница, сервер компании не открылся: «Работать на этом компьютере» — режим без сервера.
/// Адрес сервера потом меняют в настройках запущенной программы («Настройки → Программа»).
#[tauri::command]
pub fn use_local(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let s = Settings {
        server_url: String::default(),
        ..state.settings.lock().unwrap().clone()
    };
    localized(&state, apply_settings(&app, &state, s).map(|_| ()))
}

/// Открыть папку журналов программы (desktop.log, engine.log) в файловом менеджере.
pub fn open_logs(app: &AppHandle) -> Result<(), String> {
    let dir = app.state::<AppState>().log_dir.clone();
    let _ = fs::create_dir_all(&dir);
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_log_folder(app: AppHandle) -> Result<(), String> {
    open_logs(&app)
}

#[tauri::command]
pub fn check_now(app: AppHandle, download: bool) {
    tauri::async_runtime::spawn(check(app, download));
}

#[tauri::command]
pub fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    localized(&state, install(&app, &state, true))
}
