"""Личные настройки: внешний вид хранится на сервере, своя картинка пересохраняется без метаданных."""
import io

from PIL import Image

from tests.test_api import _create_vacancy


def _png(w=3000, h=2000, exif=False) -> bytes:
    img = Image.new("RGB", (w, h), (30, 60, 90))
    out = io.BytesIO()
    if exif:
        e = Image.Exif()
        e[0x010F] = "SecretCamera"  # Make
        img.save(out, "JPEG", exif=e)
    else:
        img.save(out, "PNG")
    return out.getvalue()


def test_defaults_and_save(client):
    p = client.get("/api/me/prefs").json()
    assert p["appearance"]["bg_mode"] == "none" and p["ui"]["rail_collapsed"] is False
    p["appearance"].update(bg_mode="gradient", gradient=["#112233", "#445566", "#778899"], accent="#3FBF84", density="compact")
    p["ui"]["rail_collapsed"] = True
    r = client.put("/api/me/prefs", json={"appearance": p["appearance"], "ui": p["ui"]})
    assert r.status_code == 200, r.text
    again = client.get("/api/me/prefs").json()
    assert again["appearance"]["gradient"] == ["#112233", "#445566", "#778899"]
    assert again["ui"]["rail_collapsed"] is True


def test_rejects_arbitrary_values(client):
    for bad in ({"accent": "red; background:url(x)"}, {"bg_image": "../../etc"}, {"gradient": ["#000000"]},
                {"dim": 200}, {"density": "huge"}):
        r = client.put("/api/me/prefs", json={"appearance": bad})
        assert r.status_code == 422, bad
    r = client.put("/api/me/prefs", json={"appearance": {"bg_mode": "image", "bg_image": "upload"}})
    assert r.status_code == 400


def test_prefs_are_per_user(client, new_client):
    client.put("/api/me/prefs", json={"appearance": {"accent": "#EF6B6B"}})
    other = new_client()
    assert other.get("/api/me/prefs").json()["appearance"]["accent"] == "#4C8DFF"


def test_background_upload_is_resized_and_stripped(client):
    r = client.put("/api/me/background", files={"file": ("photo.jpg", _png(exif=True), "image/jpeg")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["background_version"] == 1
    assert body["appearance"]["bg_mode"] == "image" and body["appearance"]["bg_image"] == "upload"
    img = client.get("/api/me/background")
    assert img.status_code == 200 and img.headers["content-type"] == "image/webp"
    assert "private" in img.headers["cache-control"]
    with Image.open(io.BytesIO(img.content)) as im:
        assert im.format == "WEBP" and max(im.size) <= 2560
        assert not im.getexif()
    r = client.delete("/api/me/background")
    assert r.json()["background_version"] == 0 and r.json()["appearance"]["bg_mode"] == "none"
    assert client.get("/api/me/background").status_code == 404


def test_picture_uploads_are_in_the_audit_log(client):
    for address, action in (("background", "user.background"), ("avatar", "user.avatar")):
        assert client.put(f"/api/me/{address}", files={"file": ("a.png", _png(100, 100), "image/png")}).status_code == 200
        assert action in [e["action"] for e in client.get("/api/audit").json()], action


def test_background_rejects_non_images(client):
    r = client.put("/api/me/background", files={"file": ("x.png", b"<svg onload=alert(1)>", "image/png")})
    assert r.status_code == 400
    gif = io.BytesIO()
    Image.new("RGB", (10, 10)).save(gif, "GIF")
    r = client.put("/api/me/background", files={"file": ("x.gif", gif.getvalue(), "image/gif")})
    assert r.status_code == 400


def test_background_is_private(client, new_client):
    client.put("/api/me/background", files={"file": ("a.png", _png(100, 100), "image/png")})
    other = new_client()
    assert other.get("/api/me/background").status_code == 404


def test_all_candidates_list(client, new_client, fixture_text, fixture_bytes):
    v = _create_vacancy(client, fixture_text)
    client.post(f"/api/vacancies/{v['id']}/candidates",
                files=[("files", ("k.txt", fixture_bytes("resume_good.txt"), "text/plain"))])
    rows = client.get("/api/candidates").json()
    assert len(rows) == 1 and rows[0]["vacancy_title"] == "Python-разработчик" and rows[0]["score"] is not None
    assert new_client().get("/api/candidates").json() == []


def test_theme_and_language(client):
    p = client.get("/api/me/prefs").json()
    # Обновление не меняет вид у тех, кто уже работает: тёмная тема, язык не выбран (русский).
    assert p["appearance"]["theme"] == "dark" and p["appearance"]["language"] is None
    p["appearance"]["theme"], p["appearance"]["language"] = "system", "en"
    p["ui"]["seen_notes"] = {"budget": 3}
    assert client.put("/api/me/prefs", json={"appearance": p["appearance"], "ui": p["ui"]}).status_code == 200
    again = client.get("/api/me/prefs").json()
    assert again["appearance"]["theme"] == "system" and again["appearance"]["language"] == "en"
    assert again["ui"]["seen_notes"] == {"budget": 3}
    assert client.put("/api/me/prefs", json={"appearance": {"theme": "pink"}}).status_code == 422
