"""Английские тексты сервера: пара «русский текст → английский». «{}» — любой кусок текста (имя, число, причина);
он переводится этим же словарём. Полноту проверяет tests/test_i18n.py. Как это работает — см. i18n.py."""

EN: dict[str, str] = {
    "Сбер": "Sber",
    "Нейросеть Сбера. Данные остаются в России. Вход через Сбер ID.":
        "Sber’s AI. Data stays in Russia. Sign in with Sber ID.",
    "Ключ авторизации": "Authorization key",
    "Длинная строка из личного кабинета GigaChat. Остальное программа сделает сама.":
        "A long string from your GigaChat account. The app does the rest.",
    "Если программа не может соединиться со Сбером из-за сертификата, администратор сервера задаёт "
    "HRA_AI_CA_BUNDLE с сертификатами НУЦ Минцифры.":
        "If the app can’t connect to Sber because of a certificate, the server administrator sets "
        "HRA_AI_CA_BUNDLE with the certificates of the Russian Ministry of Digital Development.",
    "Яндекс": "Yandex",
    "Нейросеть Яндекса. Данные остаются в России. Нужен аккаунт Яндекс Облака с привязанной картой.":
        "Yandex’s AI. Data stays in Russia. You need a Yandex Cloud account with a linked card.",
    "Секретный ключ": "Secret key",
    "Строка, которая начинается с AQVN.": "A string that starts with AQVN.",
    "gpt://<каталог>/yandexgpt/latest": "gpt://<folder>/yandexgpt/latest",
    "Запись запросов на стороне Яндекса программа отключает сама.":
        "The app turns off request logging on Yandex’s side by itself.",
    "Открытые нейросети (Qwen, GLM и другие) в облаке Cloud.ru. Данные остаются в России.":
        "Open models (Qwen, GLM and others) in the Cloud.ru cloud. Data stays in Russia.",
    "API-ключ": "API key",
    "Ключ из личного кабинета Cloud.ru.": "The key from your Cloud.ru account.",
    "В сети компании": "Inside the company network",
    "В тексте есть недопустимые символы": "The text contains characters that are not allowed",
    "Нейросеть работает у вас, без интернета. Ollama должна быть уже установлена.":
        "AI runs on your side, without the internet. Ollama must already be installed.",
    "Ключ": "Key",
    "Обычно не нужен: оставьте пустым.": "Usually not needed: leave it empty.",
    "Адрес внутри сети компании работает, только если администратор сервера включил "
    "HRA_AI_ALLOW_PRIVATE_HOSTS.":
        "An address inside the company network works only if the server administrator has turned on "
        "HRA_AI_ALLOW_PRIVATE_HOSTS.",
    "Свой сервер vLLM": "Your own vLLM server",
    "Сервер компании": "Company server",
    "Нейросеть на сервере вашей компании. Адрес подскажет администратор.":
        "AI on your company’s server. Your administrator will tell you the address.",
    "Нужен, только если на сервере задан ключ (--api-key).": "Needed only if a key is set on the server (--api-key).",
    "Другой сервис": "Another service",
    "Любой сервис с API в формате OpenAI. Понадобятся адрес и ключ.":
        "Any service with an OpenAI-style API. You will need an address and a key.",
    "Войдите через Сбер ID": "Sign in with Sber ID",
    "Нажмите «Получить ключ» или «Сгенерировать ключ»":
        "Click “Получить ключ” (Get key) or “Сгенерировать ключ” (Generate key)",
    "Скопируйте ключ авторизации и вернитесь сюда": "Copy the authorization key and come back here",
    "Войдите в Яндекс AI Studio": "Sign in to Yandex AI Studio",
    "Нажмите «Создать API-ключ» справа вверху, затем «Создать»":
        "Click “Создать API-ключ” (Create API key) at the top right, then “Создать” (Create)",
    "Скопируйте секретный ключ (он показывается один раз) и вернитесь сюда":
        "Copy the secret key (it is shown only once) and come back here",
    "Войдите в личный кабинет Cloud.ru": "Sign in to your Cloud.ru account",
    "Откройте Foundation Models и создайте API-ключ": "Open Foundation Models and create an API key",
    "Скопируйте ключ и вернитесь сюда": "Copy the key and come back here",
    "Кто платит за GigaChat": "Who pays for GigaChat",
    "Код каталога": "Folder ID",
    "Начинается с b1g. Можно вставить и адрес страницы AI Studio: код найдём в нём сами.":
        "Starts with b1g. You can also paste the AI Studio page address: we will find the ID in it.",
    "На этом компьютере": "On this computer",
    "Я сам, как частное лицо": "Myself, as an individual",
    "Компания или ИП, купленный пакет": "A company or sole proprietor, prepaid package",
    "Компания или ИП, оплата по факту": "A company or sole proprietor, pay as you go",
    "{}: неизвестная область доступа {}": "{}: unknown access scope {}",
    "{}: не задан ключ авторизации": "{}: no authorization key set",
    "{}: OAuth не ответил": "{}: OAuth did not respond",
    "{}: OAuth вернул неожиданный ответ": "{}: OAuth returned an unexpected response",
    "{}: не задана переменная окружения {}": "{}: environment variable {} is not set",
    "{}: нет ответа за {} с": "{}: no response in {} s",
    "Модель ИИ не подключена, поэтому анализа нет. Добавьте учётную запись провайдера в «Настройки → ИИ →"
    " Провайдеры и модели» и назначьте модели.":
        "No AI model is connected, so there is no analysis. Add a provider account in “Settings → AI → "
        "Providers and models” and assign models.",
    "Неизвестный тип провайдера: {}": "Unknown provider type: {}",
    "В конфиге ИИ нужны роли fast и strong": "The AI config needs the fast and strong roles",
    "{}: невалидный ответ ({})": "{}: invalid response ({})",
    "Регистрация сотрудников появится после подключения к серверу":
        "Employee registration will be available after you connect to a server",
    "limit от 1 до 500": "limit must be 1 to 500",
    "Начало периода позже конца": "The start of the period is after its end",
    "Время (UTC)": "Time (UTC)",
    "Пользователь": "User",
    "Действие": "Action",
    "Объект": "Object",
    "ID объекта": "Object ID",
    "Подробности": "Details",
    "signup_mode: off, approval или open": "signup_mode: off, approval or open",
    "Не больше {} доменов": "No more than {} domains",
    "система": "system",
    "Больше {} записей: выберите период короче": "More than {} entries: choose a shorter period",
    "Неверный домен: {}": "Invalid domain: {}",
    "{}: от {} до {}": "{}: from {} to {}",
    "Этот адрес не подходит. Нужен адрес вида https://…/v1. Адрес внутри сети компании или на http "
    "работает, только если администратор сервера включил HRA_AI_ALLOW_PRIVATE_HOSTS.":
        "This address doesn’t fit. It should look like https://…/v1. An address inside the company network or"
        " on http works only if the server administrator has turned on HRA_AI_ALLOW_PRIVATE_HOSTS.",
    "Модель ответила, токенов: {}": "The model responded, tokens: {}",
    "Провайдер не найден": "Provider not found",
    "Провайдер назначен на роль, а политика организации — «только РФ»: сначала смените политику или "
    "назначьте роль другому провайдеру":
        "The provider is assigned to a role, and the organization’s policy is “only within Russia”: change "
        "the policy first or assign the role to another provider",
    "Провайдер назначен на роль: сначала выберите для неё другой":
        "The provider is assigned to a role: choose another one for it first",
    "Провайдер не отдаёт список моделей: введите название вручную":
        "The provider doesn’t share its list of models: enter the name manually",
    "Неизвестный провайдер": "Unknown provider",
    "Вставьте ключ: без него провайдер не ответит.": "Paste the key: the provider won’t respond without it.",
    "Ключ негде хранить: на сервере не задан HRA_SECRET_KEY. Его задаёт тот, кто устанавливал сервер.":
        "There is nowhere to store the key: HRA_SECRET_KEY is not set on the server. It is set by whoever "
        "installed the server.",
    "Укажите адрес сервиса: его даёт сам сервис или администратор.":
        "Enter the service address: the service itself or your administrator can give it to you.",
    "Провайдер не сообщил, какие у него есть модели. Откройте «Для опытных» и впишите название модели "
    "вручную.":
        "The provider did not say which models it has. Open “Advanced” and type the model name manually.",
    "Провайдер добавлен, но резюме ему не отправляются: сейчас разрешены только провайдеры в России. Это "
    "меняется в разделе «Куда можно отправлять резюме».":
        "The provider is added, but resumes are not sent to it: only providers in Russia are allowed now. You"
        " can change this in “Where resumes can be sent”.",
    "Неизвестный тип доступа GigaChat": "Unknown GigaChat access type",
    "Идентификатор каталога: строчные латинские буквы и цифры": "Folder ID: lowercase Latin letters and numbers",
    "Регион: ru или foreign": "Region: ru or foreign",
    "Тип подключения: openai_compatible или gigachat": "Connection type: openai_compatible or gigachat",
    "Неизвестный шаблон провайдера": "Unknown provider template",
    "Политика: ru_only или any": "Policy: ru_only or any",
    "Неизвестный пресет": "Unknown preset",
    "Роли: fast, strong, fallback": "Roles: fast, strong, fallback",
    "Провайдер для роли не найден": "The provider for the role was not found",
    "«{}» — зарубежный провайдер. При политике «только РФ» резюме туда не отправляются: выберите "
    "российского провайдера или смените политику":
        "“{}” is a provider outside Russia. With the “only within Russia” policy, resumes are not sent there:"
        " choose a Russian provider or change the policy",
    "Выберите, кто платит за GigaChat.": "Choose who pays for GigaChat.",
    "Укажите код каталога: он начинается с b1g.": "Enter the folder ID: it starts with b1g.",
    "Готово: провайдер подключён и уже анализирует резюме.":
        "Done: the provider is connected and is already analyzing resumes.",
    "Готово: провайдер подключён.": "Done: the provider is connected.",
    "{} не принял ключ. Проверьте, что скопировали его целиком.":
        "{} did not accept the key. Check that you copied all of it.",
    "Не удалось связаться с {}. Проверьте интернет и попробуйте ещё раз.":
        "Could not reach {}. Check your internet connection and try again.",
    "ключ": "key",
    "Месяц в формате ГГГГ-ММ": "Month in the YYYY-MM format",
    "фоновые задачи": "background tasks",
    "Период: 7, 30, 90, 365 дней или 0 — за всё время": "Period: 7, 30, 90, 365 days or 0 for all time",
    "Вакансия не найдена": "Job not found",
    "удалённый пользователь": "deleted user",
    "Логин: от 3 до 64 символов — буквы, цифры, точка, дефис, подчёркивание или @":
        "Login: 3 to 64 characters: letters, numbers, dot, hyphen, underscore or @",
    "Для этого адреса самостоятельная регистрация не включена. Попросите администратора прислать "
    "приглашение или проверьте адрес рабочей почты.":
        "Self-registration is not turned on for this address. Ask the administrator to send an invitation or "
        "check your work email address.",
    "Текущий пароль указан неверно": "The current password is wrong",
    "Мой компьютер": "My computer",
    "Владелец": "Owner",
    "На этом компьютере регистрация и сотрудники не нужны":
        "Registration and employees are not needed on this computer",
    "Такой логин уже занят": "This login is already taken",
    "Слишком много неверных попыток. Подождите 15 минут.": "Too many failed attempts. Wait 15 minutes.",
    "Слишком много заявок с этого адреса. Подождите 15 минут.":
        "Too many requests from this address. Wait 15 minutes.",
    "Пользователь с таким email уже есть. Войдите или восстановите доступ у администратора.":
        "There is already a user with this email. Sign in or ask the administrator to restore your access.",
    "Регистрация закрыта. Попросите администратора добавить вас.":
        "Registration is closed. Ask the administrator to add you.",
    "Пользователь с таким email уже есть": "There is already a user with this email",
    "Слишком много попыток входа. Подождите 15 минут.": "Too many sign-in attempts. Wait 15 minutes.",
    "Заявка на доступ ждёт одобрения администратора вашей компании":
        "Your access request is waiting for approval by your company administrator",
    "Учётная запись уже настроена. Изменить её можно в «Настройки → Учётная запись».":
        "The account is already set up. You can change it in “Settings → Account”.",
    "Слишком много попыток. Подождите 15 минут.": "Too many attempts. Wait 15 minutes.",
    "Неверный логин или код восстановления": "Wrong login or recovery code",
    "Новый пароль должен отличаться от текущего": "The new password must differ from the current one",
    "Сотрудники появятся после подключения к серверу": "Employees will be available after you connect to a server",
    "Пользователь не найден": "User not found",
    "Нельзя снять права администратора или отключить самого себя":
        "You can’t remove your own administrator rights or disable yourself",
    "Свои сеансы завершите кнопкой «Выйти на всех устройствах»":
        "End your own sessions with the “Sign out on all devices” button",
    "Заявка не найдена": "Request not found",
    "Приглашение не найдено, уже использовано или истекло. Попросите владельца прислать новое.":
        "The invitation was not found, has already been used or has expired. Ask the owner to send a new one.",
    "Приглашение не найдено": "Invitation not found",
    "Приглашение выписано на другой email": "The invitation was issued for a different email",
    "Пользователь с таким email уже есть: войдите под ним":
        "There is already a user with this email: sign in as that user",
    "Неверный код первого запуска. Его задаёт администратор сервера (HRA_SETUP_TOKEN).":
        "Wrong first-start code. It is set by the server administrator (HRA_SETUP_TOKEN).",
    "Неверный логин или пароль": "Wrong login or password",
    "Неверный email или пароль": "Wrong email or password",
    "Email учётной записи меняет администратор организации":
        "The organization administrator changes the account email",
    "Чтобы сменить логин, введите текущий пароль": "To change the login, enter your current password",
    "Требуется вход": "Sign-in required",
    "Сессия истекла, войдите снова": "Your session has expired, sign in again",
    "Сессия завершена из-за бездействия, войдите снова": "Your session ended due to inactivity, sign in again",
    "Смените временный пароль": "Change the temporary password",
    "Нужны права администратора": "Administrator rights required",
    "Запрос отклонён (нет заголовка X-Requested-With)": "Request rejected (no X-Requested-With header)",
    "Анализ не удался.": "The analysis failed.",
    "Повторная попытка {} из {}: модель была недоступна.": "Attempt {} of {}: the model was unavailable.",
    "ИИ": "AI",
    "Модель разбирает резюме.": "The model is analyzing the resume.",
    "Ждёт свободного обработчика.": "Waiting for a free worker.",
    "Сначала загрузите картинку": "Upload an image first",
    "Картинка больше 15 МБ": "The image is larger than 15 MB",
    "Картинка не загружена": "No image uploaded",
    "Фото не загружено": "No photo uploaded",
    "Неизвестный фон": "Unknown background",
    "Цвета градиента в формате #RRGGBB": "Gradient colors in the #RRGGBB format",
    "Подойдёт картинка JPG, PNG или WebP": "Use a JPG, PNG or WebP image",
    "Не удалось прочитать картинку": "Could not read the image",
    "Картинка не найдена": "Image not found",
    "Фото не найдено": "Photo not found",
    "удалено пользователем": "deleted by the user",
    "Кандидат не найден": "Candidate not found",
    "Сначала добавьте требования к вакансии": "Add job requirements first",
    "Напишите вопрос": "Write a question",
    "кандидат отозвал согласие": "the candidate withdrew consent",
    "Модель недоступна, попробуйте позже или добавьте требования вручную":
        "The model is unavailable, try later or add requirements manually",
    "Вторая модель недоступна или ответила некорректно, попробуйте позже":
        "The second model is unavailable or gave an invalid answer, try later",
    "Модель недоступна или ответила некорректно, попробуйте позже":
        "The model is unavailable or gave an invalid answer, try later",
    "(копия)": "(copy)",
    "За раз можно загрузить не больше {} резюме": "You can upload no more than {} resumes at a time",
    "Файл больше {} МБ": "The file is larger than {} MB",
    "Это резюме уже загружено ({})": "This resume is already uploaded ({})",
    "Почта для связи: hh.ru требует её в каждом запросе приложения":
        "Contact email: hh.ru requires it in every application request",
    "Учётная запись площадки не найдена": "Job board account not found",
    "На сервере не задан HRA_SECRET_KEY: ключи площадок сохранить нельзя":
        "HRA_SECRET_KEY is not set on the server: job board keys can’t be saved",
    "Площадку у учётной записи сменить нельзя: добавьте новую":
        "You can’t change the job board of an account: add a new one",
    "Нет кода входа: вставьте адрес целиком, вместе с ?code=…&state=…":
        "No sign-in code: paste the whole address, including ?code=…&state=…",
    "Учётная запись не подключена: сначала войдите на площадке":
        "The account is not connected: sign in to the job board first",
    "Кандидат загружен файлом: контакты смотрите в самом резюме":
        "The candidate was uploaded as a file: see the contacts in the resume itself",
    "Учётная запись площадки, через которую импортировали резюме, удалена":
        "The job board account used to import this resume has been deleted",
    "Открывать контакты с этой площадки запрещено настройками организации":
        "Your organization’s settings don’t allow opening contacts from this job board",
    "Подтвердите открытие контактов: оно может расходовать лимит компании на площадке":
        "Confirm opening the contacts: it may use up the company’s limit on the job board",
    "Неверный адрес почты": "Invalid email address",
    "Открытие контактов: all, admin или off": "Opening contacts: all, admin or off",
    "Площадка: hh или superjob": "Job board: hh or superjob",
    "Адрес возврата должен начинаться с https:// (http — только для localhost)":
        "The return address must start with https:// (http only for localhost)",
    "Адрес возврата не может содержать #": "The return address can’t contain #",
    "Площадка не дала доступ: вход отменён или запрещён":
        "The job board did not grant access: sign-in was canceled or denied",
    "Это резюме {}": "This resume is {}",
    "Перенос запускается из программы, работающей на компьютере":
        "The transfer is started from the app running on a computer",
    "Принимать данные может только сервер": "Only a server can receive data",
    "Неверный формат данных": "Invalid data format",
    "отчёт о сбое не сохранён": "crash report not saved",
    "неизвестный тип задачи {}": "unknown task type {}",
    "На сервере не задан HRA_SECRET_KEY: ключи API сохранить нельзя":
        "HRA_SECRET_KEY is not set on the server: API keys can’t be saved",
    "Ключ API не расшифровывается: возможно, сменился HRA_SECRET_KEY":
        "The API key can’t be decrypted: HRA_SECRET_KEY may have changed",
    "Внутренняя ошибка программы": "Internal app error",
    "В адресе нет имени сервера": "The address has no server name",
    "Внутренние адреса запрещены настройками сервера": "Internal addresses are not allowed by the server settings",
    "Укажите адрес по имени сервера или полный IP-адрес": "Enter the server name or a full IP address",
    "Адрес ведёт во внутреннюю сеть сервера: это запрещено настройками сервера":
        "The address leads into the server’s internal network: the server settings don’t allow this",
    "не короче {} символов, буквы и цифры или символы": "at least {} characters, letters and numbers or symbols",
    "Пароль должен быть не короче {} символов": "The password must be at least {} characters long",
    "Пароль должен содержать и буквы, и цифры или символы":
        "The password must contain letters as well as numbers or symbols",
    "В пароле нужны символы минимум из {} групп: строчные буквы, прописные буквы, цифры, прочие символы":
        "The password needs characters from at least {} groups: lowercase letters, uppercase letters, "
        "numbers, other symbols",
    "Дневной лимит анализов исчерпан: не больше {} за 24 часа на пользователя.":
        "The daily analysis limit is used up: no more than {} in 24 hours per user.",
    "Провайдер отклонил ключ (401/403). Проверьте ключ и права сервисного аккаунта.":
        "The provider rejected the key (401/403). Check the key and the service account’s rights.",
    "Адрес API или модель не найдены (404). Проверьте адрес и название модели.":
        "The API address or model was not found (404). Check the address and the model name.",
    "Провайдер ограничил частоту запросов (429). Попробуйте позже.":
        "The provider limited the request rate (429). Try later.",
    "У провайдера сбой (5xx). Обычно это проходит само; если нет — назначьте резервную модель.":
        "The provider has a failure (5xx). It usually goes away by itself; if not, assign a backup model.",
    "Провайдер не ответил вовремя. Проверьте сеть или попробуйте позже.":
        "The provider did not respond in time. Check the network or try later.",
    "Не удалось соединиться с провайдером. Проверьте адрес API и доступ сервера в интернет.":
        "Could not connect to the provider. Check the API address and the server’s internet access.",
    "Сохранённый ключ не расшифровывается: возможно, на сервере сменился HRA_SECRET_KEY. Введите ключ "
    "заново.":
        "The saved key can’t be decrypted: HRA_SECRET_KEY may have changed on the server. Enter the key "
        "again.",
    "Провайдер зарубежный, а политика организации — «только РФ».":
        "The provider is outside Russia, and the organization’s policy is “only within Russia”.",
    "Адрес провайдера ведёт во внутреннюю сеть сервера: это запрещено настройками сервера "
    "(HRA_AI_ALLOW_PRIVATE_HOSTS).":
        "The provider’s address leads into the server’s internal network: the server settings don’t allow "
        "this (HRA_AI_ALLOW_PRIVATE_HOSTS).",
    "Провайдер недоступен или ответил ошибкой. Проверьте адрес API и сеть сервера.":
        "The provider is unavailable or returned an error. Check the API address and the server’s network.",
    "Адрес содержит недопустимые символы": "The address contains invalid characters",
    "Адрес должен начинаться с https://": "The address must start with https://",
    "Ключ указывается в отдельном поле, а не в адресе": "The key goes in a separate field, not in the address",
    "Нужен адрес https://. Для своего сервера по http администратор сервера включает "
    "HRA_AI_ALLOW_PRIVATE_HOSTS":
        "An https:// address is required. For your own server on http, the server administrator turns on "
        "HRA_AI_ALLOW_PRIVATE_HOSTS",
    "Месячный бюджет на ИИ исчерпан ({} из {} ₽). Владелец может увеличить его в настройках ИИ.":
        "The monthly AI budget is used up ({} of {} ₽). The owner can increase it in AI settings.",
    "Назначенные модели работают у зарубежных провайдеров, а политика организации — «только РФ». "
    "Назначьте российского провайдера в настройках ИИ":
        "The assigned models run at providers outside Russia, and the organization’s policy is “only within "
        "Russia”. Assign a Russian provider in AI settings",
    "Для сводки нужно хотя бы два проанализированных кандидата по текущим требованиям":
        "A summary needs at least two candidates analyzed against the current requirements",
    "Текст резюме ещё не извлечён: спросить модель пока не о чем":
        "The resume text has not been extracted yet: there is nothing to ask the model about",
    "Сначала нужен основной анализ": "The main analysis is needed first",
    "Для второго мнения нужна другая модель: назначьте резервную модель в настройках ИИ":
        "A second opinion needs another model: assign a backup model in AI settings",
    "Не удалось проанализировать резюме: модель недоступна или вернула некорректный ответ.":
        "Could not analyze the resume: the model is unavailable or returned an invalid answer.",
    "Модель не дала оценку.": "The model gave no assessment.",
    "Файл не похож на RTF": "The file doesn’t look like RTF",
    "Документ слишком большой": "The document is too large",
    "Формат DOC (Word 97–2003) читается через LibreOffice, а он не установлен. Сохраните файл как DOCX "
    "или PDF.":
        "The DOC format (Word 97–2003) is read with LibreOffice, which is not installed. Save the file as "
        "DOCX or PDF.",
    "DTD и объявления сущностей в документе запрещены": "DTD and entity declarations are not allowed in the document",
    "Файл не похож на ODT": "The file doesn’t look like ODT",
    "Не удалось прочитать ODT: {}": "Could not read the ODT: {}",
    "Не удалось прочитать ODT: слишком большая вложенность": "Could not read the ODT: nested too deeply",
    "LibreOffice не смог прочитать DOC": "LibreOffice could not read the DOC",
    "рекомендован": "recommended",
    "под вопросом": "uncertain",
    "не рекомендован": "not recommended",
    "интервью": "interview",
    "резерв": "on hold",
    "отказ": "reject",
    "Сравнение": "Comparison",
    "Да": "Yes",
    "Заявлено": "Stated",
    "Нет": "No",
    "Нет данных": "No data",
    "Решение принимает рекрутер; оценка ИИ носит рекомендательный характер.":
        "The recruiter makes the decision; the AI score is only a recommendation.",
    "Кандидат": "Candidate",
    "Балл": "Score",
    "Рекомендация ИИ": "AI recommendation",
    "Решение": "Decision",
    "Не удалось прочитать PDF: {}": "Could not read the PDF: {}",
    "Не удалось прочитать DOCX: {}": "Could not read the DOCX: {}",
    "В файле не найден текст.": "No text was found in the file.",
    "Формат {} не поддерживается. Нужен PDF, DOCX, DOC, RTF, ODT или TXT.":
        "The {} format is not supported. Use PDF, DOCX, DOC, RTF, ODT or TXT.",
    "Кандидат {} {}": "Candidate {} {}",
    "Сначала укажите Client ID и Client Secret приложения площадки":
        "First enter the Client ID and Client Secret of the job board application",
    "Укажите адрес возврата: тот же, что в настройках приложения площадки":
        "Enter the return address: the same as in the job board application settings",
    "Ссылка входа не от этой программы: начните подключение заново":
        "This sign-in link is not from this app: start connecting again",
    "Подключение начал другой пользователь: начните его заново под своей учётной записью":
        "Another user started the connection: start it again under your own account",
    "Ссылка входа устарела: начните подключение заново": "The sign-in link has expired: start connecting again",
    "Учётная запись «{}» выключена в настройках": "The account “{}” is turned off in settings",
    "Учётная запись «{}» не подключена: войдите на площадке в настройках":
        "The account “{}” is not connected: sign in to the job board in settings",
    "Вход в «{}» истёк: подключите учётную запись заново":
        "The sign-in to “{}” has expired: connect the account again",
    "уже в вакансии ({})": "already in the job ({})",
    "Ссылка входа повреждена: начните подключение заново": "The sign-in link is damaged: start connecting again",
    "Адрес сервера должен начинаться с https://": "The server address must start with https://",
    "Сервер не принял email или пароль": "The server did not accept the email or password",
    "Сервер ответил ошибкой при входе ({})": "The server returned an error at sign-in ({})",
    "Нужна учётная запись владельца организации на сервере":
        "You need the organization owner’s account on the server",
    "Неверное решение по кандидату": "Invalid candidate decision",
    "Неверный формат анализа": "Invalid analysis format",
    "Неверная рекомендация анализа": "Invalid analysis recommendation",
    "Нет идентификатора вакансии": "No job ID",
    "Эта вакансия уже перенесена в другую организацию": "This job has already been moved to another organization",
    "Пароль нельзя отправлять по http: нужен адрес https://":
        "A password can’t be sent over http: an https:// address is required",
    "Сервер не отвечает: {}": "The server is not responding: {}",
    "Перенос уже идёт": "The transfer is already running",
    "Неверный балл анализа": "Invalid analysis score",
    "Неверный идентификатор кандидата": "Invalid candidate ID",
    "Сервер не принял данные ({}){}": "The server did not accept the data ({}){}",
    "Без названия": "Untitled",
    "Этот кандидат уже перенесён в другую организацию":
        "This candidate has already been moved to another organization",
    "Связь с сервером прервалась: {}. Запустите перенос ещё раз — он продолжит с того же места":
        "The connection to the server was lost: {}. Start the transfer again: it will continue from the same "
        "place",
    "Сбой переноса: {}": "Transfer failure: {}",
    "Архив больше 100 МБ": "The archive is larger than 100 MB",
    "В архиве нет резюме в PDF, DOCX, DOC, RTF, ODT или TXT":
        "The archive has no resumes in PDF, DOCX, DOC, RTF, ODT or TXT",
    "Файл не похож на ZIP-архив": "The file doesn’t look like a ZIP archive",
    "В архиве слишком много данных: не больше {} резюме и 200 МБ":
        "There is too much data in the archive: no more than {} resumes and 200 MB",
    "Учётная запись работодателя с платным доступом к базе резюме и приложение, зарегистрированное на "
    "dev.hh.ru (выдаётся после модерации).":
        "An employer account with paid access to the resume database and an application registered at "
        "dev.hh.ru (issued after a review).",
    "Учётная запись работодателя с платным доступом к API и приложение, зарегистрированное на "
    "api.superjob.ru.":
        "An employer account with paid API access and an application registered at api.superjob.ru.",
    "Авито Работа": "Avito Работа",
    "API резюме выдаётся только партнёрам Авито по отдельному договору":
        "the resume API is given only to Avito partners under a separate contract",
    "Работа.ру": "Rabota.ru",
    "нет открытого API для работодателей": "no open API for employers",
    "Работа России": "Работа России (Work in Russia)",
    "резюме доступны только на сайте после входа через Госуслуги":
        "resumes are available only on the website after signing in through Gosuslugi",
    "Неизвестная площадка": "Unknown job board",
    "Не удалось связаться с {}: проверьте доступ сервера в интернет или прокси":
        "Could not reach {}: check the server’s internet access or proxy",
    "{} не ответил вовремя, попробуйте ещё раз": "{} did not respond in time, try again",
    "hh.ru временно недоступен (код {})": "hh.ru is temporarily unavailable (code {})",
    "Укажите контактную почту приложения: hh.ru требует её в заголовке запросов":
        "Enter the application’s contact email: hh.ru requires it in the request header",
    "hh.ru отказал в доступе: у учётной записи нет нужного доступа (обычно платного доступа к базе "
    "резюме)":
        "hh.ru denied access: the account lacks the required access (usually paid access to the resume "
        "database)",
    "Резюме не найдено: его удалили или скрыли от работодателей":
        "Resume not found: it was deleted or hidden from employers",
    "hh.ru просит делать запросы реже: попробуйте через минуту":
        "hh.ru asks to send requests less often: try again in a minute",
    "hh.ru не выдал доступ: в ответе нет токена": "hh.ru did not grant access: there is no token in the response",
    "Это учётная запись соискателя. Войдите на hh.ru как работодатель":
        "This is a job seeker’s account. Sign in to hh.ru as an employer",
    "Неверный идентификатор резюме": "Invalid resume ID",
    "Соискатель скрыл контакты в этом резюме": "The job seeker has hidden the contacts in this resume",
    "Срок действия входа на hh.ru истёк": "The sign-in to hh.ru has expired",
    "Вход на hh.ru больше не действует: подключите учётную запись заново":
        "The sign-in to hh.ru is no longer valid: connect the account again",
    "Исчерпан дневной лимит просмотра резюме на hh.ru": "The daily limit for viewing resumes on hh.ru is used up",
    "hh.ru не принял запрос: {}": "hh.ru did not accept the request: {}",
    "hh.ru не принял адрес возврата: он должен совпадать с указанным в настройках приложения на dev.hh.ru":
        "hh.ru did not accept the return address: it must match the one in the application settings at "
        "dev.hh.ru",
    "hh.ru не принял Client ID или Client Secret": "hh.ru did not accept the Client ID or Client Secret",
    "hh.ru не выдал доступ: войдите заново": "hh.ru did not grant access: sign in again",
    "осталось просмотров резюме сегодня: {}": "resume views left today: {}",
    "Контакты этого резюме недоступны вашей учётной записи hh.ru":
        "The contacts of this resume are not available to your hh.ru account",
    "проверьте параметры": "check the parameters",
    "hh.ru вернул неожиданную ссылку на контакты": "hh.ru returned an unexpected link to the contacts",
    "SuperJob временно недоступен (код {})": "SuperJob is temporarily unavailable (code {})",
    "Срок действия входа на SuperJob истёк": "The sign-in to SuperJob has expired",
    "Вход на SuperJob больше не действует: подключите учётную запись заново":
        "The sign-in to SuperJob is no longer valid: connect the account again",
    "SuperJob просит делать запросы реже: попробуйте через минуту":
        "SuperJob asks to send requests less often: try again in a minute",
    "SuperJob не выдал доступ: в ответе нет токена":
        "SuperJob did not grant access: there is no token in the response",
    "Это учётная запись соискателя. Войдите на SuperJob как работодатель":
        "This is a job seeker’s account. Sign in to SuperJob as an employer",
    "осталось открытий резюме по тарифу: {}": "resume openings left on your plan: {}",
    "Телефон": "Phone",
    "Эл. почта": "Email",
    "Контакты этого резюме недоступны: проверьте тариф SuperJob":
        "The contacts of this resume are not available: check your SuperJob plan",
    "SuperJob отказал в доступе: у учётной записи нет нужного тарифа или прав":
        "SuperJob denied access: the account lacks the required plan or rights",
    "SuperJob не принял запрос": "SuperJob did not accept the request",
    "SuperJob не принял адрес возврата: он должен совпадать с указанным в настройках приложения на "
    "api.superjob.ru":
        "SuperJob did not accept the return address: it must match the one in the application settings at "
        "api.superjob.ru",
    "SuperJob не выдал доступ: войдите заново": "SuperJob did not grant access: sign in again",
    "SuperJob не открыл контакты: {}": "SuperJob did not open the contacts: {}",
    "обяз.": "required",
    "жел.": "preferred",
    # Записано миграцией 0015
    "Прежняя оценка была сделана демонстрационной моделью без нейросети и удалена. "
    "Подключите модель ИИ в «Настройки → ИИ» и нажмите «Повторить анализ».":
        "The previous score was produced by the demo model without real AI and has been deleted. "
        "Connect an AI model in “Settings → AI” and click “Run the analysis again”.",
    # Сообщения, которые в коде собираются из частей
    "{}: от {} до {} или 0": "{}: from {} to {} or 0",
    "осталось просмотров резюме сегодня: {} из {}": "resume views left today: {} of {}",
    "В файле не найден текст. Возможно, это скан, а распознавание (OCR) на сервере не настроено.":
        "No text was found in the file. This may be a scan, and text recognition (OCR) is not set up on the server.",
    "не короче {} символов, буквы и цифры или символы; минимум {} группы из четырёх: "
    "строчные, прописные буквы, цифры, прочие символы":
        "at least {} characters, letters and numbers or symbols; at least {} groups out of four: "
        "lowercase letters, uppercase letters, numbers, other symbols",
    # ---------- Двухфакторный вход ----------
    "Введите код из приложения-аутентификатора": "Enter the code from your authenticator app",
    "Код не подошёл. Дождитесь в приложении следующего кода и проверьте, что время на телефоне и компьютере точное.":
        "That code didn’t work. Wait for the next code in the app and check that the time on your phone "
        "and computer is correct.",
    "Слишком много неверных кодов. Подождите 15 минут.": "Too many wrong codes. Wait 15 minutes.",
    "Слишком много неверных кодов за сутки. Попробуйте завтра.": "Too many wrong codes today. Try again tomorrow.",
    "Код из приложения проверить нельзя: сменился ключ шифрования программы. Введите резервный код.":
        "The app code can’t be checked: the encryption key has changed. Enter a backup code.",
    "Двухфакторный вход не включить: на сервере не задан HRA_SECRET_KEY. Его задаёт тот, кто устанавливал сервер.":
        "Two-factor sign-in can’t be turned on: HRA_SECRET_KEY is not set on the server. It is set by whoever "
        "installed the server.",
    "Сначала получите QR-код": "Get the QR code first",
    "QR-код устарел. Начните настройку заново.": "The QR code is out of date. Start the setup again.",
    "Двухфакторный вход не включён": "Two-factor sign-in is not turned on",
    "Свой двухфакторный вход выключают в «Настройки → Учётная запись»":
        "Turn off your own two-factor sign-in in Settings → Account",
    "У этого пользователя двухфакторный вход не включён": "This user doesn’t have two-factor sign-in turned on",
    "На сервере включён двухфакторный вход: впишите код из приложения-аутентификатора":
        "Two-factor sign-in is on for this account: enter the code from your authenticator app",
    "Сервер не принял код из приложения: впишите свежий": "The server didn’t accept the app code: enter a fresh one",
    # ---------- Восстановление доступа ----------
    "Почта на сервере не настроена. Отправьте заявку владельцу.": "Email is not set up on the server. Send a request to the owner.",
    "Слишком много запросов с этого адреса. Подождите 15 минут.": "Too many requests from this address. Wait 15 minutes.",
    "Время на смену пароля вышло. Подтвердите себя в Windows Hello ещё раз.":
        "The time to change the password has run out. Confirm with Windows Hello again.",
    "Учётная запись ещё не настроена": "The account is not set up yet",
    "Ссылка не найдена, уже использована или истекла. Запросите новую.":
        "This link wasn’t found, has been used or has expired. Request a new one.",
    "Свой пароль меняют в «Настройки → Учётная запись»": "Change your own password in Settings → Account",
    "Сначала включите этого пользователя": "Enable this user first",
    "Новый пароль для HR Assistant": "New password for HR Assistant",
    "Чтобы задать новый пароль, откройте ссылку. Она действует 30 минут и срабатывает один раз.":
        "Open the link to set a new password. It is valid for 30 minutes and works once.",
    "Если вы этого не просили, ничего не делайте: пароль останется прежним.":
        "If you didn’t ask for this, do nothing: your password stays the same.",
    "Сотрудник не может войти в HR Assistant": "An employee can’t sign in to HR Assistant",
    "{} просит вернуть доступ. Убедитесь, что это действительно он, и выдайте ссылку в разделе «Пользователи».":
        "{} is asking for access. Make sure it is really them, then issue a link in the Users section.",
    "Пароль в HR Assistant изменён": "Your HR Assistant password was changed",
    "Пароль вашей учётной записи сменили по ссылке для восстановления. Если это были не вы, сразу "
    "сообщите владельцу организации.":
        "Your account password was changed using a recovery link. If it wasn’t you, tell your organization’s "
        "owner right away.",
    "Проверка почты HR Assistant": "HR Assistant email check",
    "Почта сервера HR Assistant работает.": "HR Assistant server email works.",
}
