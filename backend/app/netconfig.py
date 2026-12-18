"""Сеть компании: доверять корневым сертификатам операционной системы.

Python по умолчанию берёт свой набор корневых сертификатов (certifi), а не системный. Если компания
проверяет HTTPS через свой прокси и подменяет сертификаты, её корневой сертификат есть в системном
хранилище (его раздаёт групповая политика), но не в certifi: запросы к провайдерам ИИ и площадкам
с резюме тогда падают с ошибкой сертификата. С HRA_SYSTEM_CERTIFICATES=true (в локальном движке
настольной программы включено всегда) проверка идёт по системному хранилищу: Windows, Keychain
в macOS, /etc/ssl в Linux. Отдельные файлы HRA_AI_CA_BUNDLE и HRA_SOURCES_CA_BUNDLE продолжают работать.
"""
import logging

from .config import get_settings

log = logging.getLogger(__name__)
_applied = False


def use_system_certificates() -> bool:
    """Включить проверку сертификатов по системному хранилищу, если это задано настройкой. Идемпотентно."""
    global _applied
    if _applied or not get_settings().system_certificates:
        return _applied
    try:
        import truststore
    except ImportError:  # pragma: no cover — пакет есть в requirements.txt
        log.warning("truststore не установлен: используются сертификаты certifi")
        return False
    truststore.inject_into_ssl()
    _applied = True
    log.info("Проверка HTTPS по системному хранилищу сертификатов")
    return True
