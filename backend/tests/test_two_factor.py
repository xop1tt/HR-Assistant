"""Двухфакторный вход: стандарт TOTP, включение, вход, резервные коды и попытки его обойти."""
import base64
import re
import threading
import uuid

import pytest
from sqlalchemy import func, select

from app import keystore, totp
from app.api import second_factor
from app.config import get_settings
from app.db import SessionLocal
from app.models import AuditEvent, AuthSession, User
from tests.conftest import PASSWORD, first, make_client
from tests.test_local_mode import TOKEN, _setup, local  # noqa: F401  фикстура local

LOGIN = "/api/auth/login"
# Новые при каждом запуске, как PASSWORD.
NEW, WRONG = f"Bb2-{uuid.uuid4().hex[:12]}", f"Cc3-{uuid.uuid4().hex[:12]}"


@pytest.fixture(autouse=True)
def _secret_key(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", uuid.uuid4().hex)


class Phone:
    """Приложение-аутентификатор и часы сервера: тест сам двигает время, коды не повторяются."""

    def __init__(self, monkeypatch):
        self.step, self.secret = 1_000_000, ""
        monkeypatch.setattr(totp, "current_step", lambda: self.step)

    def scan(self, uri: str):
        self.secret = re.search(r"secret=(\w+)", uri).group(1)

    def code(self, shift: int = 0) -> str:
        return totp.code_at(self.secret, self.step + shift)

    def next(self) -> str:
        self.step += 1
        return self.code()

    def wrong(self) -> str:
        near = {self.code(i) for i in range(-1, 2)}
        return first(x for x in ("000000", "111111", "222222", "333333") if x not in near)


@pytest.fixture
def phone(monkeypatch):
    return Phone(monkeypatch)


def turn_on(client, phone, password=PASSWORD, code="") -> list[str]:
    r = client.post("/api/auth/2fa/setup", json={"password": password, "code": code})
    assert r.status_code == 200, r.text
    phone.scan(r.json()["uri"])
    r = client.post("/api/auth/2fa/enable", json={"code": phone.next()})
    assert r.status_code == 200, r.text
    return r.json()["backup_codes"]


def sign_in(app, email, code="", password=PASSWORD):
    c = make_client(app, register=False)
    return c, c.post(LOGIN, json={"email": email, "password": password, "code": code})


def parallel(app, n: int, email, code) -> list[int]:
    """Один и тот же вход сразу из нескольких мест."""
    barrier, got = threading.Barrier(n), []
    clients = [make_client(app, register=False) for _ in range(n)]

    def go(c):
        barrier.wait()
        got.append(c.post(LOGIN, json={"email": email, "password": PASSWORD, "code": code}).status_code)

    threads = [threading.Thread(target=go, args=(c,)) for c in clients]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return got


def row(email) -> User:
    with SessionLocal() as db:
        return db.scalar(select(User).where(User.email == email))


def actions(client) -> list[str]:
    return [e["action"] for e in client.get("/api/audit").json()]


# ---------- Стандарт ----------

def test_codes_match_rfc_6238():
    """Контрольные значения из RFC 6238, приложение B: если они сходятся, сойдётся любое приложение."""
    secret = base64.b32encode(b"1234567890" * 2).decode()
    for seconds, code in ((59, "287082"), (1111111109, "081804"), (1234567890, "005924"), (20000000000, "353130")):
        assert totp.code_at(secret, seconds // 30) == code


def test_uri_is_understood_by_apps():
    uri = totp.uri("ABC", "анна+hr@ромашка.рф")
    assert uri.startswith("otpauth://totp/HR%20Assistant:%D0%B0") and "%2Bhr%40" in uri
    assert uri.endswith("?secret=ABC&issuer=HR%20Assistant&algorithm=SHA1&digits=6&period=30")
    assert totp.qr_image(uri).startswith("data:image/svg+xml")


def test_secret_and_backup_codes_are_random_and_long_enough():
    assert len({totp.new_secret() for _ in range(20)}) == 20 and len(totp.new_secret()) == 32
    codes, stored = totp.new_backup_codes()
    assert len(set(codes)) == 10 and all(re.fullmatch(r"[A-Z2-9]{5}-[A-Z2-9]{5}", c) for c in codes)
    assert not any(totp.normalize(c) in stored or c in stored for c in codes)


# ---------- Обычная жизнь ----------

def test_enable_then_login_needs_code(app, client, phone):
    assert client.get("/api/auth/2fa").json() == {"enabled": False, "enabled_at": None, "backup_codes_left": 0,
                                                  "available": True}
    codes = turn_on(client, phone)
    state = client.get("/api/auth/2fa").json()
    assert state["enabled"] and state["backup_codes_left"] == len(codes) == 10
    assert client.get("/api/auth/me").json()["two_factor"] is True

    c, r = sign_in(app, client.email)
    assert r.status_code == second_factor.CODE_REQUIRED and "set-cookie" not in r.headers
    assert c.get("/api/auth/me").status_code == 401
    c, r = sign_in(app, client.email, f" {phone.next()[:3]} {phone.code()[3:]} ")
    assert r.status_code == 200 and c.get("/api/auth/me").status_code == 200
    assert "auth.2fa_enable" in actions(client)


def test_backup_code_works_once_in_any_case(app, client, phone):
    codes = turn_on(client, phone)
    assert sign_in(app, client.email, codes[3].lower().replace("-", " "))[1].status_code == 200
    assert sign_in(app, client.email, codes[3])[1].status_code == 401
    assert client.get("/api/auth/2fa").json()["backup_codes_left"] == 9
    assert "auth.2fa_backup_used" in actions(client)


def test_new_backup_codes_cancel_old(app, client, phone):
    old = turn_on(client, phone)
    assert client.post("/api/auth/2fa/backup-codes", json={"password": PASSWORD}).status_code == 428
    r = client.post("/api/auth/2fa/backup-codes", json={"password": PASSWORD, "code": phone.next()})
    assert r.status_code == 200
    assert sign_in(app, client.email, old[0])[1].status_code == 401
    assert sign_in(app, client.email, r.json()["backup_codes"][0])[1].status_code == 200


def test_moving_to_a_new_phone_keeps_old_until_confirmed(app, client, phone):
    turn_on(client, phone)
    old = phone.secret
    r = client.post("/api/auth/2fa/setup", json={"password": PASSWORD, "code": phone.next()})
    phone.scan(r.json()["uri"])
    new, phone.secret = phone.secret, old
    assert sign_in(app, client.email, phone.next())[1].status_code == 200  # бросили на полпути: старый телефон работает
    phone.secret = new
    assert client.post("/api/auth/2fa/enable", json={"code": phone.next()}).status_code == 200
    phone.secret = old
    assert sign_in(app, client.email, phone.next())[1].status_code == 401
    phone.secret = new
    assert sign_in(app, client.email, phone.next())[1].status_code == 200


def test_disable_returns_password_only_login(app, client, phone):
    turn_on(client, phone)
    r = client.post("/api/auth/2fa/disable", json={"password": PASSWORD, "code": phone.next()})
    assert r.status_code == 200 and r.json()["enabled"] is False
    assert sign_in(app, client.email)[1].status_code == 200
    u = row(client.email)
    assert (u.totp_secret_enc, u.totp_pending_enc, u.backup_codes) == ("", "", "")
    assert client.post("/api/auth/2fa/disable", json={"password": PASSWORD}).status_code == 409
    assert client.post("/api/auth/2fa/backup-codes", json={"password": PASSWORD}).status_code == 409


def test_without_secret_key_setup_explains_itself(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "")
    assert client.get("/api/auth/2fa").json()["available"] is False
    r = client.post("/api/auth/2fa/setup", json={"password": PASSWORD})
    assert r.status_code == 409 and "HRA_SECRET_KEY" in r.json()["detail"]


# ---------- Попытки обойти ----------

def test_secret_is_never_stored_or_returned_in_plain_text(client, phone):
    codes = turn_on(client, phone)
    u = row(client.email)
    stored = " ".join(str(getattr(u, c.name)) for c in User.__table__.columns)
    assert phone.secret not in stored and not any(totp.normalize(c) in stored for c in codes)
    assert keystore.decrypt(u.totp_secret_enc, keystore.TOTP) == phone.secret
    with pytest.raises(keystore.SecretError):  # ключ второго шага нельзя выдать за ключ провайдера ИИ
        keystore.decrypt(u.totp_secret_enc)
    for url in ("/api/auth/me", "/api/users", "/api/auth/2fa", "/api/audit"):
        text = client.get(url).text
        assert phone.secret not in text and u.totp_secret_enc not in text and codes[0] not in text


def test_wrong_password_says_nothing_about_second_step(app, client, phone):
    turn_on(client, phone)
    bad = sign_in(app, client.email, password=WRONG)[1]
    bad_with_code = sign_in(app, client.email, phone.next(), password=WRONG)[1]
    unknown = sign_in(app, "nobody@hra.dev")[1]
    assert bad.status_code == bad_with_code.status_code == unknown.status_code == 401
    assert bad.json() == bad_with_code.json() == unknown.json()


def test_seen_code_cannot_be_replayed(app, client, phone):
    turn_on(client, phone)
    assert sign_in(app, client.email, phone.code())[1].status_code == 401  # им уже подтвердили включение
    code = phone.next()
    assert sign_in(app, client.email, code)[1].status_code == 200
    assert sign_in(app, client.email, code)[1].status_code == 401
    assert sign_in(app, client.email, phone.code(-1))[1].status_code == 401  # и более старый тоже


def test_code_is_accepted_only_near_its_time(app, client, phone):
    turn_on(client, phone)
    phone.step += 10
    assert sign_in(app, client.email, phone.code(-2))[1].status_code == 401
    assert sign_in(app, client.email, phone.code(2))[1].status_code == 401
    assert sign_in(app, client.email, phone.code(-1))[1].status_code == 200
    assert sign_in(app, client.email, phone.code(1))[1].status_code == 200


@pytest.mark.parametrize("kind", ["app", "backup"])
def test_one_code_in_parallel_requests_opens_one_session(app, client, phone, kind):
    codes = turn_on(client, phone)
    code = phone.next() if kind == "app" else codes[0]
    got = parallel(app, 4, client.email, code)
    assert sorted(got) == [200, 401, 401, 401]


def test_guessing_codes_is_limited_and_logged(app, client, phone):
    turn_on(client, phone)
    for _ in range(5):
        assert sign_in(app, client.email, phone.wrong())[1].status_code == 401
    r = sign_in(app, client.email, phone.next())[1]
    assert r.status_code == 429 and "15 минут" in r.json()["detail"]  # даже верный код
    assert actions(client).count("auth.2fa_failed") == 5


def test_burst_of_guesses_does_not_exceed_the_limit(app, client, phone):
    """Пачка одновременных запросов: проверяются только пять кодов, остальным отказано до проверки."""
    turn_on(client, phone)
    got = parallel(app, 12, client.email, phone.wrong())
    assert got.count(401) == 5 and got.count(429) == 7
    assert actions(client).count("auth.2fa_failed") == 5


def test_guessing_codes_has_a_daily_limit(app, client, phone, monkeypatch):
    turn_on(client, phone)
    monkeypatch.setattr(get_settings(), "login_max_attempts", 1000)
    for i in range(second_factor.DAY_MAX):
        assert sign_in(app, client.email, phone.wrong())[1].status_code == 401
        if i == 10:  # вход самого человека не обнуляет чужие попытки
            assert sign_in(app, client.email, phone.next())[1].status_code == 200
    r = sign_in(app, client.email, phone.next())[1]
    assert r.status_code == 429 and "сутки" in r.json()["detail"]


@pytest.mark.parametrize("code", ["0", "abcdef", "12345", "1234567", "١٢٣٤٥٦", "²²²²²²", "ЯЯЯЯЯ-ЯЯЯЯЯ", "AAAAA-AAAAA",
                                  "' OR 1=1 --", "\u0000\u0000"])
def test_garbage_codes_are_refused(app, client, phone, code):
    turn_on(client, phone)
    assert sign_in(app, client.email, code)[1].status_code == 401


def test_open_session_alone_cannot_touch_second_step(client, phone):
    """Чужой открытый сеанс без пароля и телефона: ни выключить, ни привязать свой телефон."""
    turn_on(client, phone)
    for url in ("setup", "disable", "backup-codes"):
        assert client.post(f"/api/auth/2fa/{url}", json={"password": WRONG}).status_code == 400
        assert client.post(f"/api/auth/2fa/{url}", json={"password": PASSWORD}).status_code == 428
        assert client.post(f"/api/auth/2fa/{url}", json={"password": PASSWORD, "code": phone.wrong()}).status_code == 400
        second_factor.login_limiter.clear()
    assert client.post("/api/auth/2fa/enable", json={"code": phone.next()}).status_code == 409
    assert row(client.email).totp_enabled_at is not None


def test_enable_needs_the_right_code(client, phone):
    r = client.post("/api/auth/2fa/setup", json={"password": PASSWORD})
    phone.scan(r.json()["uri"])
    for _ in range(5):
        assert client.post("/api/auth/2fa/enable", json={"code": phone.wrong()}).status_code == 400
    assert client.post("/api/auth/2fa/enable", json={"code": phone.next()}).status_code == 429
    assert client.get("/api/auth/2fa").json()["enabled"] is False


def test_enabling_ends_sessions_opened_without_second_step(app, client, phone):
    other, r = sign_in(app, client.email)
    assert r.status_code == 200
    turn_on(client, phone)
    assert other.get("/api/auth/me").status_code == 401 and client.get("/api/auth/me").status_code == 200


def test_changed_secret_key_does_not_switch_second_step_off(app, client, phone, monkeypatch):
    codes = turn_on(client, phone)
    monkeypatch.setattr(get_settings(), "secret_key", "another-key")
    r = sign_in(app, client.email, phone.next())[1]
    assert r.status_code == 409 and "резервный" in r.json()["detail"]
    assert sign_in(app, client.email)[1].status_code == 428
    assert sign_in(app, client.email, codes[0])[1].status_code == 200


def test_setup_started_with_lost_key_is_repeated(client, phone, monkeypatch):
    client.post("/api/auth/2fa/setup", json={"password": PASSWORD})
    monkeypatch.setattr(get_settings(), "secret_key", "another-key")
    assert client.post("/api/auth/2fa/enable", json={"code": "123456"}).status_code == 409


def test_login_started_before_enabling_gets_no_session(app, client, phone, monkeypatch):
    """Пароль проверен, а второй шаг включили прямо перед записью сеанса: без кода сеанс не начнётся."""
    from app.api import auth

    def enabled_meanwhile(_db, _user, _code):
        turn_on(client, phone)
        return False  # вход успел прочитать «второй шаг выключен»

    monkeypatch.setattr(auth, "require_code", enabled_meanwhile)
    c, r = sign_in(app, client.email)
    assert r.status_code == 428 and c.get("/api/auth/me").status_code == 401


def test_two_confirmations_give_one_set_of_codes(app, client, phone, monkeypatch):
    """Показанные резервные коды всегда те, что в базе: второе одновременное подтверждение получает отказ."""
    from app.api import two_factor

    phone.scan(client.post("/api/auth/2fa/setup", json={"password": PASSWORD}).json()["uri"])
    make, inner = totp.new_backup_codes, []

    def meanwhile():
        if not inner:
            inner.append(None)
            inner.append(client.post("/api/auth/2fa/enable", json={"code": phone.code()}))
        return make()

    monkeypatch.setattr(two_factor.totp, "new_backup_codes", meanwhile)
    assert client.post("/api/auth/2fa/enable", json={"code": phone.next()}).status_code == 409
    assert sign_in(app, client.email, inner[1].json()["backup_codes"][0])[1].status_code == 200


def test_session_cannot_start_without_checked_second_step(client, phone):
    """Страховка на будущее: новый способ входа, где забыли про второй шаг, получает отказ, а не сеанс."""
    from fastapi import HTTPException, Response

    from app.api.auth import _start_session

    turn_on(client, phone)
    response = Response()
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == client.email))
        with pytest.raises(HTTPException) as e:
            _start_session(db, response, user)
        assert e.value.status_code == 428 and not db.new and "set-cookie" not in response.headers


