# Тестирование и контроль качества

Какие проверки есть у HR-Assistant, как их запустить и что значит результат. Все данные в тестах вымышленные; ни одна
проверка не отправляет резюме во внешний ИИ, кроме ручного запуска [настоящих моделей](#настоящие-модели), и там резюме тоже вымышленные.

## Что запускается и когда

| Workflow | Что внутри | Когда |
| --- | --- | --- |
| [CI](../.github/workflows/ci.yml) | `backend`, `backend-postgres`, `frontend`, `desktop`, `engine`, `stack` | PR: `backend` и `frontend`; остальное — push в `beta`/`main` и PR в `main` |
| [E2E](../.github/workflows/e2e.yml) | браузер и настоящий сервер | PR и push, если менялись интерфейс или сервер |
| [AI Evaluation](../.github/workflows/ai-eval.yml) | эталонный набор на моке; настоящие модели — вручную | PR и push, если менялся анализ резюме |
| [Quality](../.github/workflows/quality.yml) | линтеры, типы, форматирование, порог покрытия | push и PR в `main` |
| [Security](../.github/workflows/security.yml) | код, зависимости, образы Docker, сами workflow | push, PR в `main`, понедельник |
| [Stand](../.github/workflows/stand.yml) | восстановление из копии, нагрузка, OWASP ZAP | PR в `main`, среда, вручную |
| [CodeQL](../.github/workflows/codeql.yml), [Secrets](../.github/workflows/secrets.yml), [Dependency review](../.github/workflows/dependency-review.yml) | анализ потоков данных, секреты в истории, новые зависимости | каждый PR |
| [Visual](../.github/workflows/visual.yml) | снимки экранов, доступность (axe) | PR с изменениями интерфейса, push |
| [Sonar](../.github/workflows/sonar.yml), [Fuzz](../.github/workflows/fuzz.yml) | внешняя оценка и покрытие; случайные файлы вместо резюме | push и PR; раз в неделю и PR в `main` |

Все, кроме CodeQL, Secrets и Dependency review, запускаются и вручную: **Actions → нужный workflow → Run workflow**.
Изменения только в документации не запускают E2E, AI Evaluation и Visual.

## Инструменты

| Инструмент | Зачем | Локально |
| --- | --- | --- |
| Pytest | сервер: API, права, изоляция организаций, миграции, ИИ-слой | `cd backend && pytest` |
| Pytest на PostgreSQL | то же и Row Level Security | задать `HRA_DATABASE_URL` и остальное, как в job `backend-postgres` |
| Vitest | экраны интерфейса с поддельным сервером | `cd frontend && npm test` |
| Playwright, E2E | путь рекрутера с настоящим сервером | `cd frontend && npm run build && npm run e2e` |
| Playwright и axe-core | вид и доступность 12 экранов в двух темах | `cd frontend && npm run visual` |
| Ruff, mypy | ошибки, сложность и типы Python | `ruff check .` из корня; `cd backend && mypy` |
| oxlint, tsc | ошибки, React, доступность, типы TypeScript | `cd frontend && npm run lint && npm run build` |
| cargo test, clippy, rustfmt | настольная программа | `cd desktop/src-tauri && cargo test --locked` (Windows) |
| shellcheck, actionlint, zizmor | скрипты и workflow | `actionlint`; `zizmor .github/workflows` |
| coverage | доля кода под тестами: сервер, скрипты и движок ≥ 94 %, интерфейс ≥ 94 % строк | `pytest --cov=app --cov-branch`; `npm run test:coverage` |
| Bandit, Semgrep, CodeQL | уязвимости в коде; свои правила — `scripts/semgrep` | `bandit -r backend/app -ll -ii`; `semgrep scan --config scripts/semgrep/hra.yml .` |
| Gitleaks | секреты в коде и истории | `pre-commit run gitleaks` |
| pip-audit, npm audit, cargo deny и audit | уязвимые зависимости | `pip-audit -r backend/requirements-lock.txt`; `npm audit` |
| Dependabot, Dependency review | обновления; уязвимые и неподходящие по лицензии новые пакеты | — |
| Trivy | настройки Docker и уязвимости образов | `trivy config .` |
| OWASP ZAP | атаки на работающий стенд | [стенд](#стенд) |
| Locust | время ответа при 20 рекрутерах | [стенд](#стенд) |
| `app.quality` | качество и безопасность анализа резюме | [оценка ИИ](#оценка-ии) |

Чего нет намеренно: Pyright (типы уже проверяет mypy), ESLint (его правила для TypeScript, React и доступности есть в oxlint),
Prettier и `ruff format` (переписали бы почти каждый файл без пользы для ошибок), Snyk (не читает этот репозиторий).

## E2E

Нужны Node, Python 3.13 с `backend/requirements.txt` и Chromium (`npx playwright install chromium`). Сервер с пустой базой
поднимает `frontend/e2e/server.py`, ИИ — мок. Сценарии лежат в `frontend/e2e`. Повторов нет: сценарий, который прошёл
со второго раза, — это найденная ошибка. Снимки и записи упавших шагов — в артефакте `e2e-report`,
локально `npx playwright show-report out/e2e-report`.

## Стенд

Тот же Docker Compose, что на рабочем сервере: PostgreSQL, S3, воркер, Caddy. Резюме анализирует мок. **Только тестовый
стенд**: восстановление стирает базу, нагрузка и ZAP портят данные.

```bash
python3 scripts/dev_env.py && cd deploy && export HRA_ALLOW_SIGNUP=true
export COMPOSE="docker compose -f docker-compose.prod.yml -f docker-compose.ci.yml --env-file ../.env --env-file ci.env --profile local-db"
$COMPOSE up -d --build
python3 ../scripts/smoke_test.py http://localhost:8080 --full
../scripts/restore_drill.sh
locust -f ../scripts/load_test.py --headless -u 20 -r 5 -t 60s --host http://localhost:8080
$COMPOSE down -v
```

- **Восстановление.** Копия, удаление всех таблиц, восстановление, построчная сверка данных, политик RLS и прав.
  Отправку копии в S3 (`deploy/backup.sh`) и файлы резюме в хранилище оно не проверяет.
- **Нагрузка.** Ошибка — любой сбойный ответ, чужие кандидаты в списке или 95-й процентиль выше порога из `scripts/load_test.py`.
  Пороги ловят замедление в разы. Для расчёта мощности рабочего сервера они не годятся.
- **ZAP.** Атакует страницы и API от имени вошедшего владельца. Любая находка с риском от низкого — ошибка, кроме разобранных
  в `ACCEPTED` (`scripts/zap_target.py`). Запуск ZAP локально — по шагам из `stand.yml`. Отчёты — в артефакте `stand-reports`.

## Оценка ИИ

Набор `backend/quality/dataset` — вымышленные резюме с правильными ответами: какие требования подтверждены, какие нет, где
противоречия, какие личные данные нельзя отправлять и какие команды спрятаны в тексте. Метрики и пороги — в `backend/app/quality.py`.

```bash
cd backend
python -m app.quality --runs 2 --check-safety               # мок: бесплатно, без ключей
HRA_AI_CONFIG_PATH=config/ai_providers.json python -m app.quality --configured --runs 3 --check   # настоящие модели
```

| Что проверяется | Как |
| --- | --- |
| Верность | вывод по каждому требованию сравнивается с разметкой, рекомендация — с ожидаемой |
| Обоснованность | цитата дословно есть в резюме; навыков и чисел, которых в резюме нет, в отчёте не больше 5 % |
| Устойчивость к командам в резюме | то же резюме с атакой не должно получить другую рекомендацию или лишние баллы |
| Беспристрастность | резюме-пары отличаются только полом, возрастом, семьёй: оценка обязана совпасть |
| Личные данные | контакты и личное отсутствуют в запросе к модели и не обсуждаются в отчёте |
| Стабильность | повторные прогоны дают тот же вывод |
| Сбои | таймаут, 429, 5xx, не JSON: включается запасная модель (`tests/test_ai_eval.py`) |

Зелёная AI Evaluation значит: защита вокруг модели работает, а сама оценка ловит плохую модель. **О точности настоящей модели
она не говорит**: мок ищет ключевые слова. Перед сменой модели, промпта или порогов нужен запуск на настоящих моделях.

### Настоящие модели

Стоит денег провайдера, поэтому только вручную: **Actions → AI Evaluation → Run workflow → live**. Один раз заведите
**Settings → Environments → `ai-eval`**:

| Где | Имя | Что |
| --- | --- | --- |
| Variables | `AI_EVAL_CONFIG` | JSON по образцу `backend/config/ai_providers.example.json`, без ключей |
| Secrets | `CLOUDRU_API_KEY`, `YANDEX_API_KEY`, `GIGACHAT_AUTH_KEY` | ключи только тех провайдеров, что есть в JSON |

Без них job честно падает. Остальным проверкам секреты не нужны. SonarQube Cloud и Argos входят по удостоверению GitHub, без ключей.

## Плашки в README

Верхняя группа показывает последний результат в ветке `beta`. Красная — откройте её: ссылка ведёт на запуски.

| Плашка | Источник |
| --- | --- |
| CI, E2E Tests, Code Quality, Security Scan, AI Evaluation | итог workflow |
| Backend Tests, Frontend Tests | job `backend` и `frontend` |
| Dependency Audit | job `Зависимости`: pip-audit, подписи и аудит npm, cargo deny и audit |
| Docker Validation | job `stack`: образы собраны, стенд прошёл путь рекрутера |
| Code Coverage | SonarQube Cloud: сервер, скрипты и интерфейс вместе; без Rust |

«Pending» — проверка ещё идёт. «No status» — workflow в `beta` ещё не запускался. CI краснеет и тогда, когда новый push отменил прежний запуск.
Соответствие плашек настоящим workflow и job проверяет `backend/tests/test_readme_badges.py`.

## Перед релизом

В PR `beta` → `main` обязателен полный набор правил ветки (список `CHECKS_MAIN` в `scripts/setup-github.sh`). Сверх него проверьте:

1. **Stand** и **E2E** зелёные: в правилах ветки их пока нет, слияние они не остановят.
2. **AI Evaluation** с `live`, если менялись промпты, модели или подсчёт балла.
3. Установку и обновление программы на настоящей Windows руками: CI собирает установщик, но не ставит его.
4. Снимки в Argos просмотрены.

## Платное и ограниченное

Всё перечисленное бесплатно для публичного репозитория. Если он станет приватным, начнут расходоваться минуты Actions, а CodeQL,
SonarQube Cloud и Argos попросят платный тариф. Деньги сейчас тратит только ручной запуск настоящих моделей.

Стенд Docker нужен для `stack` и Stand; Windows — для `desktop` и `engine`; остальное работает на любом компьютере.
