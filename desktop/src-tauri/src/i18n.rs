//! Тексты программы на английском. В коде сообщения написаны по-русски; когда выбран английский, они
//! переводятся на выходе: в меню значка, в ответах интерфейсу и на стартовой странице. Журналы остаются на русском.
//!
//! «{}» в паре — любой текст (номер версии, адрес, причина ошибки); он переводится тем же словарём.

const EN: &[(&str, &str)] = &[
    ("AI-ассистент рекрутера", "AI Recruiting Assistant"),
    // Меню значка у часов
    ("Открыть HR Assistant", "Open HR Assistant"),
    ("Настройки…", "Settings…"),
    ("Проверить обновления", "Check for updates"),
    ("Нет готовых обновлений", "No updates ready"),
    ("Установить обновление {}", "Install update {}"),
    ("Открыть сервер в браузере", "Open the server in a browser"),
    ("Папка журналов", "Log folder"),
    ("Выход", "Exit"),
    ("Установить и перезапустить", "Install and restart"),
    (
        "Ключ провайдера ИИ — скопируйте его, и он появится в программе",
        "AI provider key — copy it and it will appear in the app",
    ),
    // Настройки
    (
        "Эту настройку задаёт администратор компании",
        "This setting is managed by your company administrator",
    ),
    ("Неверный адрес сервера", "Invalid server address"),
    (
        "Адрес сервера должен начинаться с https://",
        "The server address must start with https://",
    ),
    ("Неизвестный канал обновлений", "Unknown update channel"),
    (
        "Эту страницу программа не открывает",
        "The app does not open this page",
    ),
    ("Неизвестная команда программы", "Unknown app command"),
    ("Неверные настройки: {}", "Invalid settings: {}"),
    (
        "Не удалось сохранить настройки: {}",
        "Could not save settings: {}",
    ),
    ("прокси {}: {}", "proxy {}: {}"),
    // Запуск
    ("Не удалось открыть {}: {}", "Could not open {}: {}"),
    ("сервер ответил {}", "the server responded with {}"),
    (
        "Не удалось запустить программу: {}. Журнал: {}",
        "Could not start the app: {}. Log: {}",
    ),
    (
        "Не удалось запустить программу: {}",
        "Could not start the app: {}",
    ),
    ("неверный адрес движка", "invalid engine address"),
    (
        "нет источника случайных чисел: {}",
        "no source of random numbers: {}",
    ),
    (
        "не удалось сохранить ключ: {}",
        "could not save the key: {}",
    ),
    ("нет свободного порта: {}", "no free port: {}"),
    (
        "в установке нет локального движка ({})",
        "this installation has no local engine ({})",
    ),
    ("нет доступа к {}: {}", "no access to {}: {}"),
    ("журнал движка: {}", "engine log: {}"),
    (
        "не удалось запустить движок: {}",
        "could not start the engine: {}",
    ),
    (
        "движок завершился при запуске ({})",
        "the engine exited while starting ({})",
    ),
    (
        "движок не ответил за 90 секунд",
        "the engine did not respond within 90 seconds",
    ),
    // Windows Hello
    (
        "Подтвердите, что это ваш компьютер: программа покажет логин и даст задать новый пароль.",
        "Confirm that this is your computer: the app will show your login and let you set a new password.",
    ),
    (
        "Windows Hello помогает только при работе на этом компьютере",
        "Windows Hello only helps when you work on this computer",
    ),
    (
        "На этом компьютере не настроен Windows Hello. Откройте «Параметры → Учётные записи → Варианты входа», задайте ПИН-код и попробуйте ещё раз.",
        "Windows Hello is not set up on this computer. Open Settings → Accounts → Sign-in options, set a PIN and try again.",
    ),
    (
        "Windows Hello отключён администратором этого компьютера",
        "Windows Hello is turned off by this computer's administrator",
    ),
    (
        "Windows Hello сейчас занят. Попробуйте ещё раз.",
        "Windows Hello is busy. Try again.",
    ),
    (
        "Windows Hello не узнал вас. Подождите немного и попробуйте ещё раз.",
        "Windows Hello did not recognize you. Wait a little and try again.",
    ),
    (
        "Windows Hello есть только в Windows",
        "Windows Hello is only available on Windows",
    ),
    (
        "Программа не смогла начать смену пароля. Перезапустите её и попробуйте ещё раз.",
        "The app could not start the password change. Restart it and try again.",
    ),
    // Обновления
    (
        "Не удалось проверить обновления: {}",
        "Could not check for updates: {}",
    ),
    (
        "Обновление не скачано или не прошло проверку: {}",
        "The update was not downloaded or failed verification: {}",
    ),
    (
        "Манифест обновления отклонён: {}",
        "Update manifest rejected: {}",
    ),
    (
        "файл не из релизов GitHub этого репозитория",
        "the file is not from this repository's GitHub releases",
    ),
    ("неверный адрес файла", "invalid file address"),
    ("неверное имя файла", "invalid file name"),
    ("нет контрольной суммы SHA-256", "no SHA-256 checksum"),
    ("неверный размер файла", "invalid file size"),
    ("неверный номер версии", "invalid version number"),
    (
        "В версии {} нет файла для этой системы",
        "Version {} has no file for this system",
    ),
    ("слишком много переадресаций", "too many redirects"),
    (
        "переадресация не на HTTPS",
        "redirect to a non-HTTPS address",
    ),
    ("манифест слишком большой", "the manifest is too large"),
    ("неверный манифест: {}", "invalid manifest: {}"),
    (
        "размер файла не совпадает с манифестом",
        "the file size does not match the manifest",
    ),
    (
        "файл больше, чем указано в манифесте",
        "the file is larger than the manifest states",
    ),
    (
        "файл скачан не полностью",
        "the file was not fully downloaded",
    ),
    (
        "контрольная сумма SHA-256 не совпала",
        "the SHA-256 checksum does not match",
    ),
    (
        "Обновления этой программы устанавливает администратор компании",
        "Updates to this app are installed by your company administrator",
    ),
    ("Нет скачанного обновления", "No downloaded update"),
];

