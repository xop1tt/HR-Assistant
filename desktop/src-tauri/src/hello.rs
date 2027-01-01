//! Забытый пароль на этом компьютере: подтверждение в Windows Hello (ПИН-код, лицо или отпечаток).
//!
//! Страница входа просит команду hello и получает ответ отдельным вызовом window.__hraDesktopHello({ token, error }):
//! человек может думать над окном Windows сколько угодно, а обычная команда ждёт ответа недолго. Токен — одноразовое
//! разрешение движка задать новый пароль (10 минут). Токен запуска движка странице не передаётся.

use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::{
    applog,
    net::{ensure_crypto, same_origin},
    state::AppState,
    window::MAIN,
};

const ONLY_LOCAL: &str = "Windows Hello помогает только при работе на этом компьютере";
#[cfg(windows)]
const NOT_SET_UP: &str = "На этом компьютере не настроен Windows Hello. Откройте «Параметры → Учётные записи → Варианты входа», задайте ПИН-код и попробуйте ещё раз.";
const ENGINE_REFUSED: &str =
    "Программа не смогла начать смену пароля. Перезапустите её и попробуйте ещё раз.";

/// Есть ли на этой системе Windows Hello в принципе. Настроен ли он, выяснится при нажатии.
pub const SUPPORTED: bool = cfg!(windows);

/// Чем закончилось окно Windows Hello. Под другими системами окна нет и собирается только отказ.
#[cfg_attr(not(windows), allow(dead_code))]
enum Answer {
    Yes,
    /// Человек сам закрыл окно: ошибки нет.
    Cancelled,
    No(&'static str),
}

/// Команда страницы: показать окно Windows Hello и, если человек подтвердил себя, передать ей разрешение.
pub fn start(app: &AppHandle) -> Result<(), String> {
    // Страница сервера компании этого не просит, а если попросит — получит отказ: движок в этом режиме не запущен.
    let (base, token) = app
        .state::<AppState>()
        .engine
        .lock()
        .unwrap()
        .as_ref()
        .map(|r| (r.base.clone(), r.token.clone()))
        .ok_or(ONLY_LOCAL)?;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = match ask(&app).await {
            Answer::Yes => grant(&base, &token).await.map_err(|e| {
                applog::warn!("Windows Hello: движок не дал разрешение: {e}");
                ENGINE_REFUSED
            }),
            Answer::Cancelled => Ok(String::default()),
            Answer::No(reason) => Err(reason),
        };
        answer(&app, &base, result);
    });
    Ok(())
}

/// Одноразовое разрешение задать новый пароль. Даёт его движок, и только программе с токеном запуска.
async fn grant(base: &str, token: &str) -> Result<String, String> {
    ensure_crypto();
    let response = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?
        .post(format!("{base}/api/auth/local/hello"))
        .header("X-Local-Token", token)
        .header("X-Requested-With", "hra")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("ответ {}", response.status()));
    }
    let body = response.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| v["token"].as_str().map(str::to_string))
        .filter(|t| !t.is_empty())
        .ok_or_else(|| "в ответе нет разрешения".to_string())
}

/// Передать ответ странице. Разрешение получает только страница движка: окно за это время могло уйти на другую.
fn answer(app: &AppHandle, base: &str, result: Result<String, &str>) {
    let st = app.state::<AppState>();
    let ours = tauri::Url::parse(base).ok();
    let shown = st.allowed.lock().unwrap().clone();
    let (Some(w), Some(ours), Some(shown)) = (app.get_webview_window(MAIN), ours, shown) else {
        return;
    };
    let here = w.url().is_ok_and(|u| same_origin(&u, &ours));
    if !here || !same_origin(&ours, &shown) {
        return;
    }
    let (token, error) = match result {
        Ok(token) => (token, String::default()),
        Err(e) => (String::default(), st.settings.lock().unwrap().tr(e)),
    };
    let msg = serde_json::json!({ "token": token, "error": error });
    let _ = w.eval(format!(
        "window.__hraDesktopHello && window.__hraDesktopHello({msg})"
    ));
}

