//! Рабочее место в главном окне: локальный движок (engine.rs) или сервер компании.

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager, Url};

use crate::{
    applog, engine,
    net::probe_server,
    state::{emit_state, AppState},
    window::{navigate_main, show_in_main, show_start_page},
};

/// Открыть рабочее место в главном окне: локальный движок или сервер из настроек.
/// Пока идёт запуск, окно показывает стартовую страницу; при ошибке — причину и кнопку «Повторить»
/// (а не белое окно). Настроек на стартовой странице нет: они открываются в запущенной программе.
pub async fn open_workspace(app: AppHandle) {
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
            String::default()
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

pub fn stop_local(st: &AppState) {
    if let Some(mut r) = st.engine.lock().unwrap().take() {
        r.stop();
    }
}
