# Развёртывание на одном VPS в российском облаке

Схема — архитектура 1 или 2 из исследования: один сервер с приложением и воркером, PostgreSQL
на нём же (пилот) или managed PostgreSQL (первые платящие клиенты), файлы резюме в S3-совместимом
хранилище в РФ. Код один и тот же, переход между вариантами — смена нескольких строк в `deploy/.env`.

```
Интернет ──443──▶ Caddy (web): HTTPS, статика React, /api ─▶ api (FastAPI, uvicorn)
                                                              │
                         worker (очередь в PostgreSQL) ◀──────┤
                                                              ▼
                     PostgreSQL 17 (local-db или managed)   S3 (Yandex Object Storage / Cloud.ru / Selectel)
```

Все персональные данные (база, файлы, резервные копии) остаются в РФ: выбирайте регион провайдера
в России. Supabase и зарубежные хранилища не используются. Ключи платных ИИ-провайдеров не нужны:
без `HRA_AI_CONFIG_PATH` работает мок-модель.

## 1. Что заказать у провайдера

Подойдёт Yandex Cloud, Cloud.ru, Selectel или другой провайдер с дата-центром в РФ.

| Ресурс | Минимум | Зачем |
|---|---|---|
| Виртуальная машина | 2 vCPU, 4 ГБ RAM, 40 ГБ SSD, Ubuntu 24.04 LTS, публичный IPv4 | Caddy, API, воркер, при `local-db` — PostgreSQL |
| Бакет Object Storage | приватный, без публичного доступа | исходные файлы резюме |
| Бакет для бэкапов | приватный, отдельный | только для `local-db` |
| Сервисные аккаунты | два ключа доступа (статических) | один для бакета резюме, второй только на запись в бакет бэкапов |
| Managed PostgreSQL (вариант 2) | 2 vCPU, 8 ГБ, PostgreSQL 17 | бэкапы и обновления базы берёт на себя провайдер |
| DNS-запись | `A hr.example.ru → IP сервера` | Caddy сам выпустит сертификат Let's Encrypt |

Адрес S3 для `HRA_S3_ENDPOINT_URL`: у Yandex Object Storage `https://storage.yandexcloud.net`
и регион `ru-central1`; у других провайдеров — из их документации.

## 2. Подготовить сервер

```bash
ssh ubuntu@IP
sudo apt update && sudo apt upgrade -y
# Docker Engine и плагин compose — по официальной инструкции docs.docker.com/engine/install/ubuntu
sudo usermod -aG docker $USER && newgrp docker

# Файрвол: наружу только SSH и веб. Группы безопасности облака настройте так же.
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
sudo ufw enable

# Вход по SSH только по ключу (в /etc/ssh/sshd_config: PasswordAuthentication no), затем:
sudo systemctl restart ssh
sudo apt install -y unattended-upgrades
```

Docker публикует порты в обход ufw. В `docker-compose.prod.yml` наружу открыты только 80 и 443,
API и база слушают лишь внутреннюю сеть compose.

## 3. Код и настройки

```bash
sudo mkdir -p /opt/hra && sudo chown $USER /opt/hra
git clone https://github.com/xop1tt/HR-Assistant.git /opt/hra
cd /opt/hra && git checkout main          # релизная ветка; для тестового стенда — beta
cd deploy
cp .env.example .env && chmod 600 .env
nano .env
```

Что заполнить в `.env`:

- `SITE_ADDRESS` — домен из DNS-записи.
- `DB_OWNER_PASSWORD`, `DB_APP_PASSWORD` — разные случайные пароли: `openssl rand -hex 24`.
  Используйте hex: спецсимволы ломают строку подключения.
