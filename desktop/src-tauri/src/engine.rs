//! Локальный движок: программа работает без сервера на одном компьютере.
//!
//! Движок — тот же backend (FastAPI), собранный PyInstaller в папку `engine/` ресурсов
//! установщика (desktop/engine/build.py). Программа запускает его на 127.0.0.1 со свободным
//! портом, данными в папке программы (SQLite и файлы резюме) и одноразовым для запуска токеном
//! входа. Движок завершается вместе с программой: она держит открытым его stdin.

use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use tauri::{AppHandle, Manager, Runtime};

/// Первый запуск распаковывает библиотеки и создаёт базу: на медленном диске это не быстро.
const READY_TIMEOUT: Duration = Duration::from_secs(90);
const LOOPBACK: &str = "127.0.0.1,localhost";

pub struct Running {
    pub child: Child,
    /// http://127.0.0.1:PORT
    pub base: String,
    pub token: String,
}

impl Running {
    /// Адрес, по которому главное окно входит в движок.
    pub fn login_url(&self) -> String {
        format!("{}/api/auth/local?token={}", self.base, self.token)
    }

    pub fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::new(), |mut out, b| {
        let _ = write!(out, "{b:02x}"); // запись в строку не бывает неудачной
        out
    })
}

fn random_hex(n: usize) -> Result<String, String> {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).map_err(|e| format!("нет источника случайных чисел: {e}"))?;
    Ok(hex(&b))
}

pub fn engine_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    // Отладочная сборка: движок из desktop/engine/dist после python desktop/engine/build.py.
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("HRA_ENGINE_DIR") {
        return Ok(PathBuf::from(d));
    }
    app.path()
        .resource_dir()
        .map(|d| d.join("engine"))
        .map_err(|e| e.to_string())
}

fn exe(dir: &Path) -> PathBuf {
    dir.join("hra-engine.exe")
}

/// Ключ шифрования API-ключей провайдеров ИИ (HRA_SECRET_KEY): создаётся один раз и хранится
/// в папке данных программы, доступной только пользователю.
pub fn secret_key(data: &Path) -> Result<String, String> {
    let path = data.join("secret.key");
    if let Ok(s) = fs::read_to_string(&path) {
        let s = s.trim().to_string();
        if s.len() >= 32 {
            return Ok(s);
        }
    }
    let key = random_hex(32)?;
    fs::write(&path, &key).map_err(|e| format!("не удалось сохранить ключ: {e}"))?;
    Ok(key)
}

/// Путь для строки подключения SQLAlchemy: прямые слэши и в Windows.
pub fn sqlite_url(path: &Path) -> String {
    format!("sqlite:///{}", path.to_string_lossy().replace('\\', "/"))
}

fn free_port() -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("нет свободного порта: {e}"))?;
    l.local_addr().map(|a| a.port()).map_err(|e| e.to_string())
}

pub fn log_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_log_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("engine.log")
}

/// Последние строки журнала движка: показываются, если он не запустился.
pub fn log_tail(path: &Path) -> String {
    let Ok(mut f) = fs::File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map_or(0, |m| m.len());
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(2000)));
    // Не read_to_string: начало куска может прийтись на середину русской буквы, и тогда не прочиталось бы ничего.
    let mut bytes = Vec::new();
    let _ = f.read_to_end(&mut bytes);
    let s = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = s.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}

/// Папка данных локального режима (SQLite и файлы резюме) — в локальном профиле пользователя.
///
/// Windows: %LOCALAPPDATA%\dev.xop1tt.hr-assistant\local. Раньше данные лежали в перемещаемом профиле
/// (%APPDATA%): в компаниях его синхронизируют с сервером или перенаправляют в сетевую папку, а SQLite
/// по сети портится. Данные прежних версий переносятся при первом запуске.
pub fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let new = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("local");
    if let Ok(old) = app.path().app_data_dir().map(|d| d.join("local")) {
        if let Err(e) = migrate_dir(&old, &new) {
            crate::applog::warn!("Данные из {} не перенесены: {e}", old.display());
            // Не теряем доступ к прежним данным: работаем там же, где раньше.
            return Ok(old);
        }
    }
    Ok(new)
}