/// Перевести сообщение. Нет в словаре — остаётся как есть.
pub fn tr(en: bool, text: &str) -> String {
    if !en || text.is_empty() {
        return text.to_string();
    }
    EN.iter()
        .find_map(|(ru, out)| matched(ru, text).map(|args| fill(out, &args)))
        .unwrap_or_else(|| text.to_string())
}

/// Подходит ли текст под образец; возвращает то, что стоит на местах «{}».
fn matched<'a>(pattern: &str, text: &'a str) -> Option<Vec<&'a str>> {
    let mut parts = pattern.split("{}");
    let mut rest = text.strip_prefix(parts.next()?)?;
    let parts: Vec<&str> = parts.collect();
    let mut args = Vec::with_capacity(parts.len());
    for (i, part) in parts.iter().enumerate() {
        let last = i + 1 == parts.len();
        let at = if last {
            rest.len()
                .checked_sub(part.len())
                .filter(|_| rest.ends_with(part))?
        } else {
            rest.find(part)?
        };
        args.push(&rest[..at]);
        rest = &rest[at + part.len()..];
    }
    rest.is_empty().then_some(args)
}

fn fill(pattern: &str, args: &[&str]) -> String {
    let mut out = String::default();
    for (i, part) in pattern.split("{}").enumerate() {
        if i > 0 {
            out.push_str(&tr(true, args.get(i - 1).copied().unwrap_or("")));
        }
        out.push_str(part);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn russian_is_left_as_is() {
        assert_eq!(tr(false, "Выход"), "Выход");
    }

    #[test]
    fn translates_with_nested_reasons() {
        assert_eq!(tr(true, "Выход"), "Exit");
        assert_eq!(
            tr(true, "Установить обновление 1.2.3"),
            "Install update 1.2.3"
        );
        assert_eq!(
            tr(
                true,
                "Не удалось проверить обновления: манифест слишком большой"
            ),
            "Could not check for updates: the manifest is too large"
        );
        assert_eq!(
            tr(true, "Не удалось запустить программу: движок не ответил за 90 секунд. Журнал: C:\\log.txt\n\ntail"),
            "Could not start the app: the engine did not respond within 90 seconds. Log: C:\\log.txt\n\ntail"
        );
        assert_eq!(tr(true, "что-то новое"), "что-то новое");
    }

    #[test]
    fn placeholders_match_in_both_languages() {
        for (ru, en) in EN {
            assert_eq!(ru.matches("{}").count(), en.matches("{}").count(), "{ru}");
            assert!(!en.chars().any(|c| ('а'..='я').contains(&c)), "{en}");
        }
    }
}