- `HRA_S3_*`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` — бакет резюме и ключ его сервисного аккаунта.
- `BACKUP_*` — бакет и ключ для резервных копий (только `local-db`).
- `HRA_SECRET_KEY` — `openssl rand -hex 32`. Им шифруются ключи API, которые владелец
  вводит в «Настройках ИИ». Не меняйте его после запуска: сохранённые ключи перестанут
  расшифровываться. Если свой vLLM стоит во внутренней сети или работает по http, добавьте
  `HRA_AI_ALLOW_PRIVATE_HOSTS=true` (в SaaS не включайте).
- `HRA_AI_CA_BUNDLE` — путь внутри контейнера к файлу PEM с корневыми сертификатами для запросов
  к провайдерам ИИ. Нужен, если сервер не доверяет сертификату провайдера (например, GigaChat
  с сертификатами НУЦ Минцифры): положите файл на сервер и подключите его в контейнеры API и воркера
  томом только для чтения. Пусто — системное хранилище сертификатов.

`.env` не коммитится (он в `.gitignore`) и в контейнеры целиком не передаётся: API и воркер
получают только нужные им переменные, пароль владельца БД видит лишь шаг миграций.

## 4. Запуск

Вариант 1, PostgreSQL на этом же сервере:

```bash
docker compose -f docker-compose.prod.yml --profile local-db up -d --build
```

Вариант 2, managed PostgreSQL. В консоли провайдера создайте базу `hra`, пользователя-владельца
(`DB_OWNER_USER`) и второго пользователя для приложения (`DB_APP_USER`) без прав на базу:
права на таблицы ему выдаст миграция. В `.env` укажите хост кластера в `DB_HOST`
и `DB_SSLMODE=require`, затем:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Порядок старта: `migrate` применяет миграции Alembic и проверяет бакет, после него стартуют
`api` и `worker`, последним — `web` (Caddy) с сертификатом. Проверка снаружи:

```bash
python3 ../scripts/smoke_test.py https://hr.example.ru
```

Откройте сайт: при первом входе приложение предложит создать организацию и администратора.
Остальных сотрудников администратор добавляет сам (регистрация закрыта, `HRA_ALLOW_SIGNUP=false`).

## 5. Обновление

```bash
cd /opt/hra && git pull
cd deploy && docker compose -f docker-compose.prod.yml --profile local-db up -d --build
```

Миграции применяются автоматически шагом `migrate` до старта новой версии API.
Перед обновлением с миграциями сделайте резервную копию (ниже).

## 6. Резервные копии

**local-db.** `deploy/backup.sh` делает `pg_dump` и кладёт его в бакет бэкапов, локальные копии
хранит 7 дней. Добавьте в cron пользователя, у которого есть доступ к docker:

```
15 3 * * * /opt/hra/deploy/backup.sh >> /opt/hra/deploy/backup.log 2>&1
```

В настройках бакета бэкапов включите правило жизненного цикла (например, удалять копии старше
30 дней) и, если провайдер умеет, блокировку объектов от удаления.

Восстановление:

```bash
cd /opt/hra/deploy
docker compose -f docker-compose.prod.yml --profile local-db stop api worker
docker compose -f docker-compose.prod.yml --profile local-db exec -T db \
  pg_restore -U hra -d hra --clean --if-exists < backups/hra-YYYYMMDDTHHMMSSZ.dump