/// Перенести папку old в new, если new ещё нет. Сначала переименование, при другом диске — копия,
/// после которой old переименовывается в «local.moved» (на случай, если что-то пошло не так).
pub fn migrate_dir(old: &Path, new: &Path) -> Result<(), String> {
    if old == new || !old.is_dir() || new.exists() {
        return Ok(());
    }
    if let Some(parent) = new.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if fs::rename(old, new).is_ok() {
        crate::applog::info!("Данные перенесены из {} в {}", old.display(), new.display());
        return Ok(());
    }
    let tmp = new.with_extension("partial");
    let _ = fs::remove_dir_all(&tmp);
    copy_dir(old, &tmp).map_err(|e| {
        let _ = fs::remove_dir_all(&tmp);
        e.to_string()
    })?;
    fs::rename(&tmp, new).map_err(|e| e.to_string())?;
    let _ = fs::rename(old, old.with_extension("moved"));
    crate::applog::info!(
        "Данные скопированы из {} в {}",
        old.display(),
        new.display()
    );
    Ok(())
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

pub fn spawn<R: Runtime>(app: &AppHandle<R>) -> Result<Running, String> {
    let dir = engine_dir(app)?;
    let bin = exe(&dir);
    if !bin.is_file() {
        return Err(format!(
            "в установке нет локального движка ({})",
            bin.display()
        ));
    }
    let data = data_dir(app)?;
    fs::create_dir_all(data.join("files"))
        .map_err(|e| format!("нет доступа к {}: {e}", data.display()))?;
    let key = secret_key(&data)?;
    let token = random_hex(32)?;
    let port = free_port()?;

    let log = log_path(app);
    if let Some(d) = log.parent() {
        let _ = fs::create_dir_all(d);
    }
    let _ = fs::rename(&log, log.with_extension("prev.log"));
    let out = fs::File::create(&log).map_err(|e| format!("журнал движка: {e}"))?;
    let err = out.try_clone().map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&bin);
    cmd.arg("--port")
        .arg(port.to_string())
        // Рабочая папка — данные программы: чужой .env из текущей папки не подхватится.
        .current_dir(&data)
        .env("HRA_DATABASE_URL", sqlite_url(&data.join("app.db")))
        .env("HRA_STORAGE_DIR", data.join("files"))
        .env("HRA_STORAGE_BACKEND", "local")
        .env("HRA_LOCAL_TOKEN", &token)
        .env("HRA_SECRET_KEY", key)
        .env("HRA_STATIC_DIR", dir.join("web"))
        .env(
            "HRA_CRASH_DIR",
            crate::crashes::dir(log.parent().unwrap_or(&data)),
        )
        .env("HRA_VERSION", app.package_info().version.to_string())
        .env_remove("HRA_AI_CONFIG_PATH")
        .stdin(Stdio::piped())
        .stdout(out)
        .stderr(err);
    // Прокси компании для запросов движка к провайдерам ИИ и площадкам с резюме: из политики, иначе — как
    // в системе (переменные окружения или настройки прокси Windows). К самому движку — всегда напрямую.
    if let Some(p) = app
        .try_state::<crate::AppState>()
        .and_then(|s| s.policy.proxy_url.clone())
    {
        cmd.env("HTTPS_PROXY", &p)
            .env("HTTP_PROXY", &p)
            .env("ALL_PROXY", &p);
    }
    let no_proxy = std::env::var("NO_PROXY").unwrap_or_default();
    cmd.env(
        "NO_PROXY",
        if no_proxy.is_empty() {
            LOOPBACK.to_string()
        } else {
            format!("{no_proxy},{LOOPBACK}")
        },
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("не удалось запустить движок: {e}"))?;
    Ok(Running {
        child,
        base: format!("http://127.0.0.1:{port}"),
        token,
    })
}

