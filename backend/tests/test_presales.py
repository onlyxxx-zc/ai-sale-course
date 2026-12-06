from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import Settings
from app.main import app, create_app
from app.models.chat import Session as ChatSession
from app.models.database import Base, get_db
from app.models.presales import (
    PresalesCatalogVersion, PresalesDraft, PresalesDraftRequest, PresalesMessageOrder, PresalesSessionProducts,
)
from app.models.user import User
from app.services.auth import create_access_token
from app.services.presales import Catalog, DraftRequest, FactKind, Resolution, suggest
from scripts.evaluate_presales import DEFAULT_CASES, evaluate


NOW = datetime(2026, 11, 30, 4, tzinfo=UTC)


def fact(kind, label, value, **extra):
    return {"kind": kind, "label": label, "value": value, "source": "店铺资料 v1", **extra}


def catalog_payload():
    return {
        "shop_name": "演示店铺",
        "products": [
            {"sku": "A", "name": "轻便款", "facts": [
                fact("spec", "容量", "350 mL"),
                fact("spec", "重量", "200 g"),
                fact("price", "售价", "89 元", valid_until=(NOW + timedelta(days=1)).isoformat(), conditions="仅基础款"),
                fact("dispatch", "发货", "今日发货", valid_until=(NOW + timedelta(hours=1)).isoformat(), conditions="工作日 14 点前支付"),
            ]},
            {"sku": "B", "name": "大容量款", "facts": [fact("spec", "容量", "500 mL")]},
        ],
        "policies": [fact("after_sales_policy", "退货", "按商品页公示条件审核")],
    }


def test_compare_both_and_clarify_ambiguous_dispatch():
    data = Catalog.model_validate(catalog_payload())
    result = suggest(data, DraftRequest(question="这两款差在哪，便宜的那个今天能发吗？", skus=["A", "B"]), NOW)
    assert {("A", "350 mL"), ("B", "500 mL")} <= {(e.sku, e.value) for e in result.evidence}
    assert "仅基础款" in result.reply
    assert result.resolution != Resolution.READY
    assert "发货时间需要明确商品" in result.missing
    assert "今日发货" not in result.reply


def test_comparison_keeps_both_products_when_dispatch_has_its_own_target():
    result = suggest(Catalog.model_validate(catalog_payload()), DraftRequest(
        question="这两款容量差多少？轻便款今天能发吗？", skus=["A", "B"], target_sku="A",
    ), NOW)
    assert result.resolution == Resolution.READY
    assert {(e.sku, e.kind) for e in result.evidence} == {
        ("A", FactKind.SPEC), ("B", FactKind.SPEC), ("A", FactKind.DISPATCH),
    }


def test_dispatch_honors_target_conditions_and_expiration():
    data = Catalog.model_validate(catalog_payload())
    request = DraftRequest(question="今天能发吗？", skus=["A", "B"], target_sku="A")
    active = suggest(data, request, NOW)
    assert active.resolution == Resolution.READY
    assert "今日发货" in active.reply and "工作日 14 点前支付" in active.reply
    assert [e.sku for e in active.evidence] == ["A"]
    expired = suggest(data, request, NOW + timedelta(hours=1))
    assert expired.resolution == Resolution.VERIFY
    assert "今日发货" not in expired.reply and expired.evidence == []


def test_arrival_date_cannot_be_inferred_from_dispatch():
    result = suggest(Catalog.model_validate(catalog_payload()), DraftRequest(question="明天能到吗？", skus=["A"]), NOW)
    assert result.resolution == Resolution.VERIFY
    assert not result.evidence


def test_future_promotion_and_missing_spec_are_not_quoted():
    payload = catalog_payload()
    payload["products"][0]["facts"].append(fact(
        "promotion", "优惠", "立减 20 元", valid_from=(NOW + timedelta(days=1)).isoformat(),
        valid_until=(NOW + timedelta(days=2)).isoformat(),
    ))
    result = suggest(Catalog.model_validate(payload), DraftRequest(question="有哪些颜色？有优惠吗？", skus=["A"]), NOW)
    assert result.resolution == Resolution.VERIFY
    assert not result.evidence and "20 元" not in result.reply and "200 g" not in result.reply


