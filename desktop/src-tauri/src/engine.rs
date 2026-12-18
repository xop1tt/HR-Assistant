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
    bytes.iter().map(|b| format!("{b:02x}")).collect()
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
    app.path().resource_dir().map(|d| d.join("engine")).map_err(|e| e.to_string())
}

fn exe(dir: &Path) -> PathBuf {
    dir.join(if cfg!(windows) { "hra-engine.exe" } else { "hra-engine" })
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
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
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
    app.path().app_log_dir().unwrap_or_else(|_| std::env::temp_dir()).join("engine.log")
}

/// Последние строки журнала движка: показываются, если он не запустился.
pub fn log_tail(path: &Path) -> String {
    let Ok(mut f) = fs::File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(2000)));
    let mut s = String::new();
    let _ = f.read_to_string(&mut s);
    let lines: Vec<&str> = s.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(6)..].join("\n")
}

pub fn spawn<R: Runtime>(app: &AppHandle<R>) -> Result<Running, String> {
    let dir = engine_dir(app)?;
    let bin = exe(&dir);
    if !bin.is_file() {
        return Err(format!("в установке нет локального движка ({})", bin.display()));
    }
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?.join("local");
    fs::create_dir_all(data.join("files")).map_err(|e| format!("нет доступа к {}: {e}", data.display()))?;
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
        .env("HRA_VERSION", app.package_info().version.to_string())
        .env_remove("HRA_AI_CONFIG_PATH")
        .stdin(Stdio::piped())
        .stdout(out)
        .stderr(err);
    // Прокси компании для запросов движка к провайдерам ИИ и площадкам с резюме: из политики, иначе — как
    // в системе (переменные окружения или настройки прокси Windows). К самому движку — всегда напрямую.
    if let Some(p) = app.try_state::<crate::AppState>().and_then(|s| s.policy.proxy_url.clone()) {
        cmd.env("HTTPS_PROXY", &p).env("HTTP_PROXY", &p).env("ALL_PROXY", &p);
    }
    let no_proxy = std::env::var("NO_PROXY").unwrap_or_default();
    cmd.env("NO_PROXY", if no_proxy.is_empty() { LOOPBACK.to_string() } else { format!("{no_proxy},{LOOPBACK}") });
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| {
        if e.raw_os_error() == Some(86) {
            // macOS: «Bad CPU type» — движок для Intel на Mac с Apple Silicon без Rosetta.
            "для этого Mac нужен Rosetta 2: выполните в Терминале softwareupdate --install-rosetta".to_string()
        } else {
            format!("не удалось запустить движок: {e}")
        }
    })?;
    Ok(Running { child, base: format!("http://127.0.0.1:{port}"), token })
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

    #[test]
    fn sqlite_url_uses_forward_slashes() {
        assert_eq!(sqlite_url(Path::new("/home/u/.local/share/x/app.db")), "sqlite:////home/u/.local/share/x/app.db");
        assert_eq!(sqlite_url(Path::new(r"C:\Users\u\AppData\x\app.db")), "sqlite:///C:/Users/u/AppData/x/app.db");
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
    fn tokens_differ() {
        assert_ne!(random_hex(32).unwrap(), random_hex(32).unwrap());
    }
}
