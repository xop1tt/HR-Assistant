#!/usr/bin/env bash
# Резервная копия локального PostgreSQL (профиль local-db) в S3-бакет. Для managed PostgreSQL
# копии делает провайдер, скрипт не нужен. Запуск по cron от пользователя с доступом к docker:
#   15 3 * * * /opt/hra/deploy/backup.sh >> /var/log/hra-backup.log 2>&1
# Восстановление: wiki, «Установка на сервер», раздел «Резервные копии».
set -euo pipefail
cd "$(dirname "$0")"
set -a
# shellcheck source=/dev/null
. ./.env
set +a

compose=(docker compose -f docker-compose.prod.yml --profile local-db)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="hra-${stamp}.dump"
mkdir -p backups
chmod 700 backups

"${compose[@]}" exec -T db pg_dump -U "${DB_OWNER_USER:-hra}" -d "${DB_NAME:-hra}" -Fc > "backups/${name}.part"
mv "backups/${name}.part" "backups/${name}"

docker run --rm \
  -v "$PWD/backups:/backups:ro" \
  -e AWS_ACCESS_KEY_ID="$BACKUP_AWS_ACCESS_KEY_ID" \
  -e AWS_SECRET_ACCESS_KEY="$BACKUP_AWS_SECRET_ACCESS_KEY" \
  -e AWS_DEFAULT_REGION="${HRA_S3_REGION:-ru-central1}" \
  -e AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
  -e AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
  amazon/aws-cli --endpoint-url "$HRA_S3_ENDPOINT_URL" \
  s3 cp "/backups/${name}" "s3://${BACKUP_S3_BUCKET}/postgres/${name}" --only-show-errors

find backups -name 'hra-*.dump' -mtime +"${BACKUP_KEEP_LOCAL_DAYS:-7}" -delete
echo "$(date -u +%FT%TZ) backup ok: ${name}"
