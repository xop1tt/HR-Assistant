//! Журнал программы для поддержки: desktop.log в папке журналов (рядом с engine.log движка).
//!
//! Папка: %LOCALAPPDATA%\dev.xop1tt.hr-assistant\logs. Файл больше 2 МБ при запуске переименовывается
//! в desktop.prev.log. В журнал не пишутся пароли, токены и ключи: только события программы.

use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_SIZE: u64 = 2 * 1024 * 1024;

static FILE: Mutex<Option<File>> = Mutex::new(None);

/// Открыть журнал в папке dir. Ошибка не мешает работе программы: журнал просто не пишется.
pub fn init(dir: &Path) -> Option<PathBuf> {
    fs::create_dir_all(dir).ok()?;
    let path = dir.join("desktop.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_SIZE) {
        let _ = fs::rename(&path, dir.join("desktop.prev.log"));
    }
    let f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .ok()?;
    *FILE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(f);
    Some(path)
}

fn timestamp() -> String {
    utc(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs()))
}

/// Время в UTC без сторонних библиотек: 2026-12-18 08:19:38Z.
fn utc(secs: u64) -> String {
    let (days, rem) = (secs / 86_400, secs % 86_400);
    // Дата по алгоритму civil_from_days (H. Hinnant).
    let z = i64::try_from(days).unwrap_or(0) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

pub fn write(level: &str, msg: &str) {
    let line = format!("{} {level} {msg}\n", timestamp());
    #[cfg(debug_assertions)]
    eprint!("{line}");
    if let Some(f) = FILE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_mut()
    {
        let _ = f.write_all(line.as_bytes());
    }
}

/// То же из обработчика паники: не ждёт журнал, если его в этот момент держит упавший поток.
pub fn try_write(level: &str, msg: &str) {
    if let Ok(mut f) = FILE.try_lock() {
        if let Some(f) = f.as_mut() {
            let _ = f.write_all(format!("{} {level} {msg}\n", timestamp()).as_bytes());
        }
    }
}

macro_rules! log_info {
    ($($arg:tt)*) => { $crate::applog::write("INFO", &format!($($arg)*)) };
}
macro_rules! log_warn {
    ($($arg:tt)*) => { $crate::applog::write("WARN", &format!($($arg)*)) };
}
pub(crate) use {log_info as info, log_warn as warn};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_format() {
        let t = timestamp();
        assert_eq!(t.len(), 20, "{t}");
        assert!(t.ends_with('Z') && t.as_bytes()[4] == b'-' && t.as_bytes()[10] == b' ');
    }

    #[test]
    fn dates_match_the_calendar() {
        for (secs, text) in [
            (0, "1970-01-01 00:00:00Z"),
            (951_782_399, "2000-02-28 23:59:59Z"),
            (951_782_400, "2000-02-29 00:00:00Z"),
            (1_709_251_199, "2024-02-29 23:59:59Z"),
            (1_709_251_200, "2024-03-01 00:00:00Z"),
            (1_798_761_599, "2026-12-31 23:59:59Z"),
            (1_798_761_600, "2027-01-01 00:00:00Z"),
        ] {
            assert_eq!(utc(secs), text);
        }
    }

    #[test]
    fn writes_and_rotates() {
        let dir = std::env::temp_dir().join(format!("hra-log-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("desktop.log"),
            vec![b'x'; usize::try_from(MAX_SIZE + 1).unwrap()],
        )
        .unwrap();
        let path = init(&dir).unwrap();
        write("INFO", "проверка");
        assert!(dir.join("desktop.prev.log").is_file());
        assert!(fs::read_to_string(&path).unwrap().contains("INFO проверка"));
        *FILE.lock().unwrap() = None;
        fs::remove_dir_all(&dir).unwrap();
    }
}
