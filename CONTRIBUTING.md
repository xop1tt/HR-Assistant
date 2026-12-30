# Как вносить изменения

## Ошибки и предложения

Об ошибке или идее напишите в [Issues](https://github.com/xop1tt/HR-Assistant/issues/new/choose): там есть формы
для ошибки, отчёта о сбое и предложения. Настоящие резюме не прикладывайте. Об уязвимостях сообщайте
приватно, как описано в [SECURITY.md](SECURITY.md).

## Ветки

- `beta` — ветка разработки и ветка по умолчанию. Все изменения приходят сюда через pull request.
- `main` — только релизы. В неё попадает `beta` через pull request «Release vX.Y.Z».
- Рабочие ветки: `feat/…`, `fix/…`, `chore/…`, от свежей `beta`.

Прямые push в `beta` и `main`, force-push и удаление этих веток запрещены правилами репозитория.

## Pull request

1. Ветка от `beta`, PR в `beta`.
2. Заголовок PR в формате [Conventional Commits](https://www.conventionalcommits.org/ru/):
   `feat: …`, `fix: …`, `docs: …`, `chore: …`, `refactor: …`, `test: …`. PR сливается squash-коммитом
   с этим заголовком.
3. Должны пройти обязательные проверки: `backend`, `frontend`, `gitleaks`, `conventional-title`, `CodeQL`
   и `review` (новые зависимости). Перед релизом в `main` обязателен полный набор.
4. Заметные изменения записываются в `CHANGELOG.md`, раздел `[Unreleased]`.

## Локально

```bash
pip install pre-commit && pre-commit install   # gitleaks и базовые проверки перед коммитом
(cd backend && pytest)
(cd frontend && npm run build && npm run lint)
```

## Тесты

- Новая функция приходит вместе с тестами в том же pull request: бэкенд — в `backend/tests`, интерфейс — в `frontend/tests`.
- Исправление ошибки приходит с тестом, который без исправления падает, если ошибку можно так проверить.
- Крупное изменение без новых или обновлённых тестов не принимается. Крупное: новая функция, смена поведения,
  API, схемы базы, подсчёта балла или обезличивания.
- Покрытие бэкенда, скриптов и сборки движка тестами не ниже 94 %: за этим следит проверка `python-coverage`.
  У интерфейса и страниц программы (`desktop/ui`) не ниже 94 % строк: порог задан в `frontend/vite.config.ts`, следит проверка `frontend`.

Когда запускаются тесты:

| Что | Где проверяет | Когда |
| --- | --- | --- |
| `pytest` в `backend/`: API, подсчёт балла, обезличивание, права, безопасность (база SQLite) | `backend` | каждый pull request |
| `npm test` в `frontend/`: экраны целиком в jsdom с сервером в памяти, и сборка со строгим `tsc` | `frontend` | каждый pull request |
| те же тесты на PostgreSQL, с миграциями и Row Level Security | `backend-postgres` | после слияния в `beta` и перед релизом в `main` |
| `npm run visual` в `frontend/`: главные экраны в Chromium, доступность (axe) и снимки для [Argos](https://app.argos-ci.com/xop1tt/HR-Assistant) | `screens` | pull request с изменениями в `frontend/`, не обязателен |
| `cargo test` в `desktop/src-tauri/` и сборка движка для Windows | `desktop`, `engine` | так же |
| весь стенд в Docker, `scripts/smoke_test.py` | `stack` | так же |
| фаззинг разбора резюме | `fuzz` | раз в неделю и перед релизом в `main` |

Зелёная проверка значит, что прошли все тесты. Если она красная, откройте её журнал: в конце `pytest` перечисляет
упавшие тесты строками `FAILED`. Один тест локально: `pytest tests/test_api.py -k имя`, в интерфейсе — `npx vitest run tests/auth -t имя`.

## Стиль кода

Стиль проверяют линтеры, их настройки лежат в репозитории. Перед релизом в `main` все они обязательны:

- Python: `ruff` ([ruff.toml](ruff.toml)) и `mypy` ([backend/mypy.ini](backend/mypy.ini));
- TypeScript и React: строгий `tsc` и `oxlint` ([.oxlintrc.json](.oxlintrc.json));
- Rust: `rustfmt` и `clippy` (раздел `[lints]` в [Cargo.toml](desktop/src-tauri/Cargo.toml));
- скрипты: `shellcheck`.

Предупреждения исправляйте, а не отключайте. Если отключение всё же нужно, рядом напишите причину.

## Зависимости

- **Выбор.** Новая зависимость нужна, только если без неё пришлось бы писать заметно больше своего кода. Она должна
  поддерживаться, не иметь известных уязвимостей и быть под разрешительной лицензией (MIT, BSD, Apache-2.0
  и подобные). GPL, AGPL и SSPL не пропускает проверка `review`.
- **Откуда берутся.** Только из официальных реестров: PyPI, npm, crates.io, модули Go, Docker Hub и GHCR. Версии
  закреплены lock-файлами с контрольными суммами (`backend/requirements-lock.txt`, `package-lock.json`,
  `Cargo.lock`, `go.sum`), образы Docker закреплены по digest, actions по SHA коммита.
- **Обновления.** Их предлагает Dependabot. Об уязвимостях сообщают Dependabot и еженедельный workflow `Security`.
  Что с ними делать, написано в [SECURITY.md](SECURITY.md).

## Сборка

Что поставить и как собрать сервер, интерфейс и программу: [Запуск для разработки](https://github.com/xop1tt/HR-Assistant/wiki/Запуск-для-разработки)
и [Выпуск релизов](https://github.com/xop1tt/HR-Assistant/wiki/Выпуск-релизов). Кто за что отвечает и как получить
права: [GOVERNANCE.md](GOVERNANCE.md).

## Секреты и персональные данные

- Ключи и пароли только в переменных окружения или секретах GitHub, никогда в коде.
  Push с секретом GitHub заблокирует (push protection), gitleaks проверяет всю историю.
- Если секрет всё же попал в репозиторий, его нужно сразу отозвать у провайдера:
  удаление из истории не помогает, репозиторий публичный.
- В тестах и issue только выдуманные резюме.

## Лицензия и CLA

Проект распространяется по двойной лицензии: AGPL-3.0 и коммерческая
(см. [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md)). Внешние pull request принимаются только
после принятия [CLA](CLA.md): без него правообладатель не сможет продавать код по коммерческой лицензии.