def test_postpurchase_issue_is_routed_without_promising_order_outcome():
    result = suggest(Catalog.model_validate(catalog_payload()), DraftRequest(question="收到货了，不满意能退吗？"), NOW)
    assert result.resolution == Resolution.AFTER_SALES
    assert result.evidence[0].kind == FactKind.AFTER_SALES_POLICY
    assert "核对" in result.reply and "可以退" not in result.reply


def test_known_order_context_takes_precedence_over_valid_presales_facts():
    data = Catalog.model_validate(catalog_payload())
    plain = DraftRequest(question="今天能发吗？", skus=["A"])
    original = suggest(data, plain, NOW)
    assert original.resolution == Resolution.READY and original.evidence[0].kind == FactKind.DISPATCH

    for question, intent in (("今天能发吗？", "dispatch"), ("还是这个价吗？", "price")):
        request = DraftRequest(question=question, skus=["A"], intents=[intent], order_context="existing_order")
        result = suggest(data, request, NOW)
        assert result.resolution == Resolution.AFTER_SALES
        assert result.intents == ["after_sales"] and result.evidence == []
        assert "今日发货" not in result.reply and "89 元" not in result.reply


def test_volatile_fact_requires_aware_expiry():
    for expiry in (None, "2026-12-01T12:00:00"):
        payload = catalog_payload()
        payload["products"][0]["facts"][2]["valid_until"] = expiry
        with pytest.raises(ValidationError):
            Catalog.model_validate(payload)


def test_published_stock_for_matching_color_and_size_does_not_cover_other_variants():
    payload = catalog_payload()
    payload["products"][0]["facts"].extend([
        fact("stock", "库存", "有货", variant="红色 / 38码", valid_until=(NOW + timedelta(hours=1)).isoformat()),
        fact("stock", "库存", "缺货", variant="蓝色 / 38码", valid_until=(NOW + timedelta(hours=1)).isoformat()),
    ])
    data = Catalog.model_validate(payload)

    def ask(question, now=NOW):
        return suggest(data, DraftRequest(question=question, skus=["A"]), now)

    red = ask("红色38码还有货吗？")
    assert [(e.variant, e.value) for e in red.evidence] == [("红色 / 38码", "有货")]
    assert red.resolution == Resolution.READY
    assert ask("蓝色 38 码还有吗？").evidence[0].value == "缺货"
    for question in ("红色39码还有吗？", "红色还有吗？", "红色或38码还有吗？"):
        result = ask(question)
        assert result.resolution == Resolution.VERIFY and not result.evidence
    assert not ask("红色38码有货吗？", NOW + timedelta(hours=1)).evidence
    payload["products"][0]["facts"].append(fact(
        "stock", "另一条库存", "缺货", variant="３８码 / 红色", valid_until=(NOW + timedelta(hours=1)).isoformat(),
    ))
    with pytest.raises(ValidationError, match="同一类动态资料"):
        Catalog.model_validate(payload)


def test_combined_shipping_requires_a_combined_policy_and_payment_does_not_claim_order_status():
    payload = catalog_payload()
    expiry = (NOW + timedelta(days=1)).isoformat()
    payload["products"][0]["facts"].append(fact("shipping_fee", "运费", "单品包邮", valid_until=expiry))
    payload["policies"].append(fact("payment", "支付方式", "支持微信支付"))
    shipping = DraftRequest(question="不同商品一起买要运费吗？", skus=["A", "B"])
    no_policy = suggest(Catalog.model_validate(payload), shipping, NOW)
    assert no_policy.resolution == Resolution.VERIFY and not no_policy.evidence
    payload["policies"].append(fact("shipping_fee", "合单运费", "运费以合单结算页为准", valid_until=expiry,
                                    applies_to_combined_orders=True))
    catalog = Catalog.model_validate(payload)
    combined = suggest(catalog, shipping, NOW)
    assert [e.label for e in combined.evidence] == ["合单运费"]
    payment = suggest(catalog, DraftRequest(question="能用微信支付吗？"), NOW)
    assert payment.resolution == Resolution.READY and payment.evidence[0].kind == FactKind.PAYMENT
    order = suggest(catalog, DraftRequest(question="我的订单微信支付失败了"), NOW)
    assert order.resolution == Resolution.AFTER_SALES and not order.evidence


