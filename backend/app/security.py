"""Пароли, сессии и ограничение попыток входа."""
import hashlib
import secrets
import threading
import time
from collections import defaultdict, deque

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

_hasher = PasswordHasher()  # Argon2id с параметрами по умолчанию (RFC 9106)
# Заглушка, чтобы проверка несуществующего email занимала столько же времени.
_DUMMY_HASH = _hasher.hash("dummy-password-for-timing")

MIN_PASSWORD_LENGTH = 10


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


def password_problem(password: str) -> str | None:
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"Пароль должен быть не короче {MIN_PASSWORD_LENGTH} символов"
    if password.isdigit() or password.isalpha():
        return "Пароль должен содержать и буквы, и цифры или символы"
    return None


def new_token() -> tuple[str, str]:
    """Токен для cookie и его хэш для БД."""
    token = secrets.token_urlsafe(32)
    return token, token_hash(token)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class LoginLimiter:
    """Ограничение неудачных попыток входа по email и по IP (в памяти процесса).

    Для нескольких экземпляров API заменить на общий счётчик (Redis или таблица).
    """

    def __init__(self):
        self._fails: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def _trim(self, key: str, window: int) -> deque[float]:
        q = self._fails[key]
        now = time.monotonic()
        while q and now - q[0] > window:
            q.popleft()
        return q

    def blocked(self, keys: list[str], limit: int, window: int) -> bool:
        with self._lock:
            return any(len(self._trim(k, window)) >= limit for k in keys)

    def fail(self, keys: list[str]) -> None:
        with self._lock:
            for k in keys:
                self._fails[k].append(time.monotonic())

    def reset(self, keys: list[str]) -> None:
        with self._lock:
            for k in keys:
                self._fails.pop(k, None)


login_limiter = LoginLimiter()
