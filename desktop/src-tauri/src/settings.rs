//! Настройки программы: значения по умолчанию, файл settings.json, проверка адреса сервера и значения,
//! которые закрепил администратор (policy.rs).

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{Theme, Url};

use crate::{i18n, policy};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Beta,
}

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Channel::Stable => "stable",
            Channel::Beta => "beta",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub server_url: String,
    pub channel: Channel,
    pub auto_download: bool,
    /// Ставить скачанное обновление при закрытии программы, не спрашивая.
    pub auto_install: bool,
    /// Проверять обновления при запуске и, если включена автоустановка, ставить их до открытия рабочего места.
    pub check_on_start: bool,
    /// Язык и тема из «Настройки → Внешний вид» рабочего места: для стартовой страницы, меню значка и рамок окон.
    pub language: Language,
    pub theme: Look,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Ru,
    En,
}

/// Тема оформления: system — как в Windows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    #[default]
    Dark,
    Light,
    System,
}

impl Settings {
    pub fn tr(&self, text: &str) -> String {
        i18n::tr(self.language == Language::En, text)
    }

    /// Тема окна; None — как в системе.
    pub fn window_theme(&self) -> Option<Theme> {
        match self.theme {
            Look::Dark => Some(Theme::Dark),
            Look::Light => Some(Theme::Light),
            Look::System => None,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        // Стабильный канал по умолчанию: на бету пользователь переходит только сам.
        Self {
            server_url: String::default(),
            channel: Channel::Stable,
            auto_download: true,
            auto_install: true,
            check_on_start: true,
            language: Language::Ru,
            theme: Look::Dark,
        }
    }
}

/// Подставить в настройки значения из политики.
pub fn enforce(s: &mut Settings, p: &policy::Policy) {
    if let Some(u) = &p.server_url {
        s.server_url.clone_from(u);
    }
    if let Some(c) = p.update_channel {
        s.channel = c;
    }
    if let Some(v) = p.auto_download {
        s.auto_download = v;
    }
    if let Some(v) = p.auto_install {
        s.auto_install = v;
    }
}

const LOCKED_MSG: &str = "Эту настройку задаёт администратор компании";

/// Проверить, что пользователь не меняет настройки, заданные политикой. Возвращает итоговые настройки.
pub fn check_locked(requested: Settings, p: &policy::Policy) -> Result<Settings, String> {
    let mut out = requested.clone();
    enforce(&mut out, p);
    if out != requested {
        return Err(LOCKED_MSG.into());
    }
    Ok(out)
}

/// Адрес сервера: https, либо http только для localhost (разработка).
pub fn validate_server_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::default());
    }
    let url = Url::parse(raw).map_err(|_| "Неверный адрес сервера".to_string())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("Адрес сервера должен начинаться с https://".into()),
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err("Неверный адрес сервера".into());
    }
    let mut s = url.origin().ascii_serialization();
    let path = url.path().trim_end_matches('/');
    s.push_str(path);
    Ok(s)
}

