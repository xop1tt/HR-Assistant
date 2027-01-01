"""Письма сервера: ссылка для нового пароля и сообщения о восстановлении доступа.

Почта необязательна. Без HRA_SMTP_HOST и HRA_PUBLIC_URL писем нет, и интерфейс предлагает только заявку владельцу.
Проверить настройки: python -m app.mail адрес@company.ru
"""
import logging
import smtplib
import ssl
import sys
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

from .config import Settings, get_settings
from .i18n import tr

log = logging.getLogger(__name__)
TIMEOUT = 20


def public_url() -> str:
    url = get_settings().public_url.strip().rstrip("/")
    return url if url.startswith(("https://", "http://")) else ""


def sender() -> str:
    s = get_settings()
    return (s.smtp_from or s.smtp_user).strip()


def available() -> bool:
    return bool(get_settings().smtp_host.strip() and "@" in sender() and public_url())


def _tls() -> ssl.SSLContext:
    """Сертификат почтового сервера и его имя проверяются всегда: настройки, чтобы это выключить, нет."""
    context = ssl.create_default_context()
    context.check_hostname = True
    context.verify_mode = ssl.CERT_REQUIRED
    return context


def _connect(s: Settings) -> smtplib.SMTP:
    host = s.smtp_host.strip()
    if s.smtp_security == "ssl":
        return smtplib.SMTP_SSL(host, s.smtp_port, timeout=TIMEOUT, context=_tls())
    server = smtplib.SMTP(host, s.smtp_port, timeout=TIMEOUT)
    if s.smtp_security == "starttls":
        # Сервер не предложил шифрование — исключение: пароль от почты открытым текстом не уйдёт.
        server.starttls(context=_tls())
    return server


def deliver(to: str, subject: str, text: str) -> None:
    s = get_settings()
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = sender(), to, subject
    msg["Date"], msg["Message-ID"] = formatdate(localtime=False), make_msgid(domain="hr-assistant.local")
    msg["Auto-Submitted"] = "auto-generated"  # автоответчики на такое письмо не отвечают
    msg.set_content(text)
    with _connect(s) as server:
        if s.smtp_user:
            server.login(s.smtp_user, s.smtp_password)
        server.send_message(msg)


def send(to: str, subject: str, text: str) -> bool:
    """Отправить письмо из фоновой задачи. Сбой почты виден в журнале сервера, но без адреса и текста письма."""
    if not available():
        return False
    try:  # ошибки smtplib — тоже OSError
        deliver(to, subject, text)
    except (OSError, ValueError) as exc:
        log.warning("письмо не отправлено: %s", type(exc).__name__)
        return False
    return True


if __name__ == "__main__":
    if len(sys.argv) != 2 or "@" not in sys.argv[1]:
        sys.exit("python -m app.mail адрес@company.ru")
    if not available():
        sys.exit("Почта не настроена: нужны HRA_SMTP_HOST, HRA_SMTP_FROM и HRA_PUBLIC_URL")
    deliver(sys.argv[1], tr("Проверка почты HR Assistant"), tr("Почта сервера HR Assistant работает."))
    print("Письмо отправлено")
