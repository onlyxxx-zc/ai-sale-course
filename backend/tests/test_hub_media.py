"""Exercise the upload, review, publication and evidence boundaries."""

from io import BytesIO

from PIL import Image, ImageDraw, ImageFont

from app.hub.media import process_media
from app.hub.media_extract import extract
from test_ecom_hub import hub


BASE = "/media-library"


def test_media_workflow_and_private_original(hub, tmp_path, monkeypatch):
    from app.config import get_settings

    call, factory, _ = hub
    config = get_settings()
    monkeypatch.setattr(config, "hub_media_local_dir", str(tmp_path))

    text = "供应商退换货规则：蓝莓滤纸拆封后可申请换货，请提供包装和订单截图。"
    files = {"file": ("rules.txt", text.encode(), "text/plain")}
    first = call("POST", BASE + "/uploads", "edit", files=files, data={"allowed_uses": "knowledge"}).json()
    duplicate = call("POST", BASE + "/uploads", "edit", files=files, data={"allowed_uses": "knowledge"}).json()
    assert duplicate["id"] == first["id"]
    call("POST", BASE + "/uploads", "one", files=files, expected=403)
    bad = call("POST", BASE + "/uploads", "edit", files={"file": ("broken.png", b"\x89PNG\r\n\x1a\nbroken", "image/png")}).json()
    with factory.begin() as db:
        assert process_media(db, config)
        assert process_media(db, config)
    path = BASE + "/jobs/" + str(first["id"])
    item = call("GET", path, "edit").json()["pages"][0]
    failed_path = BASE + "/jobs/" + str(bad["id"])
    assert call("GET", failed_path, "edit").json()["failure"] == "invalid_image"
    assert call("POST", failed_path + "/retry", "edit").json()["status"] == "queued"
    with factory.begin() as db:
        assert process_media(db, config)
    assert call("GET", failed_path, "edit").json()["attempts"] == 2
    call("GET", path + "/original", "one", expected=403)
    assert call("GET", path + "/original", "review").content == text.encode()

    def search():
        return call("GET", BASE + "/search", "one", params={"q": "蓝莓滤纸"}).json()["items"]

    assert not search()
    asset = BASE + "/assets/" + str(item["id"])
    call("POST", asset + "/review", "review", body={"approve": True, "version": item["version"], "reason": "已核对"})
    publication = call("POST", asset + "/publish", "review", body={
        "version": item["version"], "purpose": "knowledge",
    }).json()
    assert search()[0]["source"]["page"] == 1
    assert not search()[0]["source"]["original_available"]
    call("GET", BASE + f"/publications/{publication['publication_id']}/original", "one", expected=404)
    publication = call("POST", asset + "/publish", "review", body={
        "version": item["version"], "purpose": "knowledge", "allow_original": True,
    }).json()
    pub_path = BASE + f"/publications/{publication['publication_id']}"
    assert call("GET", pub_path + "/original", "one").content == text.encode()
    call("POST", pub_path + "/withdraw", "review")
    assert not search()
    call("GET", pub_path + "/original", "one", expected=404)


def test_ocr_returns_real_text_and_region():
    image = Image.new("RGB", (880, 230), "white")
    draw = ImageDraw.Draw(image)
    draw.text((42, 62), "RETURN POLICY 30 DAYS", font=ImageFont.load_default(size=50), fill="black")
    file = BytesIO()
    image.save(file, "PNG")
    result = extract(file.getvalue(), "image/png")
    assert "RETURN POLICY" in result[0].text.upper()
    assert result[0].regions and all(0 <= value <= 1 for value in result[0].regions[0])


def test_pdf_returns_native_and_scanned_page_locations():
    import shutil
    import pytest
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    if not shutil.which("pdfinfo") or not shutil.which("pdftoppm"):
        pytest.skip("Poppler binaries are required to exercise scanned PDF rendering")
    writer = PdfWriter()
    page = writer.add_blank_page(width=450, height=250)
    font = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                             NameObject("/Subtype"): NameObject("/Type1"),
                             NameObject("/BaseFont"): NameObject("/Helvetica")})
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})})
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 22 Tf 40 120 Td (SUPPLIER PDF RULE) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(stream)
    image = Image.new("RGB", (800, 330), "white")
    ImageDraw.Draw(image).text((45, 95), "SCANNED RETURN RULE", font=ImageFont.load_default(size=45), fill="black")
    scanned = BytesIO()
    image.save(scanned, "PDF")
    scanned.seek(0)
    writer.append(scanned)
    output = BytesIO()
    writer.write(output)
    result = extract(output.getvalue(), "application/pdf")
    assert result[0].number == 1 and "SUPPLIER PDF RULE" in result[0].text
    assert result[1].number == 2 and "SCANNEDRETURNRULE" in result[1].text.replace(" ", "")
    assert result[1].regions


