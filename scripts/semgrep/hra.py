# Тесты своих правил Semgrep: semgrep --test scripts/semgrep/
import os
import pickle
import ssl
import subprocess
import xml.etree.ElementTree as ET
from typing import Annotated

import httpx
from sqlalchemy import text


# ruleid: hra-endpoint-without-auth
@router.get("/api/secret")
def leak(db: Annotated[Session, Depends(get_db)]):
    return db.query(Candidate).all()


# ok: hra-endpoint-without-auth
@router.get("/api/candidates")
def ok_list(c: Annotated[Ctx, Depends(ctx)]):
    return []


# ok: hra-endpoint-without-auth
@router.delete("/api/vacancies/{vid}")
def ok_delete(vid: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    return None


def net(url):
    # ruleid: hra-httpx-follow-redirects
    httpx.get(url, follow_redirects=True)
    # ok: hra-httpx-follow-redirects
    httpx.get(url, timeout=5)
    # ruleid: hra-tls-verify-disabled
    httpx.post(url, verify=False)
    # ruleid: hra-tls-verify-disabled
    ssl._create_unverified_context()


def run(cmd, data, raw):
    # ruleid: hra-subprocess-shell
    subprocess.run(cmd, shell=True)
    # ok: hra-subprocess-shell
    subprocess.run(["soffice", "--headless"], check=True)
    # ruleid: hra-subprocess-shell
    os.system(cmd)
    # ruleid: hra-unsafe-deserialization
    pickle.loads(data)
    # ruleid: hra-xml-parse-untrusted
    ET.fromstring(raw)


def sql(db, name):
    # ruleid: hra-sql-string-format
    db.execute(text(f"select * from users where email = '{name}'"))
    # ok: hra-sql-string-format
    db.execute(text("select * from users where email = :e"), {"e": name})


def cookie(response, token):
    # ruleid: hra-cookie-without-flags
    response.set_cookie("hra_session", token)
    # ok: hra-cookie-without-flags
    response.set_cookie("hra_session", token, httponly=True, secure=True, samesite="strict", path="/api")
