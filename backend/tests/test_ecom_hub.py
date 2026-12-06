"""The same API workflow runs on SQLite and an explicitly isolated PostgreSQL schema."""

import json
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import get_settings
from app.main import create_app
from app.models.database import get_db
from app.models.user import User
from app.services.auth import create_access_token
from app.hub import models as m
from app.hub.worker import cycle
from app.hub.training import Grade, QuestionText


@pytest.fixture
def hub(tmp_path):
    url = os.getenv("HUB_TEST_DATABASE_URL")
    if url:
        schema = "hub_test_" + uuid4().hex
        manager = create_engine(url)
        with manager.begin() as connection:
            connection.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            connection.execute(text("CREATE SCHEMA " + schema))
        engine = create_engine(url, connect_args={"options": "-csearch_path=" + schema + ",public"})
    else:
        engine = create_engine(
            "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
        )

        # sqlite3 legacy transaction control otherwise commits the first SAVEPOINT independently.
        @event.listens_for(engine, "connect")
        def sqlite_connect(connection, _record):
            connection.isolation_level = None

        @event.listens_for(engine, "begin")
        def sqlite_begin(connection):
            connection.exec_driver_sql("BEGIN")

    User.__table__.create(engine)
    m.HubBase.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False)
    users = {}
    with factory.begin() as db:
        for name, role in [
            ("admin", "admin"),
            ("edit", "editor"),
            ("review", "reviewer"),
            ("boss", "trainer"),
            ("one", "user"),
            ("two", "user"),
            ("outsider", "trainer"),
        ]:
            u = User(username=name, role=role, is_active=True, hashed_password="unused")
            db.add(u)
            db.flush()
            users[name] = u.id
            db.add(
                m.Profile(
                    user_id=u.id,
                    team="B" if name == "outsider" else "A",
                    job="店铺运营",
                )
            )
    app = create_app(
        get_settings().model_copy(
            update={"backend_mode": "hub", "jwt_secret_key": "s" * 48,
                    "hub_media_local_dir": str(tmp_path), "hub_media_source_hosts": "rules.example.com"}
        )
    )

    def dependency():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = dependency
    client = TestClient(app)

    def call(method, path, as_user="admin", *, expected=None, body=None, **kwargs):
        headers = (
            {"Authorization": "Bearer " + create_access_token({"sub": as_user})}
            if as_user
            else {}
        )
        res = client.request(
            method, "/api" + path, headers=headers, json=body, **kwargs
        )
        if expected is None:
            assert res.is_success, (res.status_code, res.text)
        elif expected != "either":
            assert res.status_code == expected, (res.status_code, res.text)
        return res

    try:
        yield call, factory, users
    finally:
        client.close()
        engine.dispose()
        if url:
            with manager.begin() as connection:
                connection.execute(text("DROP SCHEMA " + schema + " CASCADE"))
            manager.dispose()


def intake(h, source, value, uses, **extra):
    call, factory, _ = h
    body = {"source_ref": source, "text": value, "allowed_uses": uses, **extra}
    batch = call("POST", "/curation/batches", "edit", body=body).json()
    while cycle(factory):
        pass
    assets = call("GET", f"/curation/assets?batch_id={batch['id']}", "edit").json()
    return batch, assets


def publish(h, asset, purpose, details=None, **validity):
    call, _, _ = h
    url = f"/curation/assets/{asset['id']}"
    if details:
        asset = call(
            "PUT",
            url,
            "edit",
            body={
                "version": asset["version"],
                "content": asset["content"],
                "details": details,
            },
        ).json()
    if asset["status"] == "pending":
        call(
            "POST",
            url + "/review",
            "review",
            body={
                "version": asset["version"],
                "approve": True,
                "reason": "原文、用途和隐私已复核",
                "duplicate_checked": True,
            },
        )
    return call(
        "POST",
        url + "/publish",
        "review",
        body={"version": asset["version"], "purpose": purpose, **validity},
    ).json()["publication_id"]


