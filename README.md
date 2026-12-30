# HR-Assistant

**ИИ-ассистент рекрутера: сопоставляет резюме с требованиями вакансии и готовит отчёт.**
ИИ только рекомендует, решение принимает человек.

[![CI](https://github.com/xop1tt/HR-Assistant/actions/workflows/ci.yml/badge.svg?branch=beta)](https://github.com/xop1tt/HR-Assistant/actions/workflows/ci.yml)
[![Проверки безопасности](https://github.com/xop1tt/HR-Assistant/actions/workflows/security.yml/badge.svg?branch=beta)](https://github.com/xop1tt/HR-Assistant/actions/workflows/security.yml)
[![Релиз](https://img.shields.io/github/v/release/xop1tt/HR-Assistant?include_prereleases&label=%D1%80%D0%B5%D0%BB%D0%B8%D0%B7)](https://github.com/xop1tt/HR-Assistant/releases)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/xop1tt/HR-Assistant/badge)](https://securityscorecards.dev/viewer/?uri=github.com/xop1tt/HR-Assistant)
[![OpenSSF Baseline](https://www.bestpractices.dev/projects/19035/baseline)](https://www.bestpractices.dev/projects/19035/baseline-2)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/19035/badge)](https://www.bestpractices.dev/projects/19035)
[![SonarQube Cloud](https://sonarcloud.io/api/project_badges/measure?project=xop1tt_HR-Assistant&metric=alert_status)](https://sonarcloud.io/project/overview?id=xop1tt_HR-Assistant)
[![Codacy](https://app.codacy.com/project/badge/Grade/1e5ed47c85f54ed3bf9a74c0c7096a28)](https://app.codacy.com/gh/xop1tt/HR-Assistant/dashboard)
[![CodeFactor](https://www.codefactor.io/repository/github/xop1tt/hr-assistant/badge/beta)](https://www.codefactor.io/repository/github/xop1tt/hr-assistant)
[![Лицензия: AGPL-3.0](https://img.shields.io/badge/%D0%BB%D0%B8%D1%86%D0%B5%D0%BD%D0%B7%D0%B8%D1%8F-AGPL--3.0-blue)](LICENSE)

![Список кандидатов с баллами и выводом ИИ](.github/screenshot.png)

- Выделяет требования из текста вакансии и проверяет по ним каждое резюме, с цитатами.
- Сравнивает кандидатов, готовит вопросы для интервью, ищет резюме на hh.ru и SuperJob.
- Работает с GigaChat, YandexGPT, Cloud.ru или своей моделью. В модель уходит обезличенный текст.
- Работает на одном компьютере или на сервере компании для нескольких рекрутеров.
- Русский и английский язык, тёмная и светлая тема.

## Установка

**Windows 10 и 11.** Скачайте установщик со страницы [релизов](https://github.com/xop1tt/HR-Assistant/releases).
Сервер не нужен, при первом запуске программа поможет подключить модель ИИ.

**Попробовать в Docker.** Интерфейс откроется на http://localhost:5173:

```bash
python3 scripts/dev_env.py    # один раз: случайные пароли стенда в .env
docker compose up --build
```

**Сервер компании.** Пошагово: [Установка на сервер](https://github.com/xop1tt/HR-Assistant/wiki/Установка-на-сервер).

## Документация

Вся документация в [wiki](https://github.com/xop1tt/HR-Assistant/wiki):

- [Возможности](https://github.com/xop1tt/HR-Assistant/wiki/Возможности) и [подключение моделей ИИ](https://github.com/xop1tt/HR-Assistant/wiki/Модели-ИИ)
- [Установка в компании](https://github.com/xop1tt/HR-Assistant/wiki/Установка-в-компании): MSI, групповая политика, прокси
- [Защита персональных данных](https://github.com/xop1tt/HR-Assistant/wiki/Защита-персональных-данных)
- [Запуск для разработки](https://github.com/xop1tt/HR-Assistant/wiki/Запуск-для-разработки) и [устройство проекта](https://github.com/xop1tt/HR-Assistant/wiki/Как-устроен-проект)

## Участие и лицензия

Об ошибках и идеях пишите в [Issues](https://github.com/xop1tt/HR-Assistant/issues/new/choose).
Изменения принимаются в ветку `beta`, правила в [CONTRIBUTING.md](CONTRIBUTING.md).
Об уязвимостях сообщайте приватно, как описано в [SECURITY.md](SECURITY.md).

Лицензия [AGPL-3.0](LICENSE) или [коммерческая](COMMERCIAL-LICENSE.md).