/// Ждать, пока движок ответит на /api/health. `exited` проверяет, не завершился ли процесс.
pub async fn wait_ready(
    base: &str,
    mut exited: impl FnMut() -> Option<String>,
) -> Result<(), String> {
    crate::ensure_crypto();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let started = Instant::now();
    loop {
        if let Some(status) = exited() {
            return Err(format!("движок завершился при запуске ({status})"));
        }
        if let Ok(r) = client.get(format!("{base}/api/health")).send().await {
            if r.status().is_success() {
                return Ok(());
            }
        }
        if started.elapsed() > READY_TIMEOUT {
            return Err("движок не ответил за 90 секунд".into());
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{response, serve, temp_dir};

    #[test]
    fn sqlite_url_uses_forward_slashes() {
        assert_eq!(
            sqlite_url(Path::new("/home/u/.local/share/x/app.db")),
            "sqlite:////home/u/.local/share/x/app.db"
        );
        assert_eq!(
            sqlite_url(Path::new(r"C:\Users\u\AppData\x\app.db")),
            "sqlite:///C:/Users/u/AppData/x/app.db"
        );
    }

    #[test]
    fn secret_key_is_created_once() {
        let dir = std::env::temp_dir().join(format!("hra-key-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let a = secret_key(&dir).unwrap();
        assert_eq!(a.len(), 64);
        assert_eq!(secret_key(&dir).unwrap(), a);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn data_moves_out_of_roaming_profile_once() {
        let root = std::env::temp_dir().join(format!("hra-migrate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let old = root.join("roaming").join("local");
        let new = root.join("localappdata").join("local");
        fs::create_dir_all(old.join("files").join("org")).unwrap();
        fs::write(old.join("app.db"), b"db").unwrap();
        fs::write(old.join("files").join("org").join("r1"), b"cv").unwrap();
        migrate_dir(&old, &new).unwrap();
        assert_eq!(fs::read(new.join("app.db")).unwrap(), b"db");
        assert_eq!(
            fs::read(new.join("files").join("org").join("r1")).unwrap(),
            b"cv"
        );
        assert!(!old.exists());
        // Повторно ничего не делает, новая папка не перезаписывается.
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("app.db"), b"other").unwrap();
        migrate_dir(&old, &new).unwrap();
        assert_eq!(fs::read(new.join("app.db")).unwrap(), b"db");
        // Копия (как при другом диске) тоже переносит всё.
        let copy = root.join("copy");
        copy_dir(&new, &copy).unwrap();
        assert_eq!(
            fs::read(copy.join("files").join("org").join("r1")).unwrap(),
            b"cv"
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn tokens_differ() {
        assert_ne!(random_hex(32).unwrap(), random_hex(32).unwrap());
    }

    #[test]
    fn damaged_secret_key_is_replaced() {
        let dir = temp_dir("key-damaged");
        fs::write(dir.join("secret.key"), "abc").unwrap();
        let key = secret_key(&dir).unwrap();
        assert_eq!(key.len(), 64);
        assert_eq!(fs::read_to_string(dir.join("secret.key")).unwrap(), key);
        fs::remove_dir_all(&dir).unwrap();
        // Папки нет: ошибка для пользователя, а не паника.
        assert!(secret_key(&dir)
            .unwrap_err()
            .starts_with("не удалось сохранить ключ"));
    }

    #[test]
    fn log_tail_reads_russian_log_from_any_byte() {
        let dir = temp_dir("tail");
        let path = dir.join("engine.log");
        assert_eq!(log_tail(&path), "");
        // Русская буква — два байта: при одной из двух длин кусок начинается с её середины.
        for start in ["", "x"] {
            let lines: Vec<String> = (1..=8).map(|i| format!("строка {i}\n\n")).collect();
            let text = format!("{start}{}\n{}", "ы".repeat(3000), lines.concat());
            fs::write(&path, text).unwrap();
            let tail = log_tail(&path);
            assert_eq!(tail.lines().count(), 6, "{tail}");
            assert!(tail.starts_with("строка 3") && tail.ends_with("строка 8"));
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn login_url_and_stop() {
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "pause"]);
            c
        } else {
            Command::new("cat")
        };
        let child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let mut running = Running {
            child,
            base: "http://127.0.0.1:5000".into(),
            token: "t1".into(),
        };
        assert_eq!(
            running.login_url(),
            "http://127.0.0.1:5000/api/auth/local?token=t1"
        );
        assert!(running.child.try_wait().unwrap().is_none());
        running.stop();
        assert!(running.child.try_wait().unwrap().is_some());
    }

    #[test]
    fn waits_until_engine_is_ready() {
        // Порт уже открыт, но база ещё создаётся: 503 — не готовность.
        let server = serve(vec![
            response(503, b""),
            response(200, br#"{"status":"ok"}"#),
        ]);
        tauri::async_runtime::block_on(wait_ready(&server.base, || None)).unwrap();
        assert_eq!(server.paths(), ["/api/health", "/api/health"]);
    }

    #[test]
    fn engine_that_died_is_reported_at_once() {
        let e = tauri::async_runtime::block_on(wait_ready("http://127.0.0.1:1", || {
            Some("exit code: 3".into())
        }))
        .unwrap_err();
        assert_eq!(e, "движок завершился при запуске (exit code: 3)");
    }
}