def test_presales_dialogue_regression_suite():
    total, failures = evaluate(DEFAULT_CASES)
    assert total >= 30 and not failures, failures


@pytest.fixture
def api():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine, tables=[
        User.__table__, ChatSession.__table__, PresalesCatalogVersion.__table__, PresalesDraft.__table__,
        PresalesSessionProducts.__table__, PresalesMessageOrder.__table__, PresalesDraftRequest.__table__,
    ])
    sessions = sessionmaker(bind=engine)
    with sessions.begin() as db:
        db.add_all(User(username=name, role=role, hashed_password="test-unused")
                   for name, role in [("admin", "admin"), ("agent", "user"), ("other", "user")])

    def override_db():
        with sessions() as db:
            yield db

    def headers(name):
        return {"Authorization": "Bearer " + create_access_token({"sub": name})}

    app.dependency_overrides[get_db] = override_db
    # Using the client without entering its context skips the shared database lifespan.
    client = TestClient(app)
    try:
        yield client, headers, sessions
    finally:
        client.close()
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()


def test_publish_draft_and_review_are_versioned_and_role_scoped(api):
    client, headers, sessions = api
    root = "/api/presales"
    admin, agent, other = (headers(name) for name in ("admin", "agent", "other"))
    payload = catalog_payload()
    assert client.get(f"{root}/catalog").status_code == 401
    assert client.post(f"{root}/catalog/publish", json=payload, headers=agent).status_code == 403
    assert client.post(f"{root}/drafts", json={"question": "容量多大", "skus": ["A"]}, headers=agent).status_code == 404
    published = client.post(f"{root}/catalog/publish", json=payload, headers=admin)
    assert published.status_code == 201, published.text
    v1 = published.json()["version"]
    assert client.post(f"{root}/catalog/publish", json={**payload, "products": []}, headers=admin).status_code == 422
    assert client.get(f"{root}/catalog", headers=agent).json()["version"] == v1

    secret_question = "我的私聊标识只用于本次处理，容量多大？"
    result = client.post(f"{root}/drafts", json={"question": secret_question, "skus": ["A"]}, headers=agent)
    assert result.status_code == 201, result.text
    result = result.json()
    assert result["catalog_version"] == v1 and "350 mL" in result["reply"]
    assert client.post(f"{root}/drafts", json={"question": "容量多大", "skus": ["missing"]}, headers=agent).status_code == 422
    draft_path = f"{root}/drafts/{result['draft_id']}"
    assert client.get(draft_path, headers=other).status_code == 404
    feedback = f"{draft_path}/feedback"
    assert client.put(feedback, json={"outcome": "edited"}, headers=other).status_code == 404

    payload["products"][0]["facts"][0]["value"] = "370 mL"
    v2 = client.post(f"{root}/catalog/publish", json=payload, headers=admin).json()["version"]
    assert v2 > v1
    assert client.get(f"{root}/catalog?version={v1}", headers=agent).json()["catalog"]["products"][0]["facts"][0]["value"] == "350 mL"
    assert client.get(draft_path, headers=agent).json()["reply"] == result["reply"]
    second = client.post(f"{root}/drafts", json={"question": "容量多大", "skus": ["A"]}, headers=agent).json()
    assert second["catalog_version"] == v2 and "370 mL" in second["reply"]

    for outcome in ("accepted", "edited", "edited"):
        assert client.put(feedback, json={"outcome": outcome}, headers=agent).status_code == 200
    assert client.get(draft_path, headers=agent).json()["outcome"] == "edited"
    assert client.get(f"{root}/metrics", headers=agent).status_code == 403
    stats = client.get(f"{root}/metrics", headers=admin).json()
    assert stats["generated"] == 2 and stats["reviewed"] == 1 and stats["used"] == 1
    assert stats["by_outcome"]["edited"] == 1 and stats["by_outcome"]["accepted"] == 0
    assert stats["use_rate_among_reviewed"] == 1.0
    order_draft = client.post(f"{root}/drafts", json={
        "question": "什么时候到？", "skus": ["A"], "order_context": "existing_order",
    }, headers=agent)
    assert order_draft.status_code == 201 and order_draft.json()["resolution"] == "route_after_sales"
    assert order_draft.json()["evidence"] == []
    with sessions() as db:
        draft = db.scalar(select(PresalesDraft).where(PresalesDraft.id == result["draft_id"]))
        assert secret_question not in str(draft.suggestion)


