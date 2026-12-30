//! Главное окно: стартовая страница, рабочее место, настройки, рамка и тема.

use std::sync::atomic::Ordering;

use tauri::{
    webview::{Color, DownloadEvent, NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, Theme, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

use crate::{
    applog,
    bridge::{bridge, BRIDGE_PREFIX},
    net::same_origin,
    settings::{save_settings_file, Language, Look},
    state::{emit_state, AppState},
    tray::{tray_menu, TRAY},
};

pub const MAIN: &str = "main";
pub const APP_TITLE: &str = "AI-ассистент рекрутера";

/// Цвет окна до первой отрисовки страницы: тот же, что фон страницы в этой теме.
fn window_color(theme: Theme) -> Color {
    match theme {
        Theme::Light => Color(0xF5, 0xF6, 0xF8, 0xFF),
        _ => Color(0x1C, 0x1C, 0x1D, 0xFF),
    }
}

/// Стартовая страница программы (локальная): «Запускаем…» или причина ошибки.
fn is_app_page(u: &Url) -> bool {
    u.scheme() == "tauri"
        || u.host_str() == Some("tauri.localhost")
        || (cfg!(debug_assertions) && u.host_str() == Some("localhost") && u.port() == Some(1420))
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

pub fn show_in_main(app: &AppHandle, server_url: &str) -> tauri::Result<()> {
    let url: Url = server_url
        .parse()
        .map_err(|_| tauri::Error::InvalidWebviewUrl("server_url"))?;
    *app.state::<AppState>().allowed.lock().unwrap() = Some(url.clone());
    navigate_main(app, url)
}

pub fn navigate_main(app: &AppHandle, url: Url) -> tauri::Result<()> {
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

pub fn show_start_page(app: &AppHandle) -> tauri::Result<()> {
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
pub fn create_main(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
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
pub fn open_settings(app: &AppHandle, section: &str) -> tauri::Result<()> {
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

pub fn show_settings_page(app: &AppHandle) -> tauri::Result<()> {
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

/// Показать главное окно: из трея или при повторном запуске программы. Окно разворачивается,
/// если было свёрнуто, и выходит вперёд.
pub fn show_main(app: &AppHandle) {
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

/// Кнопки заголовка окна: свернуть, развернуть или восстановить, закрыть (спрятать в трей, как крестик рамки).
pub fn window_op(app: &AppHandle, op: &str) -> Result<(), String> {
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

pub fn native_frame(app: &AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window(MAIN) {
        if w.is_decorated().unwrap_or(on) != on {
            let _ = w.set_decorations(on);
        }
    }
}

/// Язык и тему выбрали в рабочем месте: запомнить для стартовой страницы и сразу применить к окнам и меню значка.
pub fn set_look(
    app: &AppHandle,
    st: &AppState,
    language: Language,
    theme: Look,
) -> Result<(), String> {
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