#[cfg(not(windows))]
async fn ask(_app: &AppHandle) -> Answer {
    Answer::No("Windows Hello есть только в Windows")
}

/// Показать окно Windows Hello поверх окна программы и дождаться ответа человека.
#[cfg(windows)]
async fn ask(app: &AppHandle) -> Answer {
    use windows::Security::Credentials::UI::UserConsentVerificationResult as R;
    let text = app.state::<AppState>().settings.lock().unwrap().tr(
        "Подтвердите, что это ваш компьютер: программа покажет логин и даст задать новый пароль.",
    );
    // Дескриптор окна нельзя передать в другой поток, число — можно.
    let Some(window) = app
        .get_webview_window(MAIN)
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
    else {
        return Answer::No(ENGINE_REFUSED);
    };
    let result = tauri::async_runtime::spawn_blocking(move || verify(window, &text)).await;
    match result {
        Ok(Ok(R::Verified)) => Answer::Yes,
        Ok(Ok(R::Canceled)) => Answer::Cancelled,
        Ok(Ok(R::DisabledByPolicy)) => {
            Answer::No("Windows Hello отключён администратором этого компьютера")
        }
        Ok(Ok(R::DeviceBusy)) => Answer::No("Windows Hello сейчас занят. Попробуйте ещё раз."),
        Ok(Ok(R::RetriesExhausted)) => {
            Answer::No("Windows Hello не узнал вас. Подождите немного и попробуйте ещё раз.")
        }
        Ok(Ok(_)) => Answer::No(NOT_SET_UP),
        Ok(Err(e)) => {
            applog::warn!("Windows Hello: {e}");
            Answer::No(NOT_SET_UP)
        }
        Err(e) => {
            applog::warn!("Windows Hello: {e}");
            Answer::No(ENGINE_REFUSED)
        }
    }
}

/// Запрос к Windows. Обычный RequestVerificationAsync окна программы не знает, и его окно открывается
/// позади неё, поэтому вызываем вариант для классических программ — с дескриптором окна.
#[cfg(windows)]
#[allow(unsafe_code)]
fn verify(
    window: isize,
    text: &str,
) -> windows::core::Result<windows::Security::Credentials::UI::UserConsentVerificationResult> {
    use windows::{
        core::{factory, HSTRING},
        Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier},
        Win32::{Foundation::HWND, System::WinRT::IUserConsentVerifierInterop},
    };
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
    // SAFETY: interop — живой указатель COM, его тип и вызов описывает пакет windows. Дескриптор Windows
    // проверяет сама: окно закрыли — вернёт ошибку, память по нему никто не читает. Строка живёт до конца
    // вызова, а операция считает свои ссылки сама, поэтому ждать её можно уже после него.
    let asked: windows_future::IAsyncOperation<UserConsentVerificationResult> = unsafe {
        interop.RequestVerificationForWindowAsync(
            HWND(window as *mut std::ffi::c_void),
            &HSTRING::from(text),
        )?
    };
    asked.join()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{block, response, serve};

    #[test]
    fn grant_is_asked_from_engine() {
        let s = serve(vec![response(200, br#"{"token":"once"}"#)]);
        assert_eq!(block(grant(&s.base, "start")).unwrap(), "once");
        assert_eq!(s.paths(), ["/api/auth/local/hello"]);
    }

    #[test]
    fn refusal_and_strange_answers_give_no_grant() {
        for answer in [
            response(404, br#"{"token":"once"}"#),
            response(200, b"{}"),
            response(200, br#"{"token":""}"#),
            response(200, b"not json"),
        ] {
            let s = serve(vec![answer]);
            assert!(block(grant(&s.base, "start")).is_err());
        }
    }
}
