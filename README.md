# HR-Assistant

AI-ассистент рекрутера: сопоставляет резюме с требованиями вакансии и готовит отчёт для рекрутера.
ИИ только рекомендует, решение принимает человек.

Сейчас это MVP: этапы 0 и 1 (вход, роли, очередь задач, PostgreSQL с RLS, S3, OCR). План следующих этапов: [docs/ROADMAP.md](docs/ROADMAP.md).

Разработка идёт в ветке `beta`, в `main` попадают только релизы. Как вносить изменения:
[CONTRIBUTING.md](CONTRIBUTING.md), как выпускать релиз: [docs/RELEASING.md](docs/RELEASING.md),
безопасность: [SECURITY.md](SECURITY.md) и [docs/REPO_SETUP.md](docs/REPO_SETUP.md).

## Что умеет

- Мастер новой вакансии: текст → ИИ выделяет требования → рекрутер правит их (обязательные и желательные) → загрузка резюме.
- Рабочее место: вакансии, кандидаты с баллом и рекомендацией, отчёт по кандидату
  (сводка, требования «выполнено / не выполнено / не проверить по резюме» с цитатой-основанием,
  вопросы для интервью, противоречия, решение рекрутера).
- Вкладка «Сравнение»: матрица кандидаты × требования.
- Резюме в PDF (в том числе сканы, через OCR), DOCX, DOC (через LibreOffice), RTF, ODT, TXT и ZIP-архивом.
  Повторно загруженное в ту же вакансию резюме распознаётся по отпечатку текста и не анализируется
  второй раз. Перед отправкой модели текст обезличивается: ФИО, контакты, ссылки, адрес, дата
  рождения, возраст, пол, семейное положение, гражданство; если установлена Natasha
  (`backend/requirements-ner.txt`, есть в образе сервера), имена людей ищет ещё и NER-модель.
- Организации и пользователи: администратор и рекрутеры, вход по email и паролю,
  временный пароль для новых сотрудников, журнал действий.

## Как это устроено

```
backend/   FastAPI + SQLAlchemy
  app/ai/         AI Provider Layer: роли fast / strong / fallback, мок-модель,
                  OpenAI-совместимый адаптер, валидация JSON по схеме, переключение на резерв
  app/services/   извлечение текста, обезличивание, анализ и подсчёт балла
  app/api/        REST API (/api/...), документация на /api/docs
  app/jobs.py     очередь фоновых задач в БД, воркер: python -m app.worker
  alembic/        миграции; 0002 включает Row Level Security по organization_id
frontend/  React + Vite + TypeScript; в проде статика раздаётся Caddy (HTTPS, прокси /api)
deploy/    прод на одном VPS: docker-compose.prod.yml, .env.example, бэкапы
scripts/   smoke_test.py — проверка развёрнутого стенда
```

Монолит, а не микросервисы: API и воркер — один код и один образ, отличаются командой запуска.
Очередь задач живёт в PostgreSQL (`SELECT … FOR UPDATE SKIP LOCKED`), отдельный брокер не нужен.

Мультиарендность с первого дня: в каждой таблице, кроме `organizations`, есть обязательный
`organization_id` с внешним ключом и индексом, а в PostgreSQL включена Row Level Security.
Приложение подключается ролью без владения таблицами, поэтому политики действуют на каждый запрос.
`tests/test_schema.py` не даст добавить таблицу без `organization_id` или поле без миграции.

Балл считается на сервере одинаково для любой модели: обязательное требование весит 2, желательное 1;
«выполнено» = 1, «не проверить» = 0,5 (отсутствие данных не равно отсутствию навыка), «не выполнено» = 0.
Проваленное обязательное требование даёт рекомендацию «не рекомендован».

## Запуск для разработки

