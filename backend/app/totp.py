"""Второй шаг входа: одноразовые коды по времени (TOTP, RFC 6238) и резервные коды.

Параметры — те, что понимают все приложения: Google и Microsoft Authenticator, «Пароли» Apple, 1Password, Яндекс Ключ.
SHA-1, 6 цифр, 30 секунд. Другие значения часть приложений молча игнорирует и показывает неверные коды.
Здесь только вычисления; попытки, журнал и запись в базу — в api/second_factor.py.
"""
import base64
import hmac
import re
import secrets
import struct
import time
from urllib.parse import quote

from argon2.low_level import Type, hash_secret_raw

ISSUER = "HR Assistant"
STEP_SECONDS = 30
# Часы телефона и сервера могут немного расходиться: подходит код соседнего интервала.
DRIFT_STEPS = 1
_CODE = re.compile(r"[0-9]{6}")


def new_secret() -> str:
    """160 бит, как советует RFC 4226; base32 без «=» — в таком виде ключ вводят руками."""
    return base64.b32encode(secrets.token_bytes(20)).decode()


def code_at(secret: str, step: int) -> str:
    # SHA-1 здесь внутри HMAC и задан стандартом: стойкость к коллизиям для этого не нужна.
    digest = hmac.digest(base64.b32decode(secret), struct.pack(">Q", step), "sha1")
    offset = digest[-1] & 0x0F
    return f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def current_step() -> int:
    return int(time.time()) // STEP_SECONDS


def is_app_code(code: str) -> bool:
    return _CODE.fullmatch(code) is not None


def match_step(secret: str, code: str, after: int = -1) -> int | None:
    """Номер интервала, которому соответствует код, или None. Интервалы до after включительно уже использованы:
    подсмотренный код второй раз не сработает."""
    now = current_step()
    found = None
    for step in range(now - DRIFT_STEPS, now + DRIFT_STEPS + 1):
        if hmac.compare_digest(code_at(secret, step).encode(), code.encode()) and step > after:
            found = step
    return found


def uri(secret: str, account: str) -> str:
    """Адрес для QR-кода. В приложении запись будет называться «HR Assistant: почта или логин»."""
    return (f"otpauth://totp/{quote(ISSUER)}:{quote(account, safe='')}?secret={secret}&issuer={quote(ISSUER)}"
            f"&algorithm=SHA1&digits=6&period={STEP_SECONDS}")


def qr_image(text: str) -> str:
    """QR-код картинкой data:. Рисуем сами: сторонний сервис картинок узнал бы ключ."""
    import segno

    # Белое поле вокруг и белый фон нужны и в тёмной теме: иначе часть камер код не читает.
    return segno.make(text, error="m", micro=False).svg_data_uri(scale=4, border=4, dark="#000", light="#fff")


# ---------- Резервные коды ----------
# По 10 знаков без похожих (0/O, 1/I/L), около 50 бит случайности. В базе — только Argon2id; соль одна на набор,
# чтобы проверка стоила одно вычисление, а не десять.
BACKUP_COUNT = 10
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
BACKUP_LENGTH = 10


def normalize(code: str) -> str:
    return re.sub(r"[\s-]", "", code).upper()


def _digest(code: str, salt: str) -> str:
    return hash_secret_raw(code.encode(), bytes.fromhex(salt), time_cost=3, memory_cost=65536, parallelism=4,
                           hash_len=32, type=Type.ID).hex()


def new_backup_codes() -> tuple[list[str], str]:
    """Коды для человека и строка для базы: «соль:хэш,хэш,…»."""
    salt = secrets.token_hex(16)
    codes = ["".join(secrets.choice(_ALPHABET) for _ in range(BACKUP_LENGTH)) for _ in range(BACKUP_COUNT)]
    return [f"{c[:5]}-{c[5:]}" for c in codes], f"{salt}:{','.join(_digest(c, salt) for c in codes)}"


def backup_left(stored: str) -> int:
    return len([x for x in stored.partition(":")[2].split(",") if x])


def spend_backup_code(stored: str, code: str) -> str | None:
    """Строка для базы без использованного кода или None, если код не подошёл."""
    salt, _, rest = stored.partition(":")
    hashes = [x for x in rest.split(",") if x]
    if not hashes or len(code) != BACKUP_LENGTH or not code.isascii():
        return None
    digest = _digest(code, salt)
    left = [x for x in hashes if not hmac.compare_digest(x, digest)]
    return f"{salt}:{','.join(left)}" if len(left) < len(hashes) else None
