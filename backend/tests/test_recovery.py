"""«Не могу войти»: письмо, заявка владельцу, одноразовая ссылка, консоль, Windows Hello — и попытки этим злоупотребить."""
import re
import socketserver
import ssl
import threading
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app import mail, reset_access
from app.config import get_settings
from app.db import SessionLocal
from app.models import ResetLink, User
from app.security import token_hash
from app.services import recovery
from tests.conftest import PASSWORD, first, make_client
from tests.test_local_mode import local  # noqa: F401  фикстура local
from tests.test_two_factor import LOGIN, _staff, actions, phone, row, sign_in, turn_on  # noqa: F401  фикстура phone

NEW = f"Cc3-{uuid.uuid4().hex[:12]}"


@pytest.fixture(autouse=True)
def _secret_key(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", uuid.uuid4().hex)


@pytest.fixture
def mailbox(monkeypatch):
    s = get_settings()
    for name, value in (("smtp_host", "mail.hra.dev"), ("smtp_from", "hr@hra.dev"), ("public_url", "https://hr.hra.dev/")):
        monkeypatch.setattr(s, name, value)
    sent = []
    monkeypatch.setattr(mail, "deliver", lambda to, subject, text: sent.append((to, subject, text)))
    return sent


def forgot(app, email, way="owner", **extra):
    return make_client(app, register=False).post("/api/auth/forgot", json={"email": email, "way": way, **extra})


def token_in(text: str) -> str:
    return re.search(r"/#/reset/([\w-]+)", text).group(1)


def use(app, token, code="", password=NEW):
    c = make_client(app, register=False)
    return c, c.post("/api/auth/reset", json={"token": token, "new_password": password, "code": code})


def issue(admin, uid, second=False) -> str:
    r = admin.post(f"/api/users/{uid}/reset-link", json={"reset_second_step": second})
    assert r.status_code == 201, r.text
    return r.json()["token"]


# ---------- Письмо ----------

def test_mail_link_sets_new_password(app, client, mailbox):
    staff, _, email = _staff(app, client)
    assert client.get("/api/auth/config").json()["mail_reset"] is True
    assert forgot(app, f" {email.upper()} ", "email").status_code == 202
    to, _, text = mailbox[0]
    assert to == email and "https://hr.hra.dev/#/reset/" in text
    token = token_in(text)
    info = make_client(app, register=False).post("/api/auth/reset-info", json={"token": token}).json()
    assert info["email"] == email and info["second_step"] is False and "10" in info["password_rules"]
    c, r = use(app, token)
    assert r.status_code == 200 and c.get("/api/auth/me").json()["email"] == email
    assert staff.get("/api/auth/me").status_code == 401  # прежние сеансы закрыты
    assert sign_in(app, email)[1].status_code == 401 and sign_in(app, email, password=NEW)[1].status_code == 200
    assert mailbox[-1][:2] == (email, "Пароль в HR Assistant изменён")
    assert {"auth.reset_mail", "auth.password_reset"} <= set(actions(client))


def test_mail_speaks_the_language_of_the_request(app, client, mailbox):
    c = make_client(app, register=False)
    c.cookies.set("hra_lang", "en")
    c.post("/api/auth/forgot", json={"email": client.email, "way": "email"})
    assert mailbox[0][1] == "New password for HR Assistant" and not re.search("[а-яё]", mailbox[0][2])


def test_without_mail_only_request_to_owner(app, client):
    assert client.get("/api/auth/config").json()["mail_reset"] is False
    assert forgot(app, client.email, "email").status_code == 409


@pytest.mark.parametrize("missing", ["smtp_host", "smtp_from", "public_url"])
def test_incomplete_mail_settings_hide_the_option(client, mailbox, monkeypatch, missing):
    monkeypatch.setattr(get_settings(), missing, "")
    assert client.get("/api/auth/config").json()["mail_reset"] is False
    assert mail.send("a@b.ru", "s", "t") is False and mailbox == []


# ---------- Заявка владельцу ----------

def test_request_reaches_owner_who_issues_link(app, client, mailbox):
    _, uid, email = _staff(app, client)
    assert forgot(app, email).status_code == 202
    assert client.get("/api/today").json()["access_requests"] == 1
    asked = first(u for u in client.get("/api/users").json() if u["id"] == uid)
    assert asked["access_requested_at"] and asked["access_lost_second_step"] is False
    assert mailbox[0][0] == client.email and email in mailbox[0][2] and "/reset/" not in mailbox[0][2]
    forgot(app, email)
    assert len(mailbox) == 1  # повторная заявка владельцу писем не добавляет
    token = issue(client, uid)
    assert client.get("/api/today").json()["access_requests"] == 0
    assert use(app, token)[1].status_code == 200
    assert {"auth.access_request", "user.reset_link"} <= set(actions(client))


def test_owner_declines_request(app, client):
    _, uid, email = _staff(app, client)
    assert client.delete(f"/api/users/{uid}/access-request").status_code == 404
    forgot(app, email)
    assert client.delete(f"/api/users/{uid}/access-request").status_code == 204
    assert client.get("/api/today").json()["access_requests"] == 0
    assert sign_in(app, email)[1].status_code == 200


def test_staff_does_not_see_requests(app, client):
    staff, _, _ = _staff(app, client)
    _, _, other = _staff(app, client)
    forgot(app, other)
    assert staff.get("/api/today").json()["access_requests"] == 0


# ---------- Второй шаг ----------

def test_password_reset_does_not_switch_second_step_off(app, client, mailbox, phone):  # noqa: F811
    codes = turn_on(client, phone)
    forgot(app, client.email, "email", lost_second_step=True)  # просьба в письме ничего не меняет
    token = token_in(mailbox[0][2])
    assert make_client(app, register=False).post("/api/auth/reset-info", json={"token": token}).json()["second_step"] is True
    assert use(app, token)[1].status_code == 428
    c, r = use(app, token, phone.wrong())
    assert r.status_code == 401 and c.get("/api/auth/me").status_code == 401
    assert sign_in(app, client.email, phone.next())[1].status_code == 200  # пароль прежний
    c, r = use(app, token, codes[0])  # неудачи ссылку не потратили
    assert r.status_code == 200 and r.json()["two_factor"] is True


def test_owner_link_drops_second_step_only_when_asked(app, client, phone):  # noqa: F811
    staff, uid, email = _staff(app, client)
    turn_on(staff, phone)
    forgot(app, email, lost_second_step=True)
    assert first(u for u in client.get("/api/users").json() if u["id"] == uid)["access_lost_second_step"] is True
    assert use(app, issue(client, uid))[1].status_code == 428
    token = issue(client, uid, second=True)
    assert row(email).totp_enabled_at is not None  # пока ссылкой не воспользовались, защита на месте
    _, r = use(app, token)
    assert r.status_code == 200 and r.json()["two_factor"] is False and row(email).totp_secret_enc == ""


# ---------- Злоупотребления ----------

def test_answer_does_not_reveal_who_exists(app, client, mailbox):
    for way in ("email", "owner"):
        known, unknown = forgot(app, client.email, way), forgot(app, "nobody@hra.dev", way)
        assert (known.status_code, known.json()) == (unknown.status_code, unknown.json()) == (202, {"ok": True})
    assert {m[0] for m in mailbox} == {client.email}


def test_link_works_once_and_expires(app, client):
    _, uid, _ = _staff(app, client)
    token = issue(client, uid)
    assert use(app, token)[1].status_code == 200
    assert use(app, token)[1].status_code == 404
    token = issue(client, uid)
    with SessionLocal() as db:
        db.execute(update(ResetLink).where(ResetLink.id == token_hash(token))
                   .values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
        db.commit()
    assert use(app, token)[1].status_code == 404
    assert use(app, "x" * 43)[1].status_code == 404


def test_one_link_in_parallel_requests_works_once(app, client):
    _, uid, _ = _staff(app, client)
    token, barrier, got = issue(client, uid), threading.Barrier(4), []
    clients = [make_client(app, register=False) for _ in range(4)]

    def go(c):
        barrier.wait()
        got.append(c.post("/api/auth/reset", json={"token": token, "new_password": NEW}).status_code)

    threads = [threading.Thread(target=go, args=(c,)) for c in clients]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(got) == [200, 404, 404, 404]


def test_token_is_stored_only_as_hash(app, client):
    _, uid, _ = _staff(app, client)
    token = issue(client, uid)
    with SessionLocal() as db:
        link = db.scalar(select(ResetLink).where(ResetLink.user_id == uid))
        assert link.id == token_hash(token) and token not in str(vars(link))
    assert token not in client.get("/api/audit").text + client.get("/api/users").text


def test_new_link_cancels_old_but_stranger_cannot_cancel_owners_link(app, client, mailbox):
    _, uid, email = _staff(app, client)
    old, good = issue(client, uid), issue(client, uid)
    assert use(app, old)[1].status_code == 404
    forgot(app, email, "email")  # письмо может запросить кто угодно
    assert use(app, good)[1].status_code == 200
    assert use(app, token_in(mailbox[0][2]))[1].status_code == 404  # пароль уже сменён: письмо больше не нужно


def test_changing_password_cancels_links(app, client, mailbox):
    forgot(app, client.email, "email")
    r = client.post("/api/auth/password", json={"current_password": PASSWORD, "new_password": NEW})
    assert r.status_code == 204
    assert use(app, token_in(mailbox[0][2]), password=f"Dd4-{uuid.uuid4().hex[:12]}")[1].status_code == 404


def test_disabled_person_gets_nothing(app, client, mailbox):
    _, uid, email = _staff(app, client)
    token = issue(client, uid)
    client.patch(f"/api/users/{uid}", json={"is_active": False})
    assert use(app, token)[1].status_code == 404
    forgot(app, email, "email")
    forgot(app, email)
    assert mailbox == [] and client.get("/api/today").json()["access_requests"] == 0
    assert client.post(f"/api/users/{uid}/reset-link", json={}).status_code == 409


def test_mailbox_cannot_be_flooded(app, client, mailbox):
    assert {forgot(app, client.email, "email").status_code for _ in range(6)} == {202}
    assert len(mailbox) == 3


def test_requests_from_one_address_are_limited(app, mailbox):
    got = [forgot(app, f"u{i}@hra.dev").status_code for i in range(21)]
    assert got[:20] == [202] * 20 and got[20] == 429


def test_host_header_does_not_change_the_link(app, client, mailbox):
    make_client(app, register=False).post("/api/auth/forgot", json={"email": client.email, "way": "email"},
                                          headers={"Host": "evil.example", "X-Forwarded-Host": "evil.example"})
    assert "evil" not in mailbox[0][2] and "https://hr.hra.dev/#/reset/" in mailbox[0][2]


def test_weak_password_keeps_the_link(app, client):
    _, uid, _ = _staff(app, client)
    token = issue(client, uid)
    assert use(app, token, password="короткий")[1].status_code == 422
    assert use(app, token)[1].status_code == 200


def test_owner_cannot_issue_link_for_self_or_foreign(app, client, new_client):
    me = client.get("/api/auth/me").json()["id"]
    assert client.post(f"/api/users/{me}/reset-link", json={}).status_code == 400
    assert new_client(org="Чужая").post(f"/api/users/{me}/reset-link", json={}).status_code == 404


def test_closed_on_a_single_computer(local):  # noqa: F811
    assert local.get("/api/auth/config").json()["mail_reset"] is False
    assert local.post("/api/auth/forgot", json={"email": "maks", "way": "owner"}).status_code == 404
    for url in ("reset-info", "reset"):
        assert local.post(f"/api/auth/{url}", json={"token": "x", "new_password": NEW}).status_code == 404


# ---------- Консоль сервера ----------

def test_console_returns_access_to_the_only_owner(app, client, phone, capsys, mailbox):  # noqa: F811
    turn_on(client, phone)
    reset_access.main([client.email.upper(), "--second-step"])
    c, r = use(app, token_in(capsys.readouterr().out))
    assert r.status_code == 200 and r.json()["two_factor"] is False
    assert any(e["action"] == "user.reset_link" and e["details"]["console"] for e in c.get("/api/audit").json())


def test_console_explains_refusals(app, client, monkeypatch):
    _, uid, email = _staff(app, client)
    with pytest.raises(SystemExit, match="Такого пользователя нет"):
        reset_access.main(["nobody@hra.dev"])
    client.patch(f"/api/users/{uid}", json={"is_active": False})
    with pytest.raises(SystemExit, match="отключён"):
        reset_access.main([email])
    monkeypatch.setattr(get_settings(), "local_mode", True)
    with pytest.raises(SystemExit, match="только на сервере"):
        reset_access.main([email])


# ---------- Отправка ----------

class _Smtp(socketserver.StreamRequestHandler):
    """Почтовый сервер на несколько команд: письмо проходит настоящее соединение."""

    def handle(self):
        self.wfile.write(b"220 test\r\n")
        while line := self.rfile.readline():
            word = line.split()[0].upper()
            if word == b"DATA":
                self.wfile.write(b"354 go\r\n")
                while (part := self.rfile.readline()) != b".\r\n":
                    self.server.got.append(part)
            self.wfile.write(b"221 bye\r\n" if word == b"QUIT" else b"250 ok\r\n")


def test_letter_goes_through_a_real_connection(monkeypatch):
    from email import message_from_bytes, policy

    with socketserver.TCPServer(("127.0.0.1", 0), _Smtp) as server:
        server.got = []
        threading.Thread(target=server.serve_forever, daemon=True).start()
        for name, value in (("smtp_host", "127.0.0.1"), ("smtp_port", server.server_address[1]), ("smtp_security", "none"),
                            ("smtp_from", "hr@hra.dev"), ("public_url", "http://hr.local")):
            monkeypatch.setattr(get_settings(), name, value)
        assert mail.send("anna@hra.dev", "Новый пароль", "Ссылка: http://hr.local/#/reset/x") is True
        server.shutdown()
    msg = message_from_bytes(b"".join(server.got), policy=policy.default)
    assert (msg["To"], msg["From"], msg["Subject"]) == ("anna@hra.dev", "hr@hra.dev", "Новый пароль")
    assert msg.get_content().strip() == "Ссылка: http://hr.local/#/reset/x"


@pytest.mark.parametrize("security", ["ssl", "starttls"])
def test_mail_password_goes_only_over_encryption(monkeypatch, security):
    steps = []

    def seen(context):
        checked = context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
        return "encrypted" if checked else "unchecked"

    class Fake:
        def __init__(self, *_a, context=None, **_k):
            steps.append(seen(context) if context else "plain")

        __enter__ = lambda self: self  # noqa: E731

        def __exit__(self, *_a):
            return None

        @staticmethod
        def starttls(context):
            steps.append(seen(context))

        @staticmethod
        def login(*_a):
            steps.append("login")

        @staticmethod
        def send_message(_m):
            steps.append("send")

    monkeypatch.setattr(mail.smtplib, "SMTP", Fake)
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", Fake)
    for name, value in (("smtp_host", "m"), ("smtp_user", "hr@hra.dev"), ("smtp_password", "p"), ("smtp_security", security),
                        ("public_url", "https://hr")):
        monkeypatch.setattr(get_settings(), name, value)
    assert mail.send("a@b.ru", "s", "t") is True
    assert steps[steps.index("encrypted"):] == ["encrypted", "login", "send"]


def test_broken_mail_is_logged_without_address(mailbox, monkeypatch, caplog):
    def fail(*_a):
        raise OSError("connection to anna@hra.dev refused")

    monkeypatch.setattr(mail, "deliver", fail)
    assert mail.send("anna@hra.dev", "s", "t") is False
    assert "письмо не отправлено: OSError" in caplog.text and "anna" not in caplog.text


# ---------- Windows Hello: программа на этом компьютере ----------

START = {"X-Local-Token": "t" * 43}


def _owner(c, app_phone=None):
    """Настроенная учётная запись программы; с вторым шагом, если нужен. Возвращает старый код восстановления."""
    c.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    r = c.post("/api/auth/local/setup", json={"login": "anna", "name": "Анна", "password": PASSWORD})
    assert r.status_code == 200, r.text
    backup = turn_on(c, app_phone) if app_phone else []
    c.post("/api/auth/logout")
    return r.json()["recovery_code"], backup


def hello(c) -> str:
    r = c.post("/api/auth/local/hello", headers=START)
    assert r.status_code == 200, r.text
    return r.json()["token"]


def local_reset(c, token, **extra):
    return c.post("/api/auth/local/reset", json={"token": token, "new_password": NEW, **extra})


def test_hello_shows_login_and_sets_new_password(local):  # noqa: F811
    old_code, _ = _owner(local)
    token = hello(local)
    info = local.post("/api/auth/reset-info", json={"token": token}).json()
    assert info["email"] == "anna" and info["second_step"] is False
    assert local_reset(local, token, new_password="short").status_code == 422
    r = local_reset(local, token)
    assert r.status_code == 200, r.text
    assert r.json()["user"]["email"] == "anna" and r.json()["recovery_code"] != old_code
    assert local.get("/api/auth/me").status_code == 200
    local.post("/api/auth/logout")
    assert local.post("/api/auth/login", json={"email": "anna", "password": PASSWORD}).status_code == 401
    # Прежний код восстановления потерян вместе с паролем и больше не действует.
    recover = {"login": "anna", "recovery_code": old_code, "new_password": PASSWORD}
    assert local.post("/api/auth/recover", json=recover).status_code == 401
    assert local.post("/api/auth/login", json={"email": "anna", "password": NEW}).status_code == 200
    # Разрешение одноразовое.
    assert local_reset(local, token).status_code == 404


def test_hello_keeps_second_step_unless_asked(local, phone):  # noqa: F811
    _, backup = _owner(local, phone)
    token = hello(local)
    assert local.post("/api/auth/reset-info", json={"token": token}).json()["second_step"] is True
    assert local_reset(local, token).status_code == 428
    r = local_reset(local, token, code=backup[0])
    assert r.status_code == 200 and r.json()["user"]["two_factor"] is True
    local.post("/api/auth/logout")
    r = local_reset(local, hello(local), drop_second_step=True)
    assert r.status_code == 200 and r.json()["user"]["two_factor"] is False
    local.post("/api/auth/logout")
    assert local.post("/api/auth/login", json={"email": "anna", "password": NEW}).status_code == 200


def test_hello_grant_is_only_for_the_program(local):  # noqa: F811
    assert local.post("/api/auth/local/hello", headers=START).status_code == 409  # ещё не настроена
    _owner(local)
    for headers in ({}, {"X-Local-Token": ""}, {"X-Local-Token": "t" * 42}, {"X-Local-Token": "ы"}):
        sent = {k: v.encode() for k, v in headers.items()}
        assert local.post("/api/auth/local/hello", headers=sent).status_code == 404
    old = hello(local)
    hello(local)
    assert local_reset(local, old).status_code == 404  # действует только последнее
    with SessionLocal() as db:
        db.execute(update(ResetLink).values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
        db.commit()
    assert local_reset(local, old).status_code == 404


def test_hello_and_server_links_do_not_mix(app, client, local, monkeypatch):  # noqa: F811
    _owner(local)
    token = hello(local)
    assert use(app, token)[1].status_code == 404  # серверный адрес в программе закрыт
    monkeypatch.setattr(get_settings(), "local_mode", False)
    c = make_client(app, register=False)
    assert c.post("/api/auth/reset-info", json={"token": token}).status_code == 404
    assert use(app, token)[1].status_code == 404
    assert c.post("/api/auth/local/hello", headers=START).status_code == 404
    assert local_reset(c, token).status_code == 404
    link = issue(client, _staff(app, client)[1])
    monkeypatch.setattr(get_settings(), "local_mode", True)
    assert local_reset(c, link).status_code == 404


def test_recovery_code_cancels_hello_grant(local):  # noqa: F811
    code, _ = _owner(local)
    token = hello(local)
    r = local.post("/api/auth/recover", json={"login": "anna", "recovery_code": code, "new_password": PASSWORD})
    assert r.status_code == 200, r.text
    assert local_reset(local, token).status_code == 404


def test_links_made_at_once_leave_one_working(app, client):
    _, uid, _ = _staff(app, client)
    barrier, tokens = threading.Barrier(4), []

    def go():
        with SessionLocal() as db:
            barrier.wait()
            token, _ = recovery.create_link(db, db.get(User, uid), "owner")
            db.commit()
            tokens.append(token)

    threads = [threading.Thread(target=go) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    with SessionLocal() as db:
        assert len(tokens) == 4 and sum(recovery.find_link(db, t) is not None for t in tokens) == 1
