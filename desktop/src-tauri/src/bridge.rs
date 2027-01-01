//! Обмен с интерфейсом рабочего места: команды страницы на служебных адресах /__desktop/… и ответы ей.

use std::collections::HashMap;

use tauri::{AppHandle, Manager, Url};

use crate::{
    commands::{apply_settings, open_logs},
    crashes, hello,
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

const UNKNOWN_COMMAND: &str = "Неизвестная команда программы";

/// Команда интерфейса рабочего места: переход на /__desktop/<команда>?id=…&… (страница остаётся на месте).
/// Выполняются только команды, которые есть в стартовой странице и окне настроек программы: состояние,
/// сохранение настроек (адрес сервера проверяется так же), проверка и установка обновлений, повтор.
pub fn bridge(app: &AppHandle, u: &Url) {
    let cmd = u.path().trim_start_matches(BRIDGE_PREFIX);
    let q = Query(u.query_pairs().into_owned().collect());
    let st = app.state::<AppState>();
    let result = match cmd {
        "state" => Ok(()),
        // Интерфейс старой версии (сервер компании ещё не обновлён): настройки программы — своей страницей.
        "settings" => show_settings_page(app).map_err(|e| e.to_string()),
        "save" => save(app, &st, &q),
        "check" => {
            tauri::async_runtime::spawn(check(app.clone(), q.flag("download").unwrap_or(false)));
            Ok(())
        }
        "install" => install(app, &st, true),
        "retry" => {
            tauri::async_runtime::spawn(open_workspace(app.clone()));
            Ok(())
        }
        "logs" => open_logs(app),
        // Забыт пароль: окно Windows Hello. Ответ придёт отдельно, когда человек в нём ответит.
        "hello" => hello::start(app),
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
        _ => window_command(app, &st, cmd, &q),
    };
    reply(app, q.text("id"), result.err().as_deref().unwrap_or(""));
}

/// Параметры команды из адреса.
struct Query(HashMap<String, String>);

impl Query {
    fn text(&self, name: &str) -> &str {
        self.0.get(name).map_or("", String::as_str)
    }

    fn flag(&self, name: &str) -> Option<bool> {
        self.0.get(name).map(|v| v == "1" || v == "true")
    }

    /// Значение для разбора через serde; нет параметра — null.
    fn json(&self, name: &str) -> serde_json::Value {
        self.0
            .get(name)
            .map(|v| serde_json::Value::String(v.clone()))
            .unwrap_or_default()
    }
}

/// Сохранить настройки программы: меняются только присланные.
fn save(app: &AppHandle, st: &AppState, q: &Query) -> Result<(), String> {
    let mut s = st.settings.lock().unwrap().clone();
    if let Some(c) = q.0.get("channel") {
        s.channel = match c.as_str() {
            "beta" => Channel::Beta,
            "stable" => Channel::Stable,
            _ => return Err("Неизвестный канал обновлений".into()),
        };
    }
    s.auto_download = q.flag("auto_download").unwrap_or(s.auto_download);
    s.auto_install = q.flag("auto_install").unwrap_or(s.auto_install);
    s.check_on_start = q.flag("check_on_start").unwrap_or(s.check_on_start);
    if let Some(url) = q.0.get("server_url") {
        s.server_url.clone_from(url);
    }
    apply_settings(app, st, s).map(|_| ())
}

/// Команды про окна программы: своё окно, его вид и окно ключа провайдера ИИ.
fn window_command(app: &AppHandle, st: &AppState, cmd: &str, q: &Query) -> Result<(), String> {
    match cmd {
        // Кнопки заголовка окна: рамку Windows программа не показывает.
        "win" => window_op(app, q.text("op")),
        "look" => match (
            serde_json::from_value(q.json("language")),
            serde_json::from_value(q.json("theme")),
        ) {
            (Ok(language), Ok(theme)) => set_look(app, st, language, theme),
            _ => Err(UNKNOWN_COMMAND.into()),
        },
        // Страница без своего заголовка окна (сервер старой версии или страница ошибки): вернуть рамку Windows.
        "frame" => {
            native_frame(app, true);
            Ok(())
        }
        // Страница ключа провайдера ИИ — окном внутри программы.
        "browse" => match Url::parse(q.text("url")) {
            Ok(u) if key_site(&u) => open_key_window(app, u).map_err(|e| e.to_string()),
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
            eprintln!("page: {}", q.text("msg"));
            Ok(())
        }
        _ => Err(UNKNOWN_COMMAND.into()),
    }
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