docker compose -f docker-compose.prod.yml --profile local-db start api worker
```

Проверяйте восстановление на отдельной машине хотя бы раз в месяц.

**Managed PostgreSQL.** Автоматические копии и восстановление на момент времени настраиваются
в консоли провайдера; `backup.sh` не нужен.

**Файлы резюме.** Включите версионирование бакета резюме: случайное удаление можно будет откатить.
Удаление по сроку хранения (152-ФЗ) приложение делает само.

## 7. Наблюдение

- `GET /api/health` — процесс жив; `GET /api/ready` — доступны база и хранилище (503, если нет).
  Подключите `/api/ready` к мониторингу провайдера или к любому внешнему пингу.
- Логи: `docker compose -f docker-compose.prod.yml logs -f api worker web`; ротация 5 × 10 МБ
  на контейнер настроена в compose.
- Диск: `df -h` и `docker system df`; старые образы — `docker image prune`.

## 8. Перед первым клиентом

Это настройка инфраструктуры, а не юридическая готовность. До продаж (этап 10 плана): уведомление
Роскомнадзора об обработке ПДн, политика обработки, договор поручения с облачным провайдером,
managed PostgreSQL, мониторинг и проверенные бэкапы, юридическая проверка 152-ФЗ.

## 9. Корпоративный сервер в закрытом контуре

Тот же `docker-compose.prod.yml` работает на сервере компании без доступа в интернет.
Отличия от облачной схемы:

**Образы без интернета.** Соберите их на машине с доступом в сеть и перенесите файлом:

```bash
cd deploy
docker compose -f docker-compose.prod.yml --profile local-db build
docker pull postgres:17 && docker pull amazon/aws-cli   # aws-cli нужен backup.sh
docker save hra-backend:local hra-web:local postgres:17 amazon/aws-cli | gzip > hra-images.tar.gz
# на сервере компании:
gunzip -c hra-images.tar.gz | docker load
docker compose -f docker-compose.prod.yml --profile local-db up -d --no-build --pull never
```

Каждое обновление переносится так же, новым архивом. Перед ним сделайте резервную копию (раздел 6).

**HTTPS.** Если в контуре нет Let's Encrypt, HTTPS делает балансировщик или обратный прокси
компании с её сертификатом: в `.env` укажите `SITE_ADDRESS=:80`, а `COOKIE_SECURE` оставьте `true`
(браузер видит HTTPS). Порт 80 сервера должен быть доступен только балансировщику.

**Хранилище файлов.** Нужно S3-совместимое хранилище внутри сети: корпоративный MinIO, Ceph
или SeaweedFS (его же поднимает CI, см. `deploy/docker-compose.ci.yml`). Бакет приватный,
шифрование на стороне сервера, если хранилище его поддерживает (`HRA_S3_SERVER_SIDE_ENCRYPTION`).

**Модели ИИ.** Варианты, от самого закрытого:

1. Свой сервер моделей (vLLM, Ollama) в сети компании: `HRA_AI_ALLOW_PRIVATE_HOSTS=true`,
   подключение в «Настройки → ИИ и расходы → Учётные записи» (шаблон «Свой сервер vLLM» или «Ollama»). Резюме не покидают контур.
2. Российский облачный провайдер (GigaChat, YandexGPT, Cloud.ru) через прокси компании:
   `HTTPS_PROXY` и `NO_PROXY` в `.env`, на прокси разрешите только адреса выбранного провайдера.
   Для GigaChat нужны сертификаты НУЦ Минцифры (`HRA_AI_CA_BUNDLE`). Передача резюме провайдеру —
   поручение обработки персональных данных: нужен договор с ним (см. `docs/SECURITY_152FZ.md`).
3. Без ИИ-провайдера работает только мок-модель: подходит для проверки установки, не для работы.

**Резервные копии без облака.** `backup.sh` кладёт копии в S3 бакет бэкапов: укажите бакет
во внутреннем хранилище. Отдельно копируйте бакет резюме (средствами хранилища: репликация
или снимки) и файл `.env` (в нём `HRA_SECRET_KEY`, без него не расшифровать ключи ИИ).
Храните копии на другом физическом сервере и проверяйте восстановление.

**Безопасность в приложении.** После первого входа владелец настраивает «Настройки → Безопасность»:
выход при бездействии (например, 30 минут), длину и состав пароля, срок действия пароля.
«Журнал и хранение резюме» — срок хранения резюме и выгрузка журнала действий в CSV.
Карта мер защиты и того, что остаётся организационной работой компании, — `docs/SECURITY_152FZ.md`.

## Проверка прод-конфигурации без облака

CI (`stack` в `.github/workflows/ci.yml`) поднимает тот же `docker-compose.prod.yml` с локальным
S3 (SeaweedFS) и проходит сквозной сценарий. Локально так же:

```bash
cd deploy
docker compose -f docker-compose.prod.yml -f docker-compose.ci.yml --env-file ci.env --profile local-db up -d --build
python3 ../scripts/smoke_test.py http://localhost:8080 --full   # в docker-compose.ci.yml стенд слушает 8080
docker compose -f docker-compose.prod.yml -f docker-compose.ci.yml --env-file ci.env --profile local-db down -v
```
