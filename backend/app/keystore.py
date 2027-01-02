"""Шифрование секретов в базе (Fernet: AES-128-CBC + HMAC-SHA256): ключи API провайдеров ИИ и площадок,
ключи двухфакторного входа.

Ключ шифрования выводится из HRA_SECRET_KEY. Если переменную сменить,
сохранённые ключи перестанут расшифровываться, и их нужно ввести заново.
"""
import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings


class SecretError(Exception):
    pass


# Заглушка из deploy/.env.example: с ней ключи не сохраняем, иначе их расшифрует любой, кто видел пример.
PLACEHOLDERS = {"", "change-me"}


def _secret() -> str:
    s = get_settings().secret_key.strip()
    return "" if s in PLACEHOLDERS else s


def available() -> bool:
    return bool(_secret())


# Назначение секрета входит в ключ шифрования: строку из одной таблицы нельзя выдать за секрет из другой.
AI_KEYS = "hra-ai-keys"
TOTP = "hra-totp"


def _fernet(purpose: str) -> Fernet:
    secret = _secret()
    if not secret:
        raise SecretError("На сервере не задан HRA_SECRET_KEY: ключи API сохранить нельзя")
    key = base64.urlsafe_b64encode(hashlib.sha256(f"{purpose}:{secret}".encode()).digest())
    return Fernet(key)


def encrypt(value: str, purpose: str = AI_KEYS) -> str:
    return _fernet(purpose).encrypt(value.encode()).decode()


def decrypt(token: str, purpose: str = AI_KEYS) -> str:
    try:
        return _fernet(purpose).decrypt(token.encode()).decode()
    except InvalidToken as exc:
        raise SecretError("Ключ API не расшифровывается: возможно, сменился HRA_SECRET_KEY") from exc
