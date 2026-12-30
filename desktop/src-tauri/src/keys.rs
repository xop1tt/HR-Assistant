//! Окно ключа: страница провайдера ИИ, где выдают API-ключ, внутри программы.

use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

use crate::{applog, state::AppState, window::MAIN};

/// Окно страницы ключа провайдера ИИ.
pub const KEYS: &str = "keys";
/// Служебный адрес: скрипт окна ключа переходит на него со скопированным текстом, переход отменяется.
const KEY_CAPTURE_HOST: &str = "hra-key.invalid";
/// Сайты провайдеров, где выдают ключи: только их программа открывает в окне ключа и только там
/// замечает скопированное.
const KEY_SITES: &[&str] = &["sber.ru", "yandex.cloud", "cloud.ru"];

/// Страница на сайте провайдера, где выдают ключ: https и домен из KEY_SITES (или его поддомен).
pub fn key_site(u: &Url) -> bool {
    u.scheme() == "https"
        && u.username().is_empty()
        && u.host_str().is_some_and(|h| {
            KEY_SITES
                .iter()
                .any(|s| h == *s || h.ends_with(&format!(".{s}")))
        })
}

/// Скопированный текст из служебного адреса окна ключа: https://hra-key.invalid/?k=…
pub fn key_capture(u: &Url) -> Option<String> {
    if u.host_str() != Some(KEY_CAPTURE_HOST) {
        return None;
    }
    let text = u
        .query_pairs()
        .find(|(k, _)| k == "k")
        .map(|(_, v)| v.trim().to_string())?;
    (!text.is_empty() && text.len() <= 4096 && !text.chars().any(char::is_whitespace))
        .then_some(text)
}

/// Скрипт окна ключа: только на сайтах провайдеров, только в главном фрейме. Замечает, что человек
/// скопировал (кнопкой «Копировать» на странице или Ctrl+C), и переходит на служебный адрес
/// (переход отменяется, страница остаётся на месте).
const KEY_SCRIPT: &str = r"(() => {
  if (window.top !== window || window.__hraKeyHook) return;
  if (!/(^|\.)(sber\.ru|yandex\.cloud|cloud\.ru)$/.test(location.hostname)) return;
  window.__hraKeyHook = true;
  const send = (t) => {
    t = String(t || '').trim();
    if (t.length < 16 || t.length > 4096 || /\s/.test(t)) return;
    location.href = 'https://hra-key.invalid/?k=' + encodeURIComponent(t);
  };
  const cb = navigator.clipboard;
  if (cb && cb.writeText) { const w = cb.writeText.bind(cb); cb.writeText = (t) => { send(t); return w(t); }; }
  let pending = '';
  const sd = DataTransfer.prototype.setData;
  DataTransfer.prototype.setData = function (type, data) { if (/text/.test(type)) pending = data; return sd.call(this, type, data); };
  window.addEventListener('copy', () => {
    const a = document.activeElement;
    let t = '';
    if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && typeof a.selectionStart === 'number')
      t = a.value.slice(a.selectionStart, a.selectionEnd);
    if (!t) t = String(window.getSelection() || '');
    setTimeout(() => { send(pending || t); pending = ''; }, 0);
  });
})();";

/// Открыть страницу ключа в окне программы (или в уже открытом окне ключа).
pub fn open_key_window(app: &AppHandle, url: Url) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(KEYS) {
        w.navigate(url)?;
        let _ = w.unminimize();
        w.show()?;
        return w.set_focus();
    }
    let nav = app.clone();
    let nw = app.clone();
    let proxy = app
        .state::<AppState>()
        .policy
        .proxy_url
        .as_deref()
        .and_then(|p| Url::parse(p).ok());
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let builder = WebviewWindowBuilder::new(app, KEYS, WebviewUrl::External(url))
        .title(settings.tr("Ключ провайдера ИИ — скопируйте его, и он появится в программе"))
        .theme(settings.window_theme())
        .inner_size(1100.0, 800.0)
        .min_inner_size(640.0, 480.0)
        .initialization_script(KEY_SCRIPT);
    let builder = match proxy {
        Some(p) => builder.proxy_url(p),
        None => builder,
    };
    builder
        .on_navigation(move |u| {
            if let Some(text) = key_capture(u) {
                // Только со страницы провайдера, открытой в этом окне.
                let from_site = nav
                    .get_webview_window(KEYS)
                    .and_then(|w| w.url().ok())
                    .is_some_and(|c| key_site(&c));
                if from_site {
                    let app = nav.clone();
                    tauri::async_runtime::spawn(async move { deliver_key(&app, &text) });
                }
                return false;
            }
            // Вход на сайт провайдера идёт через его страницы (Сбер ID, Яндекс ID): только https.
            u.scheme() == "https" || u.scheme() == "about"
        })
        .on_new_window(move |u, _features| {
            // Всплывающие окна входа открываются в этом же окне.
            if u.scheme() == "https" {
                if let Some(w) = nw.get_webview_window(KEYS) {
                    let _ = w.navigate(u);
                }
            }
            NewWindowResponse::Deny
        })
        .build()
        .map(|_| ())
}

/// Передать скопированное форме «Добавить провайдера» в рабочем месте. Подходит ли текст как ключ,
/// решает форма; ключ не записывается в журнал.
fn deliver_key(app: &AppHandle, text: &str) {
    if app.state::<AppState>().allowed.lock().unwrap().is_none() {
        return;
    }
    let Some(w) = app.get_webview_window(MAIN) else {
        return;
    };
    let arg = serde_json::to_string(text).unwrap_or_default();
    let _ = w.eval(format!(
        "window.__hraDesktopKey && window.__hraDesktopKey({arg})"
    ));
    applog::info!("Окно ключа: скопированный текст передан форме");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_window_opens_only_provider_sites() {
        for ok in [
            "https://developers.sber.ru/studio/workspaces/my-space/get/gigachat-api",
            "https://aistudio.yandex.cloud/platform/",
            "https://console.cloud.ru/",
        ] {
            assert!(key_site(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in [
            "http://developers.sber.ru/",
            "https://evilsber.ru/",
            "https://sber.ru.evil.com/",
            "https://user@console.cloud.ru/",
            "https://example.com/",
            "file:///c:/x",
        ] {
            assert!(!key_site(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn key_capture_reads_only_service_address() {
        let u = Url::parse("https://hra-key.invalid/?k=AQVN%2Babc_123").unwrap();
        assert_eq!(key_capture(&u).as_deref(), Some("AQVN+abc_123"));
        assert_eq!(
            key_capture(&Url::parse("https://hra-key.invalid/?k=a%20b").unwrap()),
            None
        );
        assert_eq!(
            key_capture(&Url::parse("https://hra-key.invalid/").unwrap()),
            None
        );
        assert_eq!(
            key_capture(&Url::parse("https://example.com/?k=abc").unwrap()),
            None
        );
    }
}
