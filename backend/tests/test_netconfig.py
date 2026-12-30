import ssl

import truststore

from app import netconfig
from app.config import get_settings


def test_system_certificates_off_by_default(monkeypatch):
    monkeypatch.setitem(netconfig._state, "applied", False)
    assert get_settings().system_certificates is False
    assert netconfig.use_system_certificates() is False
    assert ssl.SSLContext is not truststore.SSLContext


def test_system_certificates_injects_truststore(monkeypatch):
    monkeypatch.setitem(netconfig._state, "applied", False)
    monkeypatch.setattr(get_settings(), "system_certificates", True)
    try:
        assert netconfig.use_system_certificates() is True
        assert ssl.SSLContext is truststore.SSLContext
        assert netconfig.use_system_certificates() is True  # повторный вызов ничего не ломает
    finally:
        truststore.extract_from_ssl()
    assert ssl.SSLContext is not truststore.SSLContext