# ---------- Сброс администратором ----------

def _staff(app, admin):
    email, temp = f"s-{uuid.uuid4().hex[:8]}@hra.dev", f"Tmp1-{uuid.uuid4().hex[:10]}"
    uid = admin.post("/api/users", json={"email": email, "temporary_password": temp, "role": "recruiter"}).json()["id"]
    c, _ = sign_in(app, email, password=temp)
    assert c.post("/api/auth/password", json={"current_password": temp, "new_password": PASSWORD}).status_code == 204
    return c, uid, email


def test_admin_resets_second_step_of_staff(app, client, phone):
    staff, uid, email = _staff(app, client)
    url = f"/api/users/{uid}/2fa/reset"
    assert client.post(url).status_code == 409
    turn_on(staff, phone)
    assert first(u for u in client.get("/api/users").json() if u["id"] == uid)["two_factor"] is True
    r = client.post(url)
    assert r.status_code == 200 and r.json()["two_factor"] is False
    assert staff.get("/api/auth/me").status_code == 401  # прежние сеансы закрыты
    assert sign_in(app, email)[1].status_code == 200     # пароль остался прежним
    assert "user.2fa_reset" in actions(client)


def test_admin_cannot_reset_own_or_foreign_second_step(app, client, new_client, phone):
    turn_on(client, phone)
    me = client.get("/api/auth/me").json()["id"]
    assert client.post(f"/api/users/{me}/2fa/reset").status_code == 400
    assert new_client(org="Чужая").post(f"/api/users/{me}/2fa/reset").status_code == 404
    staff, _, _ = _staff(app, client)
    assert staff.post(f"/api/users/{me}/2fa/reset").status_code == 403


