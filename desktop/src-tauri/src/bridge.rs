//! Обмен с интерфейсом рабочего места: команды страницы на служебных адресах /__desktop/… и ответы ей.

use std::collections::HashMap;

use tauri::{AppHandle, Manager, Url};

use crate::{
    commands::{apply_settings, open_logs},
    crashes,
    install::install,
    keys::{key_site, open_key_window, KEYS},
    settings::Channel,
    state::{snapshot, AppState, StateOut},
    updates::check,
    window::{native_frame, set_look, show_main, show_settings_page, window_op, MAIN},
    workspace::open_workspace,
};

/// Служебные адреса интерфейса: переход на них программа перехватывает и выполняет команду.
pub const BRIDGE_PREFIX: &str = "/__desktop/";

/// Команда интерфейса рабочего места: переход на /__desktop/<команда>?id=…&… (страница остаётся на месте).
/// Выполняются только команды, которые есть в стартовой странице и окне настроек программы: состояние,
/// сохранение настроек (адрес сервера проверяется так же), проверка и установка обновлений, повтор.
pub fn bridge(app: &AppHandle, u: &Url) {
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

/// Передать состояние интерфейсу рабочего места (страница движка или сервера команд Tauri не получает).
/// reply — ответ на команду страницы: номер запроса и ошибка (пусто — выполнено).
pub fn push_to_page(app: &AppHandle, out: &StateOut, reply: Option<(&str, &str)>) {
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