def test_online_unchanged_failed_and_replacement(hub, tmp_path):
    from app.config import get_settings
    from app.hub.media_extract import MediaError
    from app.hub.media_sources import process_source

    call, factory, _ = hub
    config = get_settings().model_copy(update={"hub_media_local_dir": str(tmp_path)})
    root = BASE + "/sources"
    create = {"url": "https://rules.example.com/returns", "title": "平台售后规则",
              "interval_hours": 1, "allowed_uses": ["knowledge"]}
    call("POST", root, "edit", body=create | {"url": "https://outside.example.com/rules"}, expected=422)
    call("POST", root, "one", body=create, expected=403)
    source = call("POST", root, "edit", body=create).json()
    path = root + "/" + str(source["id"])
    old = "Kiwifruit warranty applies to the test batch."
    new = "Watermelon exchange applies to the current model."

    def capture(body, chrome="", failed=False):
        def fetch(url, config):
            if failed:
                raise MediaError("source_http_error")
            html = "<nav>" + chrome + "</nav><main><p>" + body + "</p></main>"
            return html.encode(), "text/html", "utf-8"

        call("POST", path + "/sync", "edit")
        with factory.begin() as db:
            assert process_source(db, config, fetch=fetch)
            process_media(db, config)
        return call("GET", path + "/history", "edit").json()

    def approve(item):
        url = BASE + f"/assets/{item['id']}"
        call("POST", url + "/review", "review", body={
            "version": item["version"], "approve": True, "reason": "已对照来源", "duplicate_checked": True,
        })

    def published(q):
        return call("GET", BASE + "/search", "one", params={"q": q}).json()["items"]

    first = capture(old)["snapshots"][0]
    assert len(capture(old, "A changed navigation menu")["snapshots"]) == 1
    assert capture("", failed=True)["source"]["last_error"] == "source_http_error"
    first_page = first["pages"][0]
    spec = {"job_id": first["id"], "purpose": "knowledge",
            "versions": {first_page["id"]: first_page["version"]}}
    call("POST", path + "/activate", "review", body=spec, expected=409)
    approve(first_page)
    call("POST", path + "/activate", "review", body=spec)
    assert published("Kiwifruit")[0]["source"]["source_url"] == create["url"]
    replacement = capture(new)["snapshots"][0]
    assert replacement["id"] != first["id"]
    assert published("Kiwifruit") and not published("Watermelon")
    latest = replacement["pages"][0]
    approve(latest)
    call("POST", path + "/activate", "review", body=spec, expected=409)
    call("POST", path + "/activate", "review", body={
        "job_id": replacement["id"], "purpose": "knowledge", "versions": {latest["id"]: latest["version"]},
    })
    assert not published("Kiwifruit")
    assert published("Watermelon")[0]["source"]["source_url"] == create["url"]
    call("PUT", path, "edit", body={"interval_hours": 1, "paused": True})
    call("POST", path + "/sync", "edit", expected=409)


def test_workspace_gateway_preserves_authenticated_multipart_and_preview(hub, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.config import get_settings
    from app.deps import get_current_user
    from app.main import create_app
    from app.models.database import get_db
    from app.models.user import User
    from app.hub.media import run_media
    from app.routers import training_gateway

    _, factory, _ = hub
    config = get_settings().model_copy(update={
        "backend_mode": "hub", "training_bridge_key": "test-bridge" * 5,
        "hub_media_local_dir": str(tmp_path), "jwt_secret_key": "hub-test-jwt" * 5,
    })
    hub_app = create_app(config)
    workspace_app = create_app(config.model_copy(update={
        "backend_mode": "legacy", "training_hub_url": "http://testserver",
        "jwt_secret_key": "workspace-test-jwt" * 5,
    }))

    def database():
        with factory() as db:
            yield db

    hub_app.dependency_overrides[get_db] = database
    workspace_user = User(id=90110, username="workspace-smoke-admin", role="user", is_active=True)
    workspace_app.dependency_overrides[get_current_user] = lambda: workspace_user

    class Transport:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def request(self, method, url, *, params, data, headers, **_):
            return hub_client.request(method, url, params=params, content=data, headers=headers)

    monkeypatch.setattr(training_gateway.requests, "Session", Transport)
    hub_client, workspace = TestClient(hub_app), TestClient(workspace_app)
    try:
        permissions = "/api" + BASE + "/permissions"
        assert workspace.get(permissions).json() == {"edit": False, "review": False}
        workspace_user.role = "admin"
        assert workspace.get(permissions).json() == {"edit": True, "review": True}
        body = b"Supplier handling notes for workspace transport verification."
        response = workspace.post("/api" + BASE + "/uploads", files={"file": ("guide.txt", body, "text/plain")},
                                  data={"allowed_uses": "knowledge"})
        assert response.status_code == 202, response.text
        assert run_media(factory, config)
        path = "/api" + BASE + "/jobs/" + str(response.json()["id"])
        assert workspace.get(path).json()["pages"][0]["content"] == body.decode()
        original = workspace.get(path + "/original")
        assert original.content == body and original.headers["content-type"].startswith("text/plain")
        assert original.headers["cache-control"] == "private, no-store"
        from app.hub.models import WorkspaceIdentity

        with factory.begin() as db:
            link = db.get(WorkspaceIdentity, workspace_user.id)
            db.get(User, link.hub_user_id).role = "admin"
        workspace_user.role = "user"
        assert workspace.get(permissions).json() == {"edit": False, "review": False}
    finally:
        workspace.close()
        hub_client.close()
