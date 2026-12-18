"""Шифрование API-ключей провайдеров ИИ (Fernet: AES-128-CBC + HMAC-SHA256).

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


def _fernet() -> Fernet:
    secret = _secret()
    if not secret:
        raise SecretError("На сервере не задан HRA_SECRET_KEY: ключи API сохранить нельзя")
    key = base64.urlsafe_b64encode(hashlib.sha256(b"hra-ai-keys:" + secret.encode()).digest())
    return Fernet(key)


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken as exc:
        raise SecretError("Ключ API не расшифровывается: возможно, сменился HRA_SECRET_KEY") from exc
