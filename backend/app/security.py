"""Пароли, сессии и ограничение попыток входа."""
import hashlib
import re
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


# Политика безопасности организации (Organization.security). Пустое значение = эти значения.
SECURITY_DEFAULTS: dict[str, int] = {
    "idle_minutes": 0,            # выход при бездействии; 0 — не выходить (сессия всё равно живёт session_ttl_hours)
    "password_min_length": MIN_PASSWORD_LENGTH,
    "password_classes": 2,        # сколько разных групп символов: строчные, прописные, цифры, прочие  # nosec B105
    "password_max_age_days": 0,   # срок действия пароля; 0 — без срока  # nosec B105
}
SECURITY_LIMITS: dict[str, tuple[int, int]] = {
    "idle_minutes": (5, 720),
    "password_min_length": (MIN_PASSWORD_LENGTH, 64),
    "password_classes": (2, 4),
    "password_max_age_days": (30, 730),
}
# Поля, где 0 означает «выключено» и допустимо вне диапазона.
SECURITY_ZERO_OFF = {"idle_minutes", "password_max_age_days"}


def security_policy(raw: dict | None) -> dict[str, int]:
    """Политика организации с подставленными значениями по умолчанию; мусор в БД не ломает вход."""
    out = dict(SECURITY_DEFAULTS)
    for k, (lo, hi) in SECURITY_LIMITS.items():
        v = (raw or {}).get(k)
        if isinstance(v, int) and not isinstance(v, bool) and (lo <= v <= hi or (v == 0 and k in SECURITY_ZERO_OFF)):
            out[k] = v
    return out


# Самостоятельная регистрация сотрудников (тоже в Organization.security).
# off — только приглашения и учётные записи от администратора; approval — заявка ждёт одобрения;
# open — сотрудник с рабочим адресом входит сразу. Роль у таких сотрудников всегда «рекрутер».
SIGNUP_MODES = ("off", "approval", "open")
SIGNUP_DOMAINS_MAX = 20
_DOMAIN_RE = re.compile(r"^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$")


def normalize_domain(value: str) -> str | None:
    d = value.strip().lower().lstrip("@").rstrip(".")
    try:
        d = d.encode("idna").decode("ascii")
    except UnicodeError:
        return None
    return d if _DOMAIN_RE.match(d) else None


def signup_policy(raw: dict | None) -> dict:
    """Режим регистрации и разрешённые домены почты; мусор в БД не включает регистрацию."""
    mode = (raw or {}).get("signup_mode")
    domains = (raw or {}).get("signup_domains")
    clean = []
    if isinstance(domains, list):
        for d in domains[:SIGNUP_DOMAINS_MAX]:
            n = normalize_domain(d) if isinstance(d, str) else None
            if n and n not in clean:
                clean.append(n)
    return {"signup_mode": mode if mode in SIGNUP_MODES else "off", "signup_domains": clean}


def _classes(password: str) -> int:
    return sum((any(ch.islower() for ch in password), any(ch.isupper() for ch in password),
                any(ch.isdigit() for ch in password), any(not ch.isalnum() for ch in password)))


def password_rules(policy: dict | None = None) -> str:
    p = security_policy(policy)
    text = f"не короче {p['password_min_length']} символов, буквы и цифры или символы"
    if p["password_classes"] > 2:
        text += f"; минимум {p['password_classes']} группы из четырёх: строчные, прописные буквы, цифры, прочие символы"
    return text


def password_problem(password: str, policy: dict | None = None) -> str | None:
    p = security_policy(policy)
    if len(password) < p["password_min_length"]:
        return f"Пароль должен быть не короче {p['password_min_length']} символов"
    if password.isdigit() or password.isalpha():
        return "Пароль должен содержать и буквы, и цифры или символы"
    if _classes(password) < p["password_classes"]:
        return (f"В пароле нужны символы минимум из {p['password_classes']} групп: "
                "строчные буквы, прописные буквы, цифры, прочие символы")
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

    def attempt(self, limits: list[tuple[str, int, int]]) -> bool:
        """Занять попытку до проверки: (ключ, предел, окно). False — предел исчерпан, проверять нельзя.
        Проверка и учёт под одной блокировкой, поэтому пачка одновременных запросов предел не превысит."""
        with self._lock:
            if any(len(self._trim(k, window)) >= limit for k, limit, window in limits):
                return False
            for k, _, _ in limits:
                self._fails[k].append(time.monotonic())
            return True

    def forgive(self, key: str) -> None:
        """Попытка оказалась удачной: убрать её из счётчика, не трогая прежние ошибки."""
        with self._lock:
            if self._fails.get(key):
                self._fails[key].pop()

    def reset(self, keys: list[str]) -> None:
        with self._lock:
            for k in keys:
                self._fails.pop(k, None)

    def clear(self) -> None:
        with self._lock:
            self._fails.clear()


login_limiter = LoginLimiter()