# ---------- Программа на компьютере ----------

def test_local_recovery_code_does_not_bypass_second_step(local, phone):  # noqa: F811
    recovery = _setup(local)
    codes = turn_on(local, phone)
    local.cookies.clear()
    # Токен запуска тоже не впускает: учётная запись настроена.
    local.get("/api/auth/local", params=TOKEN, follow_redirects=False)
    assert local.get("/api/auth/me").status_code == 401
    body = {"login": "maks", "recovery_code": recovery, "new_password": NEW}
    assert local.post("/api/auth/recover", json=body).status_code == 428
    assert local.post("/api/auth/recover", json={**body, "code": phone.wrong()}).status_code == 401
    assert local.get("/api/auth/me").status_code == 401
    # Отказ ничего не потратил: пароль прежний, код восстановления годен.
    assert local.post(LOGIN, json={"email": "maks", "password": PASSWORD, "code": phone.next()}).status_code == 200
    r = local.post("/api/auth/recover", json={**body, "code": codes[0]})
    assert r.status_code == 200 and local.get("/api/auth/me").json()["two_factor"] is True


def test_rejected_new_password_does_not_spend_the_code(local, phone):  # noqa: F811
    recovery = _setup(local)
    turn_on(local, phone)
    body = {"login": "maks", "recovery_code": recovery, "code": phone.next()}
    assert local.post("/api/auth/recover", json={**body, "new_password": "короткий"}).status_code == 422
    assert local.post("/api/auth/recover", json={**body, "new_password": NEW}).status_code == 200


