"""Защита от SSRF: запросы на адреса, которые вводят пользователи (провайдеры ИИ организации),
не должны уходить во внутреннюю сеть сервера.

Проверки только по тексту адреса мало: «https://2130706433/», «https://0x7f.1/» и любое доменное
имя с A-записью 127.0.0.1 или 169.254.169.254 выглядят как публичные. Поэтому имя хоста
разрешается в IP-адреса, и каждый адрес должен быть публичным (ipaddress.is_global).

Проверка выполняется при сохранении адреса и ещё раз перед каждым запросом: запись DNS могла
смениться после сохранения. Окно между этой проверкой и соединением httpx остаётся
(DNS rebinding с нулевым TTL) — полностью его закрывает только исходящий прокси или
межсетевой экран сервера (wiki, «Аудит безопасности»).
"""
import ipaddress
import re
import socket
from urllib.parse import urlparse

# Сокращённые и числовые записи IPv4 («2130706433», «0x7f.1», «127.1»): ipaddress их не понимает,
# а getaddrinfo превращает в адрес. Настоящим провайдерам такая запись не нужна — отклоняем без DNS.
_NUMERIC_HOST = re.compile(r"^(0x[0-9a-f]*|[0-9]+)(\.(0x[0-9a-f]*|[0-9]+)){0,3}$")
BLOCKED_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp")


class PrivateAddressError(ValueError):
    """Адрес ведёт во внутреннюю сеть. Текст показывается пользователю."""


def _bad_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address):
        # ::ffff:127.0.0.1, 64:ff9b::7f00:1 (NAT64) и 2002:7f00:1:: (6to4) прячут IPv4 внутри IPv6.
        inner = ip.ipv4_mapped or ip.sixtofour
        if inner is None and ip in ipaddress.IPv6Network("64:ff9b::/96"):
            inner = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        if inner is not None and _bad_ip(inner):
            return True
    return not ip.is_global or ip.is_multicast


def resolve(host: str, port: int | None = None) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    """IP-адреса хоста, как их увидит соединение. socket.gaierror — имя не разрешается."""
    infos = socket.getaddrinfo(host, port or 443, type=socket.SOCK_STREAM)
    out = []
    for info in infos:
        addr = str(info[4][0]).split("%", 1)[0]  # fe80::1%eth0
        out.append(ipaddress.ip_address(addr))
    return out


def check_public_url(url: str, *, resolve_dns: bool = True) -> None:
    """Бросает PrivateAddressError, если адрес ведёт во внутреннюю сеть.

    Если имя не разрешается (нет DNS, опечатка), адрес не отклоняется: запрос всё равно
    не дойдёт, а при следующем запросе проверка повторится."""
    u = urlparse(url.strip())
    host = (u.hostname or "").lower().rstrip(".")
    if not host:
        raise PrivateAddressError("В адресе нет имени сервера")
    if host == "localhost" or host.endswith(BLOCKED_SUFFIXES):
        raise PrivateAddressError("Внутренние адреса запрещены настройками сервера")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        if _bad_ip(literal):
            raise PrivateAddressError("Внутренние адреса запрещены настройками сервера")
        return
    if _NUMERIC_HOST.match(host):
        raise PrivateAddressError("Укажите адрес по имени сервера или полный IP-адрес")
    if not resolve_dns:
        return
    try:
        addrs = resolve(host, u.port)
    except (socket.gaierror, UnicodeError, OSError):
        return
    if any(_bad_ip(a) for a in addrs):
        raise PrivateAddressError("Адрес ведёт во внутреннюю сеть сервера: это запрещено настройками сервера")
