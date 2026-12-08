#!/bin/sh
# Первый запуск локального PostgreSQL (профиль local-db): роль приложения без владения
# таблицами. Таблицами владеет DB_OWNER_USER, он же выполняет миграции; иначе RLS не действует.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_user="$DB_APP_USER" -v app_password="$DB_APP_PASSWORD" <<'SQL'
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_password';
SQL
