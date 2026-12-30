//! Отчёты о сбоях: паника программы и ошибки движка (backend/app/crashes.py) лежат файлами crash-*.json в папке
//! журналов. При следующем открытии рабочего места интерфейс показывает отчёт и предлагает его отправить; сама
//! программа ничего не отправляет.
//!
//! Полный текст паники пишется только в desktop.log: в нём бывают пути и данные. В отчёт идут место в коде
//! и стандартная причина паники без значений.

use std::{
    fs,
    path::{Path, PathBuf},
};

use sha2::{Digest, Sha256};

const MAX_REPORTS: usize = 5;
const MAX_BYTES: u64 = 64 * 1024;

pub fn dir(log_dir: &Path) -> PathBuf {
    log_dir.join("crashes")
}

fn files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let named = p
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("crash-"));
            named && p.extension().is_some_and(|x| x == "json")
        })
        .collect()
}

/// Непоказанные отчёты, новые сначала. Содержимое проверяет интерфейс.
pub fn list(dir: &Path) -> Vec<serde_json::Value> {
    let mut found: Vec<_> = files(dir)
        .into_iter()
        .filter_map(|p| {
            fs::metadata(&p)
                .ok()
                .filter(|m| m.len() <= MAX_BYTES)
                .map(|m| (m.modified().ok(), p))
        })
        .collect();
    found.sort_by(|a, b| b.cmp(a));
    found
        .into_iter()
        .filter_map(|(_, p)| serde_json::from_slice(&fs::read(p).ok()?).ok())
        .take(MAX_REPORTS)
        .collect()
}

pub fn clear(dir: &Path) {
    for p in files(dir) {
        let _ = fs::remove_file(p);
    }
}

/// Стандартные сообщения паники Rust. Остальные в отчёт не идут: в них могут быть имена, пути и куски текста.
const REASONS: &[&str] = &[
    "index out of bounds",
    "range end index",
    "range start index",
    "byte index",
    "attempt to",
    "called `Option::unwrap()` on a `None` value",
    "called `Result::unwrap()` on an `Err` value",
    "RefCell already",
    "already borrowed",
    "already mutably borrowed",
];

fn reason(message: &str) -> &'static str {
    REASONS
        .iter()
        .find(|r| message.starts_with(**r))
        .copied()
        .unwrap_or("")
}

/// Место в коде без начала пути: последние четыре части.
fn place(file: &str, line: u32) -> String {
    let parts: Vec<&str> = file.split(['/', '\\']).collect();
    format!(
        "{}:{line}",
        parts[parts.len().saturating_sub(4)..].join("/")
    )
}

fn report(version: &str, message: &str, file: &str, line: u32) -> serde_json::Value {
    serde_json::json!({
        "kind": "desktop",
        "version": version,
        "os": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        "type": format!("panic {}", reason(message)).trim_end(),
        "frames": [place(file, line)],
    })
}

/// Сохранять отчёт о панике. Программа собрана с panic = "abort", но обработчик успевает отработать до выхода.
pub fn install_hook(dir: PathBuf, version: String) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("");
        let (file, line) = info.location().map_or(("", 0), |l| (l.file(), l.line()));
        let place = place(file, line);
        let _ = fs::create_dir_all(&dir);
        let name = format!(
            "crash-{}.json",
            &crate::engine::hex(&Sha256::digest(place.as_bytes()))[..12]
        );
        let _ = fs::write(
            dir.join(name),
            report(&version, message, file, line).to_string(),
        );
        crate::applog::try_write("ERROR", &format!("Сбой программы: {message} ({place})"));
        previous(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_has_no_values_from_message() {
        let msg =
            r#"called `Result::unwrap()` on an `Err` value: "C:\Users\Иван\резюме.pdf 9001234567""#;
        let text = report(
            "1.2.3",
            msg,
            r"C:\Users\Иван\.cargo\registry\src\idx\tauri-2.13.0\src\app\mod.rs",
            7,
        )
        .to_string();
        for s in ["Иван", "Users", "9001234567", "резюме"] {
            assert!(!text.contains(s), "{s}: {text}");
        }
        assert!(text.contains("tauri-2.13.0/src/app/mod.rs:7"), "{text}");
        assert_eq!(
            reason("index out of bounds: the len is 3"),
            "index out of bounds"
        );
        assert_eq!(
            reason("byte index 1 is not a char boundary; it is inside 'И' of `Иван`"),
            "byte index"
        );
        assert_eq!(reason("Ivan Petrov"), "");
    }

    #[test]
    fn panic_leaves_a_report_without_its_text() {
        let dir = crate::testing::temp_dir("panic");
        let reports = super::dir(&dir);
        install_hook(reports.clone(), "0.7.0".into());
        let line = line!() + 1;
        let _ = std::thread::spawn(|| panic!("резюме Иванова не открылось")).join();
        // Обработчик один на процесс: возвращаем прежний, чтобы не писать отчёты из соседних тестов.
        let _ = std::panic::take_hook();
        let found = list(&reports);
        let frame = format!("src/crashes.rs:{line}");
        let ours = found
            .iter()
            .find(|r| r["frames"][0].as_str().is_some_and(|f| f.ends_with(&frame)))
            .expect("отчёта о панике нет");
        assert_eq!(ours["version"], "0.7.0");
        assert_eq!(ours["type"], "panic");
        assert!(!ours.to_string().contains("Иванова"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_is_short_and_skips_huge_files() {
        let dir = crate::testing::temp_dir("crash-list");
        for i in 0..7 {
            fs::write(
                dir.join(format!("crash-{i}.json")),
                format!("{{\"n\":{i}}}"),
            )
            .unwrap();
        }
        let huge = format!(
            "\"{}\"",
            "x".repeat(usize::try_from(MAX_BYTES).unwrap() + 1)
        );
        fs::write(dir.join("crash-huge.json"), huge).unwrap();
        let found = list(&dir);
        assert_eq!(found.len(), MAX_REPORTS);
        assert!(found.iter().all(|r| r["n"].is_u64()));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_and_clear_touch_only_reports() {
        let dir = std::env::temp_dir().join(format!("hra-crashes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(list(&dir), [] as [serde_json::Value; 0]);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("crash-1.json"), r#"{"kind":"job"}"#).unwrap();
        fs::write(dir.join("crash-2.json"), "не json").unwrap();
        fs::write(dir.join("other.txt"), "x").unwrap();
        assert_eq!(list(&dir), vec![serde_json::json!({"kind": "job"})]);
        clear(&dir);
        assert!(list(&dir).is_empty() && dir.join("other.txt").is_file());
        fs::remove_dir_all(&dir).unwrap();
    }
}