# ---------- Перенос данных на сервер ----------

def test_transfer_passes_the_code(app, client, phone, monkeypatch):
    from app.services import transfer

    turn_on(client, phone)
    c = make_client(app, register=False)
    with SessionLocal() as db:
        with pytest.raises(transfer.TransferError, match="двухфакторный"):
            transfer.push(db, "нет", c, client.email, PASSWORD)
        with pytest.raises(transfer.TransferError, match="не принял код"):
            transfer.push(db, "нет", c, client.email, PASSWORD, code=phone.wrong())
        transfer.push(db, "нет", c, client.email, PASSWORD, code=phone.next())


def test_audit_and_sessions_leave_no_orphans(client, phone):
    """Неудачная попытка записана в журнал своей организации, а сеанса не оставила."""
    turn_on(client, phone)
    with SessionLocal() as db:
        u = db.scalar(select(User).where(User.email == client.email))
        before = db.scalar(select(func.count()).select_from(AuthSession).where(AuthSession.user_id == u.id))
    client.post(LOGIN, json={"email": client.email, "password": PASSWORD, "code": phone.wrong()})
    with SessionLocal() as db:
        from app.db import set_org

        set_org(db, u.organization_id)
        assert db.scalar(select(func.count()).select_from(AuthSession).where(AuthSession.user_id == u.id)) == before
        e = db.scalar(select(AuditEvent).where(AuditEvent.user_id == u.id, AuditEvent.action == "auth.2fa_failed"))
        assert e.organization_id == u.organization_id