def test_learning_and_practice_without_a_job_or_assignment(hub):
    call, factory, users = hub
    with factory.begin() as db:
        db.delete(db.get(m.Profile, users["one"]))
    _, assets = intake(hub, "public-learning", "核对订单后，说明售后申请的步骤。", ["staff_learning", "assessment"])
    learning = publish(hub, assets[0], "staff_learning", {"kind": "sop", "scene": "售后核对"})
    latest = call("GET", f"/curation/assets?batch_id={assets[0]['batch_id']}", "edit").json()[0]
    assessment = publish(hub, latest, "assessment")
    complete_path = f"/training/learning/publications/{learning}/complete"
    call("GET", "/training/learning", None, expected=401)
    call("PUT", f"/training/learning/publications/{assessment}/complete", "one", expected=409)

    def read(name):
        (material,) = call("GET", "/training/learning", name).json()
        assert material["publication_id"] == learning
        return material

    assert read("one")["assignment"] is None
    progress = call("PUT", complete_path, "one").json()
    assert call("PUT", complete_path, "one").json() == progress
    assert read("one")["completed"] is True
    assert read("two")["completed"] is False
    ordinary = {"publication_id": assessment, "job": "客服", "skill": "售后", "answer": "先核对订单再处理。"}
    question = call("POST", "/training/questions", "boss", body=ordinary | {
        "prompt": "发现客户提供的订单号不完整，应如何继续核对？",
        "rubric": ["核对订单"],
    }).json()
    call("PUT", f"/training/questions/{question['question_id']}/approve", "boss")
    assert read("one")["practice_available"] is True
    attempt = call("POST", "/training/practice", "one", body={"assignment": progress["assignment"]}).json()
    assert call("GET", f"/training/attempts/{attempt['attempt_id']}", "one").json()["sources"][0]["learning_publication_id"] == learning

    prefix = "/training/assessment"
    for pool, prompt in [("study", "客户没有售后单时先确认什么？"), ("diagnostic", "客户的付款记录与订单编号不匹配，如何核查？")]:
        bank = call("POST", prefix + "/bank", "boss", body=ordinary | {
            "pool": pool, "prompt": prompt,
            "rubric": [{"key": "verify", "label": "核对订单", "points": 100}],
        }).json()
        call("PUT", prefix + f"/bank/{bank['id']}/availability", "boss", body={"enabled": True})
    assert call("POST", prefix + "/study", "one").json()["answer"]
    diagnostic = call("POST", prefix + "/diagnostic", "one", body={}).json()
    assert diagnostic["count"] == 1
    assert call("POST", prefix + "/diagnostic", "one", body={}).json() == diagnostic
    assert call("GET", prefix + "/weaknesses", "one").json() == []


def test_employee_practice_uses_assigned_sop_version_and_replaces_failed_question(hub):
    call, factory, users = hub
    text = "先核对订单和商品是否符合退货条件，再说明入口，不能保证退款结果。"
    _, assets = intake(hub, "after-sales-sop", text, ["staff_learning", "assessment"])
    learning = publish(hub, assets[0], "staff_learning", details={"kind": "sop", "scene": "退换货"})
    latest = call("GET", f"/curation/assets?batch_id={assets[0]['batch_id']}", "edit").json()[0]
    assessment = publish(hub, latest, "assessment")
    assignment = call(
        "POST", f"/training/employees/{users['one']}/learning", "boss",
        body={"publication_id": learning},
    ).json()["id"]
    request = {"assignment": assignment}
    call("POST", "/training/practice", "two", expected=404, body=request)
    call("POST", "/training/practice", "one", expected=409, body=request)
    call("PUT", f"/training/learning/{assignment}/complete", "one")
    first, second = [
        call("POST", "/training/questions", "boss", body={
            "publication_id": assessment, "skill": "退换货", "job": "店铺运营",
            "prompt": prompt, "answer": "核对是否符合条件，再介绍退货入口。",
            "rubric": ["核对适用条件"], "redlines": ["保证退款"],
        }).json()["question_id"]
        for prompt in ("顾客未提供订单，要求立刻退款，应怎么处理？", "顾客说已寄回，要求保证到账，应怎么处理？")
    ]
    call("PUT", f"/training/questions/{first}/approve", "boss")
    initial = call("POST", "/training/practice", "one", body=request).json()["attempt_id"]
    assert call("POST", "/training/practice", "one", body=request).json()["attempt_id"] == initial
    page = call("GET", f"/training/attempts/{initial}", "one").json()
    assert page["sources"][0]["assignment"] == assignment
    assert page["sources"][0]["version"] == latest["version"]
    assert page["questions"][0]["id"] == first and "answer" not in page["questions"][0]
    retry = request | {"after_attempt_id": initial}
    call("POST", "/training/practice", "one", expected=409, body=retry)
    call("POST", f"/training/attempts/{initial}/submit", "one",
         body={"answers": [{"question_id": first, "text": "我给您保证今天退款。"}]})
    cycle(factory, lambda *_: Grade(scores=[
        {"question_id": first, "score": 2, "feedback": "未核对适用条件", "redline": True},
    ]))
    call("POST", "/training/practice", "one", expected=409, body=retry)
    call("PUT", f"/training/questions/{second}/approve", "boss")
    retry_id = call("POST", "/training/practice", "one", body=retry).json()["attempt_id"]
    assert retry_id != initial
    assert call("POST", "/training/practice", "one", body=retry).json()["attempt_id"] == retry_id
    retake = call("GET", f"/training/attempts/{retry_id}", "one").json()
    assert retake["questions"][0]["id"] == second
    assert retake["sources"] == page["sources"]
    call("POST", f"/curation/publications/{learning}/withdraw", "review")
    call("POST", "/training/practice", "one", expected=409, body=retry)