@pytest.fixture
def session_api(api):
    # RawChat uses PostgreSQL column types outside the test suite; only these columns are needed here.
    client, headers, sessions = api
    with sessions.begin() as db:
        db.connection().exec_driver_sql("""
            CREATE TABLE raw_chats (id INTEGER PRIMARY KEY, session_id TEXT, is_sender BOOLEAN,
                                    msg_type INTEGER, content TEXT, timestamp INTEGER, created_at DATETIME)
        """)
        db.add_all([
            ChatSession(id=41, session_id="shop/demo#41", is_chatroom=False),
            ChatSession(id=42, session_id="shop/demo#42", is_chatroom=False),
            ChatSession(id=43, session_id="group@chatroom", is_chatroom=True),
        ])
        db.connection().exec_driver_sql("INSERT INTO raw_chats VALUES (?, ?, ?, 1, ?, ?, ?)", [
            (msg_id, sid, sender, content, 100 + msg_id, NOW.replace(tzinfo=None))
            for msg_id, sid, sender, content in [
                (51, "shop/demo#41", False, "内部备注这句不应存入草稿。容量多少？"),
                (52, "shop/demo#41", False, "容量多少？"),
                (53, "shop/demo#42", False, "容量多少？"),
                (54, "shop/demo#41", True, "客服答复"),
            ]
        ])
    payload = catalog_payload()
    result = client.post("/api/presales/catalog/publish", headers=headers("admin"), json=payload)
    assert result.status_code == 201, result.text
    return client, headers, sessions, payload


def test_session_draft_uses_owned_products_and_message_order_context(session_api):
    client, headers, sessions, _ = session_api
    agent, other = headers("agent"), headers("other")
    root = "/api/presales/sessions/41"
    products = f"{root}/products"
    order = f"{root}/messages/51/order-context"

    def draft(message_id, auth=agent, **fields):
        return client.post(f"{root}/drafts", headers=auth, json={"message_id": message_id, **fields})

    assert client.get(products).status_code == 401
    assert client.get("/api/presales/sessions/43/products", headers=agent).status_code == 404
    assert client.put(products, headers=agent, json={"skus": ["missing"]}).status_code == 422
    assert client.put(products, headers=agent, json={"skus": ["A"]}).json() == {"skus": ["A"]}
    assert client.get(products, headers=other).json() == {"skus": []}
    assert draft(53).status_code == draft(54).status_code == 404
    assert draft(51, target_sku="B").status_code == 422
    assert client.put(order, headers=agent, json={"order_context": "existing_order"}).status_code == 200
    assert client.get(order, headers=other).json() == {"order_context": "unknown"}
    private_order = draft(51).json()
    assert private_order["resolution"] == "route_after_sales" and not private_order["evidence"]
    assert draft(51, auth=other).json()["resolution"] == "needs_clarification"
    next_message = draft(52).json()
    assert next_message["resolution"] == "ready" and "350 mL" in next_message["reply"]
    assert next_message["source_context"] == {
        "chat_session_id": 41, "message_id": 52, "skus": ["A"], "target_sku": None, "order_context": "unknown",
    }
    assert client.put(order, headers=agent, json={"order_context": "unknown"}).status_code == 200
    normal = draft(51).json()
    assert normal["resolution"] == "ready" and "350 mL" in normal["reply"]
    assert client.put(products, headers=agent, json={"skus": []}).status_code == 200
    stored = client.get(f"/api/presales/drafts/{normal['draft_id']}", headers=agent).json()
    assert stored["source_context"]["skus"] == ["A"]
    with sessions() as db:
        row = db.get(PresalesDraft, normal["draft_id"])
        assert "内部备注" not in str(row.suggestion)