pub fn load_settings(path: &PathBuf) -> Settings {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_settings_file(path: &PathBuf, s: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(s).unwrap()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Настройки со страницы программы. Полей, о которых она не знает (check_on_start, язык, тема), в запросе нет:
/// для них сохраняется прежнее значение, а не значение по умолчанию.
pub fn settings_from_page(
    mut v: serde_json::Value,
    current: &Settings,
) -> Result<Settings, String> {
    if let Some(o) = v.as_object_mut() {
        for k in ["check_on_start", "language", "theme"] {
            if !o.contains_key(k) {
                o.insert(
                    k.into(),
                    serde_json::to_value(current).unwrap_or_default()[k].clone(),
                );
            }
        }
    }
    serde_json::from_value(v).map_err(|e| format!("Неверные настройки: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{testing::temp_dir, window::APP_TITLE};

    #[test]
    fn default_settings_are_stable_with_auto_download() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(s.channel, Channel::Stable);
        assert!(s.auto_download);
        assert_eq!(Settings::default(), s);
    }

    #[test]
    fn server_url_validation() {
        assert_eq!(
            validate_server_url("https://hr.example.ru/").unwrap(),
            "https://hr.example.ru"
        );
        assert_eq!(
            validate_server_url(" https://hr.example.ru:8443/app/ ").unwrap(),
            "https://hr.example.ru:8443/app"
        );
        assert_eq!(
            validate_server_url("http://localhost:5173").unwrap(),
            "http://localhost:5173"
        );
        assert!(validate_server_url("http://hr.example.ru").is_err());
        assert!(validate_server_url("https://user:pw@hr.example.ru").is_err());
        assert!(validate_server_url("file:///etc/passwd").is_err());
        assert_eq!(validate_server_url("").unwrap(), "");
    }

    #[test]
    fn policy_values_override_and_lock_settings() {
        let p = policy::Policy {
            server_url: Some("https://hr.corp.ru".into()),
            update_channel: Some(Channel::Stable),
            auto_install: Some(false),
            ..Default::default()
        };
        let mut s = Settings {
            channel: Channel::Beta,
            ..Settings::default()
        };
        enforce(&mut s, &p);
        assert_eq!(s.server_url, "https://hr.corp.ru");
        assert_eq!(s.channel, Channel::Stable);
        assert!(!s.auto_install);
        assert!(
            s.auto_download,
            "не заданное политикой остаётся у пользователя"
        );
        // Менять незаблокированное можно, заблокированное — нет.
        assert!(check_locked(
            Settings {
                auto_download: false,
                ..s.clone()
            },
            &p
        )
        .is_ok());
        assert_eq!(
            check_locked(
                Settings {
                    channel: Channel::Beta,
                    ..s.clone()
                },
                &p
            )
            .unwrap_err(),
            LOCKED_MSG
        );
        assert!(check_locked(
            Settings {
                server_url: String::default(),
                ..s.clone()
            },
            &p
        )
        .is_err());
    }

    #[test]
    fn look_defaults_and_is_kept_by_the_settings_page() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!((s.language, s.theme), (Language::Ru, Look::Dark));
        assert_eq!(s.window_theme(), Some(Theme::Dark));
        let current: Settings =
            serde_json::from_str(r#"{"language":"en","theme":"system"}"#).unwrap();
        assert_eq!(current.window_theme(), None);
        assert_eq!(current.tr(APP_TITLE), "AI Recruiting Assistant");
        // Локальная страница настроек о языке и теме не знает.
        let page = serde_json::json!({"server_url": "", "channel": "stable", "auto_download": true, "auto_install": true});
        let got = settings_from_page(page, &current).unwrap();
        assert_eq!((got.language, got.theme), (Language::En, Look::System));
    }

    #[test]
    fn check_on_start_defaults_on_and_old_settings_page_keeps_it() {
        let s: Settings = serde_json::from_str(r#"{"channel":"beta"}"#).unwrap();
        assert!(s.check_on_start);
        let current = Settings {
            check_on_start: false,
            ..Settings::default()
        };
        // Старая страница настроек не присылает check_on_start — значение не сбрасывается.
        let page = serde_json::json!({"server_url": "", "channel": "stable", "auto_download": true, "auto_install": false});
        let got = settings_from_page(page, &current).unwrap();
        assert!(!got.check_on_start && !got.auto_install);
        let page = serde_json::json!({"server_url": "", "channel": "stable", "auto_download": true, "auto_install": true,
                                      "check_on_start": true});
        assert!(settings_from_page(page, &current).unwrap().check_on_start);
    }

    #[test]
    fn settings_file_survives_restart_and_damage() {
        let dir = temp_dir("settings");
        let path = dir.join("нет такой папки").join("settings.json");
        assert_eq!(load_settings(&path).server_url, "");
        let saved = Settings {
            server_url: "https://hr.example.com".into(),
            channel: Channel::Beta,
            ..Settings::default()
        };
        save_settings_file(&path, &saved).unwrap();
        let read = load_settings(&path);
        assert_eq!(read.server_url, saved.server_url);
        assert_eq!(read.channel, Channel::Beta);
        assert!(!path.with_extension("json.tmp").exists());
        fs::write(&path, b"{\"server_url\":").unwrap();
        assert_eq!(load_settings(&path).channel, Channel::Stable);
        fs::remove_dir_all(&dir).unwrap();
    }
}