def test_import_operates_on_mixed_data_and_preserves_original(hub):
    call, factory, _ = hub
    data = '{"messages":[{"role":"user","content":"可以退吗？"},{"role":"assistant","content":"先核对有效政策"}]}\n{broken\n{"手机":"13800138000","处理":"联系仓库"}'
    b, items = intake(hub, "source-A", data, ["knowledge"], format="jsonl")
    assert [x["status"] for x in items] == ["pending", "failed", "pending"]
    assert items[0]["content"].startswith("客户:") and "店铺:" in items[0]["content"]
    assert "13800138000" not in items[2]["content"]
    replay = call(
        "POST",
        "/curation/batches",
        "edit",
        body={
            "source_ref": "source-A",
            "text": data,
            "allowed_uses": ["knowledge"],
            "format": "jsonl",
        },
    )
    assert replay.json()["id"] == b["id"]
    call("GET", f"/curation/batches/{b['id']}/original", "one", expected=403)
    assert (
        call("GET", f"/curation/batches/{b['id']}/original", "review").content
        == data.encode()
    )
    call("GET", "/curation/batches", None, expected=401)
    assert call("GET", "/training/attempts", "one").json() == []
    assert (
        call(
            "POST",
            "/curation/preview",
            "edit",
            body={
                "source_ref": "csv",
                "format": "csv",
                "text": "姓名,政策\n王某,可申请\n坏行\n",
                "mapping": {"政策": "规则"},
            },
        ).json()["invalid"]
        == 1
    )
    call(
        "POST",
        "/curation/preview",
        "edit",
        body={"source_ref": "x", "format": "csv", "text": 'col\n"broken'},
        expected=422,
    )
    repaired = call(
        "PUT",
        f"/curation/assets/{items[1]['id']}",
        "edit",
        body={"version": 0, "content": "人工补录运营规则"},
    ).json()
    assert repaired["status"] == "pending"
    call(
        "PUT",
        f"/curation/assets/{items[1]['id']}",
        "edit",
        body={"version": 0, "content": "并发覆盖"},
        expected=409,
    )
    other, more = intake(hub, "source-B", data, ["knowledge"], format="jsonl")
    assert other["id"] != b["id"] and more[0]["duplicate_of"] == items[0]["id"]


def test_purpose_separation_rebuild_download_and_withdrawal(hub):
    call, factory, _ = hub
    _, items = intake(
        hub, "policy", "退货需核实条件，不得承诺一定退款。", ["knowledge"]
    )
    item = items[0]
    call(
        "POST",
        f"/curation/assets/{item['id']}/publish",
        "review",
        body={"version": 1, "purpose": "knowledge"},
        expected=409,
    )
    pub = publish(hub, item, "knowledge", {"kind": "policy", "scene": "退货"})
    assert (
        call("GET", "/knowledge/search?q=退货", "one").json()["items"][0][
            "publication_id"
        ]
        == pub
    )
    call(
        "POST",
        f"/curation/assets/{item['id']}/publish",
        "review",
        body={"version": 2, "purpose": "finetune"},
        expected=409,
    )
    call("POST", "/knowledge/rebuild", "review")
    _, cases = intake(hub, "chat", "优惠券以结算规则为准", ["finetune", "assessment"])
    turns = [
        {"role": "user", "content": "能用券吗？"},
        {"role": "assistant", "content": "请核对适用规格和活动时间。"},
    ]
    f = publish(
        hub, cases[0], "finetune", {"kind": "dialogue", "scene": "活动", "turns": turns}
    )
    call(
        "POST",
        f"/curation/assets/{cases[0]['id']}/publish",
        "review",
        body={"version": 2, "purpose": "assessment"},
        expected=409,
    )
    manifest = call("POST", "/datasets", "review", body={}).json()
    assert call("POST", "/datasets", "review", body={}).json()["id"] == manifest["id"]
    result = call(
        "GET",
        f"/datasets/{manifest['id']}/download?split={manifest['entries'][0]['split']}",
        "review",
    )
    assert json.loads(result.content)["messages"] == [
        turns[0] | {"content": "能用券吗?"},
        turns[1],
    ]
    assert result.headers["X-Content-SHA256"]
    call("POST", f"/curation/publications/{f}/withdraw", "review")
    call("GET", f"/datasets/{manifest['id']}/download", "review", expected=409)
    call("POST", f"/curation/publications/{pub}/withdraw", "review")
    assert call("GET", "/knowledge/search?q=退货", "one").json()["items"] == []
    _, old = intake(hub, "old", "已到期的保价规则。", ["knowledge"])
    past = datetime.now(UTC) - timedelta(days=2)
    publish(
        hub,
        old[0],
        "knowledge",
        valid_from=past.isoformat(),
        valid_until=(past + timedelta(days=1)).isoformat(),
    )
    assert not call("GET", "/knowledge/search?q=保价", "one").json()["items"]