def test_deleted_skus_and_reused_import_ids_do_not_send_stale_facts(session_api):
    client, headers, sessions, payload = session_api
    agent, admin = headers("agent"), headers("admin")
    root = "/api/presales/sessions/41"
    products = f"{root}/products"
    order = f"{root}/messages/51/order-context"
    assert client.put(products, headers=agent, json={"skus": ["A"]}).is_success
    assert client.put(order, headers=agent, json={"order_context": "existing_order"}).is_success
    payload["products"] = [payload["products"][1]]
    assert client.post("/api/presales/catalog/publish", headers=admin, json=payload).status_code == 201
    assert client.post(f"{root}/drafts", headers=agent, json={"message_id": 52}).status_code == 409
    known = client.post(f"{root}/drafts", headers=agent, json={"message_id": 51}).json()
    assert known["resolution"] == "route_after_sales" and not known["evidence"]
    with sessions.begin() as db:
        db.connection().exec_driver_sql("UPDATE raw_chats SET created_at = '2027-01-01 01:01:01' WHERE id = 51")
    assert client.get(order, headers=agent).json() == {"order_context": "unknown"}
    with sessions.begin() as db:
        db.get(ChatSession, 41).created_at = NOW.replace(tzinfo=None)
    assert client.get(products, headers=agent).json() == {"skus": []}


def test_pilot_closes_legacy_routes_public_registration_and_anonymous_chat(monkeypatch):
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        create_app(Settings(backend_mode="pilot", _env_file=None))
    pilot = create_app(Settings(backend_mode="pilot", jwt_secret_key=uuid4().hex * 2))
    client = TestClient(pilot)
    def empty_db():
        yield None
    pilot.dependency_overrides[get_db] = empty_db
    try:
        paths = pilot.openapi()["paths"]
        assert "/api/auth/register" not in paths and "/api/students/list" not in paths
        assert not any(path.startswith(("/api/export", "/api/admin", "/api/rag")) for path in paths)
        assert client.post("/api/auth/register", json={}).status_code == 404
        assert client.get("/api/chats/sessions").status_code == 401
        assert client.get("/api/chats/history/sample").status_code == 401
        assert client.get("/api/presales/catalog").status_code == 401
        assert client.get("/health").status_code == 200 and client.get("/ready").status_code == 503
    finally:
        client.close()


def test_draft_retry_has_one_record_and_catalog_restore_creates_new_version(api):
    client, headers, sessions = api
    root = "/api/presales"
    admin, agent = headers("admin"), headers("agent")
    payload = catalog_payload()
    v1 = client.post(root+"/catalog/publish", headers=admin, json=payload).json()["version"]
    post_headers = {**agent, "Idempotency-Key": str(uuid4())}
    body = {"question": "容量是多少？", "skus": ["A"]}
    first = client.post(root+"/drafts", headers=post_headers, json=body)
    replay = client.post(root+"/drafts", headers=post_headers, json=body)
    assert (first.status_code, replay.status_code) == (201, 200)
    assert first.json()["draft_id"] == replay.json()["draft_id"]
    assert replay.json()["review"] == {"can_use": True, "reasons": []}
    assert client.post(root+"/drafts", headers=post_headers, json={**body, "question": "重量多少？"}).status_code == 409
    payload["products"][0]["facts"][0]["value"] = "400 mL"
    v2 = client.post(root+"/catalog/publish", headers=admin, json=payload).json()["version"]
    stale = client.post(root+"/drafts", headers=post_headers, json=body).json()
    assert stale["review"] == {"can_use": False, "reasons": ["catalog_changed"]}
    assert "350 mL" in stale["reply"]
    assert client.post(f"{root}/catalog/revisions/{v1}/restore", headers=agent).status_code == 403
    restore = client.post(f"{root}/catalog/revisions/{v1}/restore", headers=admin)
    assert restore.status_code == 201
    v3 = restore.json()["version"]
    assert v3 > v2 > v1
    history = client.get(root+"/catalog/revisions?limit=2", headers=admin).json()
    assert [item["version"] for item in history] == [v3, v2]
    latest = client.get(root+"/catalog", headers=agent).json()
    assert latest["catalog"]["products"][0]["facts"][0]["value"] == "350 mL"
    with sessions() as db:
        assert db.query(PresalesDraft).count() == db.query(PresalesDraftRequest).count() == 1
        assert str(body["question"]) not in db.query(PresalesDraftRequest).one().fingerprint


