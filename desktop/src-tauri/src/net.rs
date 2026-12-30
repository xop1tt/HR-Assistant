//! Запросы программы в сеть: клиент HTTPS с прокси из политики, проверка сервера и текст ошибок.

use std::time::Duration;

use tauri::{AppHandle, Manager, Url};

use crate::state::AppState;

pub fn ensure_crypto() {
    // ring помечен устаревшим только из-за отсутствия постквантовых алгоритмов; aws-lc
    // требует cmake и усложняет сборку под три системы.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default(); // уже установлен — не ошибка
}

/// Прокси из политики для запросов программы (обновления, проверка сервера).
fn with_proxy(
    b: reqwest::ClientBuilder,
    app: &AppHandle,
) -> Result<reqwest::ClientBuilder, String> {
    match &app.state::<AppState>().policy.proxy_url {
        Some(p) => Ok(b.proxy(reqwest::Proxy::all(p).map_err(|e| format!("прокси {p}: {e}"))?)),
        None => Ok(b),
    }
}

pub fn http_client(app: &AppHandle) -> Result<reqwest::Client, String> {
    // Только HTTPS, в том числе при переадресации GitHub на хранилище файлов.
    let https_only = !cfg!(debug_assertions);
    ensure_crypto();
    with_proxy(reqwest::Client::builder(), app)?
        .user_agent(format!(
            "HR-Assistant-Desktop/{}",
            app.package_info().version
        ))
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::custom(move |a| {
            if a.previous().len() >= 5 {
                a.error("слишком много переадресаций")
            } else if https_only && a.url().scheme() != "https" {
                a.error("переадресация не на HTTPS")
            } else {
                a.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// Отвечает ли сервер по адресу из настроек. Без этой проверки при недоступном сервере
/// или неверном сертификате главное окно остаётся просто белым.
pub async fn probe_server(app: &AppHandle, url: &str) -> Result<(), String> {
    ensure_crypto();
    let client = with_proxy(reqwest::Client::builder(), app)?
        .user_agent(format!(
            "HR-Assistant-Desktop/{}",
            app.package_info().version
        ))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(url).send().await.map_err(|e| describe(&e))?;
    let status = resp.status();
    if status.is_server_error() || status == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("сервер ответил {status}"));
    }
    Ok(())
}

/// Текст ошибки reqwest вместе с причинами (сертификат, отказ в соединении, DNS и т. п.).
fn describe(e: &reqwest::Error) -> String {
    let mut parts = vec![e.to_string()];
    let mut src = std::error::Error::source(e);
    while let Some(s) = src {
        let t = s.to_string();
        if !parts.iter().any(|p| p.contains(&t)) {
            parts.push(t);
        }
        src = s.source();
    }
    parts.join(": ")
}

pub fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{block, client};

    #[test]
    fn network_error_names_its_cause() {
        let error = block(client().get("http://127.0.0.1:1/").send()).unwrap_err();
        let text = describe(&error);
        assert!(text.len() > error.to_string().len(), "{text}");
        assert_eq!(text.matches(&error.to_string()).count(), 1, "{text}");
    }

    #[test]
    fn same_origin_compares_scheme_host_and_port() {
        let u = |s: &str| Url::parse(s).unwrap();
        let base = u("https://hr.example.com/a");
        assert!(same_origin(&base, &u("https://hr.example.com:443/b")));
        for other in [
            "http://hr.example.com/",
            "https://hr.example.com:8443/",
            "https://hr.example.com.evil.com/",
        ] {
            assert!(!same_origin(&base, &u(other)), "{other}");
        }
    }
}
