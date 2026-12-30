//! Установка скачанного обновления: сразу, при запуске, при закрытии и в простое компьютера.

use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{
    applog, policy,
    state::{emit_state, now, AppState, Pending, Phase},
    updates::check,
    window::MAIN,
};

/// Сколько при запуске ждать ответа о новой версии; дольше — рабочее место открывается, проверка идёт в фоне.
const STARTUP_CHECK_TIMEOUT: Duration = Duration::from_secs(15);
/// Сколько компьютер должен простаивать (без мыши и клавиатуры), чтобы поставить скачанное обновление.
const IDLE_INSTALL_AFTER: Duration = Duration::from_secs(20 * 60);
/// Метка «запуститься в трее» после установки в простое: одноразовая, действует 30 минут.
pub const START_HIDDEN_FILE: &str = "start-hidden";
const START_HIDDEN_FOR: u64 = 30 * 60;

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

pub fn mode_of(st: &AppState) -> UpdateMode {
    update_mode(&st.policy, st.install_writable)
}

/// Можно ли записывать туда, где лежит программа: иначе обновление поставить нельзя.
pub fn install_location_writable() -> bool {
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

/// Установить скачанное обновление сейчас. relaunch — открыть новую версию после установки.
pub fn install(app: &AppHandle, state: &AppState, relaunch: bool) -> Result<(), String> {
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
pub fn install_at_exit(app: &AppHandle) {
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
pub async fn update_before_start(app: &AppHandle) -> bool {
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

pub fn install_if_idle(app: &AppHandle, idle: Duration) {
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
        let _ = fs::create_dir_all(
            st.start_hidden_mark
                .parent()
                .unwrap_or_else(|| Path::new(".")),
        );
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
pub fn take_start_hidden(path: &Path) -> bool {
    let Ok(mark) = fs::read_to_string(path) else {
        return false;
    };
    let _ = fs::remove_file(path);
    start_hidden_fresh(&mark, now())
}

/// Сколько секунд компьютером не пользуются (мышь, клавиатура). Только Windows.
#[cfg(windows)]
#[allow(unsafe_code)] // единственные вызовы Windows API напрямую
pub fn idle_seconds() -> Option<u64> {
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
pub fn idle_seconds() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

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
