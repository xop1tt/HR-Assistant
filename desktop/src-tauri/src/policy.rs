//! Политика администратора: централизованная настройка программы в компании.
//!
//! Где лежит (первое найденное значение каждого параметра побеждает):
//! 1. Windows: реестр `HKLM\SOFTWARE\Policies\HR Assistant` (групповая политика на компьютер);
//! 2. Windows: реестр `HKCU\SOFTWARE\Policies\HR Assistant` (групповая политика на пользователя);
//! 3. файл `%ProgramData%\HR Assistant\policy.json`.
//!
//! Каждый заданный параметр обязателен: пользователь видит его в настройках, но изменить не может.
//! Неверное значение пропускается и записывается в журнал программы. Параметры — в wiki, «Установка в компании».

use std::path::PathBuf;

use serde::Serialize;

use crate::settings::Channel;

/// Параметры политики. None — не задан, решает пользователь.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Policy {
    /// Адрес сервера компании: программа работает только с ним. Пустая строка — только на этом компьютере.
    pub server_url: Option<String>,
    pub update_channel: Option<Channel>,
    /// false — программа вообще не обращается за обновлениями (их ставит администратор).
    pub updates_enabled: Option<bool>,
    pub auto_download: Option<bool>,
    pub auto_install: Option<bool>,
    /// Прокси для окна программы, проверки обновлений и движка: http://хост:порт или socks5://хост:порт.
    pub proxy_url: Option<String>,
}

/// Какие настройки заданы политикой (интерфейс показывает их недоступными).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Locked {
    pub server_url: bool,
    pub channel: bool,
    pub updates: bool,
    pub auto_download: bool,
    pub auto_install: bool,
    pub proxy: bool,
}

impl Policy {
    pub fn locked(&self) -> Locked {
        Locked {
            server_url: self.server_url.is_some(),
            channel: self.update_channel.is_some(),
            updates: self.updates_enabled.is_some(),
            auto_download: self.auto_download.is_some(),
            auto_install: self.auto_install.is_some(),
            proxy: self.proxy_url.is_some(),
        }
    }

    pub fn is_empty(&self) -> bool {
        *self == Policy::default()
    }

    /// Дополнить незаданные параметры значениями из `other` (у self приоритет).
    fn fill_from(&mut self, other: Policy) {
        self.server_url = self.server_url.take().or(other.server_url);
        self.update_channel = self.update_channel.or(other.update_channel);
        self.updates_enabled = self.updates_enabled.or(other.updates_enabled);
        self.auto_download = self.auto_download.or(other.auto_download);
        self.auto_install = self.auto_install.or(other.auto_install);
        self.proxy_url = self.proxy_url.take().or(other.proxy_url);
    }

    /// Проверить значения: неверные отбрасываются, причины возвращаются для журнала.
    pub fn validated(mut self) -> (Policy, Vec<String>) {
        let mut problems = Vec::new();
        if let Some(url) = self.server_url.take() {
            match crate::settings::validate_server_url(&url) {
                Ok(u) => self.server_url = Some(u),
                Err(e) => problems.push(format!("ServerUrl «{url}» пропущен: {e}")),
            }
        }
        if let Some(p) = self.proxy_url.take() {
            match validate_proxy(&p) {
                Ok(p) => self.proxy_url = Some(p),
                Err(e) => problems.push(format!("ProxyUrl пропущен: {e}")),
            }
        }
        (self, problems)
    }
}

/// Прокси: http:// или socks5:// с хостом и портом, без логина и пароля в адресе (их не хранят в политике).
pub fn validate_proxy(raw: &str) -> Result<String, String> {
    let url = url::Url::parse(raw.trim()).map_err(|_| "неверный адрес прокси".to_string())?;
    if !matches!(url.scheme(), "http" | "socks5") {
        return Err("адрес прокси должен начинаться с http:// или socks5://".into());
    }
    if url.host_str().is_none() || url.port().is_none() {
        return Err("в адресе прокси нужны хост и порт".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("логин и пароль прокси в адресе не поддерживаются".into());
    }
    Ok(format!(
        "{}://{}:{}",
        url.scheme(),
        url.host_str().unwrap_or_default(),
        url.port().unwrap_or_default()
    ))
}

/// Разбор policy.json. Ключи — как в реестре, в snake_case: server_url, update_channel, updates_enabled,
/// auto_download, auto_install, proxy_url. Параметр неверного типа пропускается, остальные действуют.
pub fn parse_json(bytes: &[u8]) -> Result<(Policy, Vec<String>), String> {
    let v: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let obj = v.as_object().ok_or("ожидается объект JSON")?;
    let mut problems = Vec::new();
    let mut s = |k: &str| match obj.get(k) {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(x)) => Some(x.trim().to_string()),
        Some(_) => {
            problems.push(format!("{k}: нужна строка"));
            None
        }
    };
    let server_url = s("server_url");
    let channel = s("update_channel");
    let proxy_url = s("proxy_url").filter(|p| !p.is_empty());
    let update_channel = match channel.as_deref().map(str::to_ascii_lowercase).as_deref() {
        None => None,
        Some("stable") => Some(Channel::Stable),
        Some("beta") => Some(Channel::Beta),
        Some(_) => {
            problems.push("update_channel: нужно stable или beta".into());
            None
        }
    };
    let mut b = |k: &str| match obj.get(k) {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::Bool(x)) => Some(*x),
        Some(_) => {
            problems.push(format!("{k}: нужно true или false"));
            None
        }
    };
    let policy = Policy {
        server_url,
        update_channel,
        updates_enabled: b("updates_enabled"),
        auto_download: b("auto_download"),
        auto_install: b("auto_install"),
        proxy_url,
    };
    Ok((policy, problems))
}