def test_training_two_employees_learn_different_weak_skills_and_grading_fallback(hub):
    call, factory, users = hub
    _, items = intake(
        hub,
        "training-sop",
        "核对适用条件再解释活动；退款以订单政策为准。",
        ["staff_learning", "assessment"],
    )
    study = publish(hub, items[0], "staff_learning")
    items[0]["status"] = "approved"
    learn = call(
        "POST",
        f"/training/employees/{users['one']}/learning",
        "boss",
        body={"publication_id": study},
    ).json()
    call("PUT", f"/training/learning/{learn['id']}/complete", "two", expected=404)
    call("PUT", f"/training/learning/{learn['id']}/complete", "one")
    pub = publish(hub, items[0], "assessment")

    def create(label, prompt):
        spec = {
            "publication_id": pub,
            "skill": label,
            "job": "店铺运营",
            "difficulty": "basic",
        }
        q = call(
            "POST",
            "/training/questions",
            "boss",
            body=spec
            | {
                "prompt": prompt,
                "answer": "先核对规则",
                "rubric": ["说清条件"],
                "redlines": ["无条件承诺"],
            },
        ).json()["question_id"]
        call("PUT", f"/training/questions/{q}/approve", "boss")
        return q

    a, b = create("退款", "顾客问能否无条件退款？"), create("活动", "新活动能否叠券？")
    task = call(
        "POST",
        "/training/generation",
        "boss",
        body={"publication_id": pub, "job": "店铺运营", "skill": "退款"},
    ).json()["task_id"]

    def model(instruction, payload, schema):
        if schema == QuestionText:
            assert "material" in payload and "worker" not in payload
            return schema(
                prompt="这次促销订单能否保证退款？",
                answer="按政策核实",
                rubric=["查政策"],
            )
        assert all("13800138000" not in x["response"] for x in payload)
        return Grade(
            scores=[
                {
                    "question_id": x["question_id"],
                    "score": 3 if x["question_id"] == a else 9,
                    "feedback": "请核实政策",
                }
                for x in payload
            ]
        )

    assert cycle(factory, model)
    derived = call("GET", f"/training/generation/{task}", "boss").json()["question_id"]
    call("PUT", f"/training/questions/{derived}/approve", "boss")
    alternate = create("活动", "组合商品在本次活动如何核对优惠？")
    for name in ("one", "two"):
        emp = users[name]
        attempt = call(
            "POST", f"/training/employees/{emp}/attempts", "boss", body={"count": 2}
        ).json()["attempt_id"]
        call(
            "GET",
            f"/training/attempts/{attempt}",
            "two" if name == "one" else "one",
            expected=404,
        )
        questions = call("GET", f"/training/attempts/{attempt}", name).json()[
            "questions"
        ]
        assert [q["id"] for q in questions] == [a, b] and all(
            "answer" not in q and "rubric" not in q for q in questions
        )
        url = f"/training/attempts/{attempt}/submit"
        body = {
            "answers": [
                {"question_id": q["id"], "text": "核实后联系 13800138000"}
                for q in questions
            ]
        }
        call("POST", url, name, body={"answers": body["answers"][:1]}, expected=422)
        call("POST", url, name, body=body)
        call("POST", url, name, body=body)
        if name == "two":
            cycle(
                factory,
                lambda *_: Grade(
                    scores=[{"question_id": a, "score": 7, "feedback": "缺题"}]
                ),
            )
            assert (
                call("GET", f"/training/attempts/{attempt}", name).json()["state"]
                == "manual_needed"
            )
            call("POST", f"/training/attempts/{attempt}/retry-grading", "boss")
        cycle(factory, model)
        if name == "two":
            call(
                "PUT",
                f"/training/attempts/{attempt}/review",
                "outsider",
                body={"scores": [], "reason": "x"},
                expected=422,
            )
            call(
                "PUT",
                f"/training/attempts/{attempt}/review",
                "boss",
                body={
                    "scores": [
                        {"question_id": a, "score": 9, "feedback": "达标"},
                        {"question_id": b, "score": 3, "feedback": "请复习活动条件"},
                    ],
                    "reason": "主管复核实际错误",
                },
            )
        retry = call(
            "POST",
            f"/training/employees/{emp}/attempts",
            "boss",
            body={"kind": "practice"},
        ).json()["attempt_id"]
        actual = call("GET", f"/training/attempts/{retry}", name).json()["questions"]
        assert actual[0]["id"] == (derived if name == "one" else alternate)
    call(
        "GET", f"/training/employees/{users['one']}/progress", "outsider", expected=403
    )
    call("GET", "/training/questions", "one", expected=403)
