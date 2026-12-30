#!/usr/bin/env bash
# Учебное восстановление на тестовом стенде: копия, потеря всех данных, восстановление, сверка.
# Команды копии и восстановления — те же, что в deploy/backup.sh и wiki («Установка на сервер», «Резервные копии»):
# если они перестанут работать, это выяснится здесь, а не после аварии. Отправку копии в S3 скрипт не проверяет.
#
#   cd deploy && COMPOSE="docker compose …" ../scripts/restore_drill.sh   (стенд и переменная — как в workflow Stand)
#
# СТИРАЕТ БАЗУ. На рабочем сервере не запускать: без настроек стенда из ci.env скрипт откажется.
set -euo pipefail
read -r -a compose <<< "${COMPOSE:?задайте COMPOSE: команда docker compose стенда}"
[[ "$COMPOSE" == *docker-compose.ci.yml* ]] || { echo "Это не тестовый стенд: в COMPOSE нет docker-compose.ci.yml" >&2; exit 2; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

sql() { "${compose[@]}" exec -T db psql -U hra -d hra -v ON_ERROR_STOP=1 -Atq "$@"; }

# Содержимое каждой таблицы (число строк и хеш), политики RLS и права роли приложения.
snapshot() {
  sql <<'SQL'
SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(t::text, E''\n'' ORDER BY t::text), '''')) FROM %I t', tablename, tablename)
  FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \gexec
SELECT 'rls', relname, relrowsecurity, relforcerowsecurity FROM pg_class
  WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY relname;
SELECT 'policy', tablename, policyname, qual, with_check FROM pg_policies ORDER BY 2, 3;
SELECT 'schema', has_schema_privilege('hra_app', 'public', 'USAGE');
SELECT 'grant', table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'hra_app' ORDER BY 2, 3;
SQL
}

"${compose[@]}" stop api worker
snapshot > "$work/before"
[[ $(sql -c 'SELECT count(*) FROM candidates') -gt 0 ]] || { echo "FAIL база пуста, проверять нечего: сначала smoke_test.py --full" >&2; exit 1; }

"${compose[@]}" exec -T db pg_dump -U hra -d hra -Fc > "$work/drill.dump"
echo "ok   копия: $(stat -c %s "$work/drill.dump") байт"

sql -c 'SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
[[ $(sql -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'") == 0 ]]
echo "ok   авария: таблиц в базе нет"

"${compose[@]}" exec -T db pg_restore -U hra -d hra --clean --if-exists < "$work/drill.dump"
snapshot > "$work/after"
diff -u "$work/before" "$work/after" || { echo "FAIL после восстановления база отличается" >&2; exit 1; }
echo "ok   данные, RLS и права совпали: таблиц $(sql -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"

"${compose[@]}" start --wait api worker
echo "restore drill passed"
