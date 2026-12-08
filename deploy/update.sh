#!/usr/bin/env bash
# Установка обновления, которое приложение скачало и проверило (Настройки → Обновления).
#
# Приложение работает в контейнерах и само себя не перезапускает: оно только кладёт
# проверенный архив в том "updates" и пишет ready.json. Этот скрипт запускается на
# сервере (вручную или таймером systemd, см. docs/RELEASING.md), ещё раз проверяет
# подпись манифеста ключом из УЖЕ установленной версии и SHA-256 архива, распаковывает
# новую версию рядом со старой и перезапускает стек. Если запуск не удался — возвращает
# предыдущую версию.
#
#   sudo deploy/update.sh            # установить, если есть готовое обновление
#   sudo deploy/update.sh --check    # только проверить, ничего не менять
#
# Раскладка на сервере:
#   $HRA_INSTALL_DIR/releases/<версия>/   распакованные версии
#   $HRA_INSTALL_DIR/current -> releases/<версия>
#   $HRA_INSTALL_DIR/shared/.env          настройки и секреты (не входят в релиз)
set -euo pipefail

INSTALL_DIR="${HRA_INSTALL_DIR:-/opt/hr-assistant}"
PROJECT="${HRA_COMPOSE_PROJECT:-hra}"
COMPOSE_REL="${HRA_COMPOSE_FILE:-deploy/docker-compose.prod.yml}"
ENV_FILE="${HRA_ENV_FILE:-$INSTALL_DIR/shared/.env}"
CHECK_ONLY=false
[ "${1:-}" = "--check" ] && CHECK_ONLY=true

log() { printf '%s update: %s\n' "$(date -u +%FT%TZ)" "$*"; }
die() { log "ОШИБКА: $*"; exit 1; }

for bin in docker openssl python3 sha256sum tar; do
  command -v "$bin" >/dev/null || die "нужна команда $bin"
done

UPDATES_DIR="${HRA_UPDATES_HOST_DIR:-}"
if [ -z "$UPDATES_DIR" ]; then
  UPDATES_DIR="$(docker volume inspect -f '{{.Mountpoint}}' "${PROJECT}_updates" 2>/dev/null)" \
    || die "не найден том ${PROJECT}_updates; задайте HRA_UPDATES_HOST_DIR"
fi
READY="$UPDATES_DIR/ready.json"
[ -f "$READY" ] || { log "готовых обновлений нет"; exit 0; }

CURRENT_LINK="$INSTALL_DIR/current"
[ -d "$CURRENT_LINK" ] || die "нет $CURRENT_LINK: сначала установите приложение по docs/DEPLOY.md"
# Ключ берём из установленной версии: новый архив не может подсунуть свой ключ.
PUBKEY="${HRA_UPDATE_PUBLIC_KEY_FILE:-$CURRENT_LINK/backend/app/updates/release-signing.pub}"
[ -s "$PUBKEY" ] || die "нет открытого ключа $PUBKEY"
CURRENT_VERSION="$(cat "$CURRENT_LINK/backend/VERSION" 2>/dev/null || echo 0.0.0-dev)"

# Разбор ready.json и манифеста: только строгие значения, никаких путей из файла.
read -r VERSION DIR FILE SHA < <(python3 - "$READY" <<'PY'
import json, re, sys
r = json.load(open(sys.argv[1]))
v, d, f, s = r["version"], r["dir"], r["file"], r["sha256"]
assert re.fullmatch(r"\d+\.\d+\.\d+(-beta\.\d+)?", v) and d == v, "версия"
assert re.fullmatch(r"[A-Za-z0-9._-]+\.tar\.gz", f), "имя файла"
assert re.fullmatch(r"[0-9a-f]{64}", s), "sha256"
print(v, d, f, s)
PY
) || die "ready.json повреждён"

SRC="$UPDATES_DIR/$DIR"
MANIFEST="$SRC/update-manifest.json"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
base64 -d "$MANIFEST.sig" > "$TMP/sig.bin" 2>/dev/null || die "подпись манифеста не читается"
openssl pkeyutl -verify -pubin -inkey "$PUBKEY" -rawin -in "$MANIFEST" -sigfile "$TMP/sig.bin" >/dev/null \
  || die "подпись манифеста $VERSION не прошла проверку"

python3 - "$MANIFEST" "$VERSION" "$FILE" "$SHA" "$CURRENT_VERSION" "${HRA_ALLOW_DOWNGRADE:-false}" <<'PY' || die "манифест не совпадает с ready.json"
import json, re, sys
path, version, file, sha, current, allow_down = sys.argv[1:]
m = json.load(open(path))
b = [f for f in m["files"] if f["kind"] == "bundle"][0]
assert m["product"] == "hr-assistant" and m["version"] == version, "версия"
assert b["name"] == file and b["sha256"] == sha, "архив"
def key(v):
    x = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?", v)
    if not x:
        return (-1,)
    a, b_, c, n = x.groups()
    return (int(a), int(b_), int(c), 1 if n is None else 0, int(n or 0))
assert allow_down == "true" or key(version) > key(current), f"{version} не новее установленной {current}"
PY
echo "$SHA  $SRC/$FILE" | sha256sum -c --quiet - || die "SHA-256 архива не совпала"
log "проверено: $VERSION (установлена $CURRENT_VERSION)"
$CHECK_ONLY && exit 0

RELEASES="$INSTALL_DIR/releases"
TARGET="$RELEASES/$VERSION"
mkdir -p "$RELEASES"
rm -rf "$TARGET.tmp" && mkdir "$TARGET.tmp"
tar -xzf "$SRC/$FILE" -C "$TARGET.tmp" --no-same-owner --no-same-permissions
[ -d "$TARGET.tmp/hr-assistant-$VERSION/backend" ] || die "в архиве нет hr-assistant-$VERSION/"
rm -rf "$TARGET" && mv "$TARGET.tmp/hr-assistant-$VERSION" "$TARGET" && rmdir "$TARGET.tmp"

compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$1/$COMPOSE_REL" "${@:2}"; }

PREVIOUS="$(readlink -f "$CURRENT_LINK")"
log "запуск $VERSION"
if compose "$TARGET" up -d --build --remove-orphans --wait; then
  ln -sfn "$TARGET" "$INSTALL_DIR/current.new" && mv -T "$INSTALL_DIR/current.new" "$CURRENT_LINK"
  mv "$READY" "$UPDATES_DIR/installed.json"
  # Оставить новую и предыдущую версии (для отката), остальные удалить.
  for d in "$RELEASES"/*/; do
    d="${d%/}"
    [ "$d" = "$TARGET" ] || [ "$d" = "$PREVIOUS" ] || rm -rf "$d"
  done
  log "установлена $VERSION"
else
  log "запуск $VERSION не удался, возвращаю $(basename "$PREVIOUS")"
  compose "$PREVIOUS" up -d --build --remove-orphans || true
  die "обновление до $VERSION не установлено"
fi