Бэкенд (Python 3.12+):

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload        # http://localhost:8000/docs
pytest                               # тесты
```

Фронтенд (Node 20+):

```bash
cd frontend
npm install
npm run dev                          # http://localhost:5173, /api проксируется на :8000
```

Или всё сразу: `docker compose up --build` поднимает PostgreSQL, S3 (SeaweedFS), миграции,
API, воркер и фронтенд на http://localhost:5173. Пароли и ключи в `docker-compose.yml` тестовые.
Для запуска бэкенда без Docker можно взять настройки из `backend/.env.example`.

Развёртывание на сервере: [docs/DEPLOY.md](docs/DEPLOY.md).

По умолчанию данные лежат в SQLite (`backend/data/`), задачи выполняются прямо в API,
анализ делает мок-модель (сопоставление по ключевым словам), ключи не нужны.
Для локальной разработки по http задайте `HRA_COOKIE_SECURE=false`. При первом открытии
приложение предложит создать организацию и администратора.

Тесты на PostgreSQL (проверяют миграции и RLS): создайте базу, роль-владельца и роль приложения
без владения таблицами, затем

```bash
HRA_DATABASE_URL=postgresql+psycopg://hra_app:...@localhost/hra_test \
HRA_MIGRATIONS_DATABASE_URL=postgresql+psycopg://hra_owner:...@localhost/hra_test \
HRA_DB_APP_ROLE=hra_app pytest
```

## Настольная программа

`desktop/` — программа для Windows, macOS и Linux (Tauri). Она открывает AI-ассистента на
сервере компании; в меню «Настройки…» задаются адрес сервера, канал обновлений (стабильный
или бета) и автоматическое скачивание обновлений из GitHub Releases с проверкой SHA-256. Установщики — в
[релизах](https://github.com/xop1tt/HR-Assistant/releases), выпуск описан в [docs/RELEASING.md](docs/RELEASING.md).

## Подключение реальных моделей

1. Скопируйте `backend/config/ai_providers.example.json` в `backend/config/ai_providers.json`,
   проверьте адреса и названия моделей по документации провайдера.
2. Задайте ключи в переменных окружения, имена которых указаны в `api_key_env`.
3. Укажите `HRA_AI_CONFIG_PATH=config/ai_providers.json`.

Роль `fast` выделяет требования из вакансии, `strong` пишет отчёт, `fallback` подхватывает при сбое.
Любой провайдер с OpenAI-совместимым API подключается без кода.

## Настройки

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `HRA_DATABASE_URL` | SQLite в `backend/data/app.db` | подключение приложения (в PostgreSQL — роль без владения таблицами) |
| `HRA_MIGRATIONS_DATABASE_URL` | = `HRA_DATABASE_URL` | подключение для миграций (роль-владелец) |
| `HRA_DB_APP_ROLE` | нет | роль приложения, которой миграция выдаст права |
| `HRA_AUTO_MIGRATE` | `true` | применять миграции при старте API |
| `HRA_JOBS_MODE` | `inline` | `queue` — задачи выполняет отдельный воркер |
| `HRA_STORAGE_BACKEND` | `local` | `s3` — S3-совместимое хранилище |
| `HRA_STORAGE_DIR` | `backend/data/files` | папка для `local` |
| `HRA_S3_BUCKET`, `HRA_S3_ENDPOINT_URL`, `HRA_S3_REGION` | | хранилище `s3`; ключи в `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` |
| `HRA_S3_SERVER_SIDE_ENCRYPTION` | `AES256` | шифрование в бакете; пусто — без него (локальный S3) |
| `HRA_S3_CREATE_BUCKET` | `false` | `python -m app.storage` создаст бакет (только локальный стенд) |
| `HRA_OCR_ENABLED` | `true` | распознавать сканы PDF (нужен tesseract с `rus`) |
| `HRA_ALLOW_SIGNUP` | `false` | разрешить регистрацию новых организаций (первая разрешена всегда) |
| `HRA_COOKIE_SECURE` | `true` | cookie только по HTTPS |
| `HRA_SESSION_TTL_HOURS` | 12 | срок сессии |
| `HRA_AI_CONFIG_PATH` | нет (мок) | конфиг провайдеров ИИ сервера (для организаций без своих настроек) |
| `HRA_SECRET_KEY` | нет | шифрует ключи API из «Настроек ИИ»; без него свои ключи не сохраняются |
| `HRA_AI_ALLOW_PRIVATE_HOSTS` | `false` | разрешить провайдеров ИИ по http и во внутренней сети (свой vLLM) |
| `HRA_MAX_UPLOAD_MB` | 10 | лимит размера файла |
| `HRA_NER_ENABLED` | `true` | искать имена моделью Natasha, если она установлена |

## Лицензия

Двойная лицензия: [GNU AGPL-3.0](LICENSE) или коммерческая, подробности в
[COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md). Внешний вклад принимается по [CLA](CLA.md).
