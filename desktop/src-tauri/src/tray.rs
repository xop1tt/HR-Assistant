//! Значок в области уведомлений и его меню.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Wry,
};
use tauri_plugin_opener::OpenerExt;

use crate::{
    commands::open_logs,
    install::install,
    settings::Settings,
    state::AppState,
    updates::check,
    window::{open_settings, show_main, APP_TITLE},
};

pub const TRAY: &str = "tray";
/// Программу закрывают по-настоящему («Выход»): окно больше не прячется в трей, а закрывается.
pub static QUITTING: AtomicBool = AtomicBool::new(false);

/// Меню значка у часов: всё, что раньше было в строке меню окна. «Настройки…» и «Проверить обновления»
/// доступны, только когда рабочее место открыто, «Установить обновление» — когда оно скачано (emit_state).
pub fn tray_menu(app: &AppHandle, st: &AppState, s: &Settings) -> tauri::Result<Menu<Wry>> {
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
    // Прежние пункты удаляются в конце функции, когда блокировки уже сняты.
    let _old_items = std::mem::replace(
        &mut *st.settings_items.lock().unwrap(),
        vec![settings, check],
    );
    let _old_install = st.install_item.lock().unwrap().replace(install);
    Ok(menu)
}

/// Значок в области уведомлений: щелчок открывает окно, правая кнопка — меню.
pub fn build_tray(app: &AppHandle) -> tauri::Result<()> {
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
    // Пункты меню значка обрабатывает on_menu (ниже).
    tray.build(app)?;
    Ok(())
}

/// Пункты меню значка в трее.
pub fn on_menu(app: &AppHandle, id: &str) {
    match id {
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
    }
}

/// Закрыть программу: окно не прячется, движок останавливается в RunEvent::Exit.
fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}