pub fn file_path() -> PathBuf {
    let base = std::env::var_os("ProgramData")
        .map_or_else(|| PathBuf::from(r"C:\ProgramData"), PathBuf::from);
    base.join("HR Assistant").join("policy.json")
}

#[cfg(windows)]
fn from_registry(root: &windows_registry::Key) -> Policy {
    let Ok(k) = root.open(r"SOFTWARE\Policies\HR Assistant") else {
        return Policy::default();
    };
    let s = |name: &str| k.get_string(name).ok().map(|v| v.trim().to_string());
    let b = |name: &str| k.get_u32(name).ok().map(|v| v != 0);
    Policy {
        server_url: s("ServerUrl"),
        update_channel: s("UpdateChannel").and_then(|c| match c.to_ascii_lowercase().as_str() {
            "stable" => Some(Channel::Stable),
            "beta" => Some(Channel::Beta),
            _ => None,
        }),
        updates_enabled: b("UpdatesEnabled"),
        auto_download: b("AutoDownload"),
        auto_install: b("AutoInstall"),
        proxy_url: s("ProxyUrl").filter(|p| !p.is_empty()),
    }
}

/// Прочитать политику из всех источников. Возвращает политику, откуда она взята и замечания для журнала.
pub fn load() -> (Policy, Vec<String>, Vec<String>) {
    let mut policy = Policy::default();
    let mut sources = Vec::new();
    let mut problems = Vec::new();
    #[cfg(windows)]
    for (name, root) in [
        (
            r"HKLM\SOFTWARE\Policies\HR Assistant",
            windows_registry::LOCAL_MACHINE,
        ),
        (
            r"HKCU\SOFTWARE\Policies\HR Assistant",
            windows_registry::CURRENT_USER,
        ),
    ] {
        let p = from_registry(root);
        if !p.is_empty() {
            sources.push(name.to_string());
            policy.fill_from(p);
        }
    }
    let path = file_path();
    match std::fs::read(&path) {
        Ok(bytes) => match parse_json(&bytes) {
            Ok((p, bad)) => {
                sources.push(path.display().to_string());
                problems.extend(bad.into_iter().map(|b| format!("{}: {b}", path.display())));
                policy.fill_from(p);
            }
            Err(e) => problems.push(format!("{} не прочитан: {e}", path.display())),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => problems.push(format!("{} не прочитан: {e}", path.display())),
    }
    let (policy, mut more) = policy.validated();
    problems.append(&mut more);
    (policy, sources, problems)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_policy_parses_and_validates() {
        let p = parse_json(br#"{"server_url":"https://hr.corp.ru/","update_channel":"stable","updates_enabled":false,
            "proxy_url":"http://proxy.corp.ru:3128","unknown":1}"#)
        .unwrap()
        .0;
        let (p, problems) = p.validated();
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(p.server_url.as_deref(), Some("https://hr.corp.ru"));
        assert_eq!(p.update_channel, Some(Channel::Stable));
        assert_eq!(p.updates_enabled, Some(false));
        assert_eq!(p.proxy_url.as_deref(), Some("http://proxy.corp.ru:3128"));
        let l = p.locked();
        assert!(
            l.server_url
                && l.channel
                && l.updates
                && l.proxy
                && !l.auto_download
                && !l.auto_install
        );
    }

    #[test]
    fn example_policy_from_docs_is_valid() {
        let (p, bad) = parse_json(include_bytes!(
            "../../../deploy/desktop-policy/policy.example.json"
        ))
        .unwrap();
        let (p, problems) = p.validated();
        assert!(
            bad.is_empty() && problems.is_empty(),
            "{bad:?} {problems:?}"
        );
        let l = p.locked();
        assert!(
            l.server_url && l.channel && l.updates && l.auto_download && l.auto_install && l.proxy
        );
    }

    #[test]
    fn empty_server_url_means_local_only() {
        let (p, problems) = parse_json(br#"{"server_url":""}"#).unwrap().0.validated();
        assert_eq!(problems, [] as [std::string::String; 0]);
        assert_eq!(p.server_url.as_deref(), Some(""));
        assert!(p.locked().server_url);
    }

    #[test]
    fn bad_values_are_dropped() {
        let (p, problems) =
            parse_json(br#"{"server_url":"http://hr.corp.ru","proxy_url":"ftp://x:1"}"#)
                .unwrap()
                .0
                .validated();
        assert_eq!(problems.len(), 2);
        assert!(p.is_empty());
        // Неверный тип одного параметра не отменяет остальные.
        let (p, bad) =
            parse_json(br#"{"auto_install":"no","update_channel":"Beta","updates_enabled":1}"#)
                .unwrap();
        assert_eq!(bad.len(), 2, "{bad:?}");
        assert_eq!(p.update_channel, Some(Channel::Beta));
        assert_eq!(p.auto_install, None);
        assert!(parse_json(b"[1]").is_err());
    }

    #[test]
    fn proxy_validation() {
        assert_eq!(
            validate_proxy("socks5://10.0.0.1:1080/").unwrap(),
            "socks5://10.0.0.1:1080"
        );
        assert!(validate_proxy("http://proxy").is_err());
        assert!(validate_proxy("http://u:p@proxy:3128").is_err());
        assert!(validate_proxy("https://proxy:3128").is_err());
    }

    #[test]
    fn first_source_wins() {
        let mut a = Policy {
            update_channel: Some(Channel::Stable),
            ..Default::default()
        };
        a.fill_from(Policy {
            update_channel: Some(Channel::Beta),
            auto_install: Some(false),
            ..Default::default()
        });
        assert_eq!(a.update_channel, Some(Channel::Stable));
        assert_eq!(a.auto_install, Some(false));
    }
}
