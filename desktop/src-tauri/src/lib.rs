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
//! Программа» и «Обновления». Интерфейс открыт с адреса движка или сервера и команд Tauri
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
//!
//! Где что лежит: здесь — запуск программы и обработчики событий; settings — настройки, state — общее состояние,
//! workspace и engine — рабочее место и локальный движок, window, keys и tray — окна и значок, bridge и commands —
//! команды страниц, updates и install — проверка, скачивание и установка обновлений, net — запросы в сеть,
//! hello — подтверждение в Windows Hello, когда забыт пароль, policy — политика администратора, applog и crashes — журнал и отчёты о сбоях, i18n — перевод.

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

use tauri::{AppHandle, Manager, WindowEvent};

use install::{
    idle_seconds, install_at_exit, install_if_idle, install_location_writable, mode_of,
    take_start_hidden, update_before_start, UpdateMode, START_HIDDEN_FILE,
};
use settings::{enforce, load_settings};
use state::{emit_state, AppState, Phase, UpdState};
use tray::{build_tray, on_menu, QUITTING};
use updates::check;
use window::{create_main, show_main, MAIN};
use workspace::{open_workspace, stop_local};

mod applog;
mod bridge;
mod commands;
mod crashes;
mod engine;
mod hello;
mod i18n;
mod install;
mod keys;
mod net;
pub mod policy;
mod settings;
mod state;
#[cfg(test)]
mod testing;
mod tray;
mod updates;
mod window;
mod workspace;

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
const IDLE_POLL: Duration = Duration::from_secs(60);

/// Папка журналов. Во временную папку не пишем ничего: она может быть общей для всех пользователей компьютера.
fn log_dir<R: tauri::Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    app.path()
        .app_log_dir()
        .or_else(|_| Ok(app.path().app_config_dir()?.join("logs")))
}

/// Запуск программы: журнал, политика, настройки, окно и значок в трее.
fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let config_path = app.path().app_config_dir()?.join("settings.json");
    let log_dir = log_dir(&handle)?;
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
    // Отметка нужна только после обновления: без локальной папки держим её рядом с настройками.
    let start_hidden_mark = app
        .path()
        .app_local_data_dir()
        .or_else(|_| app.path().app_config_dir())?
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
            error: String::default(),
            last_check: None,
            downloaded: 0,
            total: None,
            pending: None,
        }),
        config_path,
        checking: AtomicBool::new(false),
        install_item: Mutex::new(None),
        settings_items: Mutex::new(vec![]),
        server_error: Mutex::new(String::default()),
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
    start_background(handle);
    Ok(())
}

/// Работа без участия человека: открыть рабочее место, ставить обновления в простое и проверять канал.
fn start_background(handle: AppHandle) {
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
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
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
            commands::get_state,
            commands::save_settings,
            commands::check_now,
            commands::install_update,
            commands::retry_open,
            commands::use_local,
            commands::open_log_folder,
            commands::skip_update,
            commands::window_control
        ])
        .setup(setup)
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
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .build(tauri::generate_context!())
        .expect("error while running HR Assistant")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                // Движок закрывается вместе с программой (иначе установщик обновления не заменит его файлы).
                stop_local(&app.state::<AppState>());
                install_at_exit(app);
            }
        });
}