def test_session_draft_review_detects_binding_order_and_source_change(session_api):
    client, headers, sessions, _ = session_api
    root = "/api/presales/sessions/41"
    agent = headers("agent")
    assert client.put(root+"/products", headers=agent, json={"skus": ["A"]}).is_success
    result = client.post(root+"/drafts", headers=agent, json={"message_id": 51}).json()
    assert result["review"]["can_use"]
    url = f"/api/presales/drafts/{result['draft_id']}"
    assert client.put(root+"/products", headers=agent, json={"skus": ["B"]}).is_success
    assert client.get(url, headers=agent).json()["review"]["reasons"] == ["products_changed"]
    assert client.put(root+"/messages/51/order-context", headers=agent, json={"order_context":"existing_order"}).is_success
    assert client.get(url, headers=agent).json()["review"]["reasons"] == ["order_context_changed"]
    with sessions.begin() as db:
        db.connection().exec_driver_sql("DELETE FROM raw_chats WHERE id=51")
    assert client.get(url, headers=agent).json()["review"] == {"can_use": False, "reasons": ["source_unavailable"]}


def test_draft_review_catches_expiry_without_changing_history(api):
    client, headers, sessions = api
    root = "/api/presales"
    admin, agent = headers("admin"), headers("agent")
    payload = catalog_payload()
    payload["products"][0]["facts"][2]["valid_until"] = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    assert client.post(root+"/catalog/publish", json=payload, headers=admin).is_success
    result = client.post(root+"/drafts", json={"question":"多少钱？", "skus":["A"]}, headers=agent).json()
    assert result["review"]["can_use"]
    with sessions.begin() as db:
        row = db.get(PresalesDraft, result["draft_id"])
        row.suggestion = {**row.suggestion, "evidence": [
            {**row.suggestion["evidence"][0], "valid_until": (datetime.now(UTC) - timedelta(seconds=1)).isoformat()},
        ]}
    loaded = client.get(f"{root}/drafts/{result['draft_id']}", headers=agent).json()
    assert loaded["resolution"] == "ready" and loaded["reply"] == result["reply"]
    assert loaded["review"] == {"can_use": False, "reasons": ["evidence_expired"]}


def test_draft_history_pages_are_owner_scoped(api):
    client, headers, _ = api
    root = "/api/presales"
    admin, agent, other = (headers(name) for name in ("admin", "agent", "other"))
    assert client.post(root+"/catalog/publish", json=catalog_payload(), headers=admin).is_success
    body = {"question": "容量是多少？", "skus": ["A"]}
    ids = [client.post(root+"/drafts", json=body, headers=agent).json()["draft_id"] for _ in range(3)]
    page = client.get(root+"/drafts?limit=2", headers=agent).json()
    assert [item["draft_id"] for item in page["items"]] == ids[:0:-1]
    cursor = page["next_before"]
    assert cursor == ids[1]
    rest = client.get(root+f"/drafts?limit=2&before={cursor}", headers=agent).json()
    assert rest["items"][0]["draft_id"] == ids[0] and rest["next_before"] is None
    assert client.get(root+f"/drafts?before={cursor}", headers=other).status_code == 404
    assert client.get(root+"/drafts", headers=other).json() == {"items": [], "next_before": None}
