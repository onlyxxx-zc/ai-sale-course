import json
from contextlib import contextmanager

import pytest
import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import JSON, create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.models.chat import (
    Contact, CustomConversation, KnowledgeArticle, KnowledgeChunk, LabeledConversation,
    RawChat, Session as ChatSession, StagingConversation,
)
from app.models.database import get_db
from app.routers import admin, chats, export
from app.services.weflow_import import fetch_weflow_api_sessions, sync_weflow_api_sessions
from app.services import weflow_voice


@pytest.fixture
def db(monkeypatch):
    monkeypatch.setattr(RawChat.__table__.c.extra_data, "type", JSON())
    monkeypatch.setattr(RawChat.__table__.c.auto_flags, "type", JSON())
    for key in ("conversation_json", "source_message_ids", "auto_flags"):
        monkeypatch.setattr(StagingConversation.__table__.c[key], "type", JSON())
    for key in ("conversation_json", "tags"):
        monkeypatch.setattr(CustomConversation.__table__.c[key], "type", JSON())
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    for model in (Contact, RawChat, ChatSession, StagingConversation, CustomConversation):
        model.__table__.create(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


def response(payload, status=200):
    result = requests.Response()
    result.status_code = status
    result._content = json.dumps(payload).encode()
    return result


def test_lite_lists_authorized_sessions_across_filtered_pages(monkeypatch):
    calls = []

    def send(self, method, url, **kwargs):
        calls.append((method, url))
        assert kwargs["headers"]["Authorization"] == "Bearer test-only"
        assert not kwargs.get("params")
        if method == "GET":
            return response({"version": "1", "capabilities": [{"operation": "conversations.list"}]})
        query = kwargs["json"]
        assert query["operation"] == "conversations.list"
        assert query["input"]["limit"] <= 200
        if not query["input"].get("cursor"):
            # Lite can return an empty page after filtering by authorized conversation IDs.
            return response({"data": {"items": [], "nextCursor": "second"}})
        assert query["input"]["cursor"] == "second"
        return response({"data": {"items": [{"id": "room", "displayName": "测试群", "kind": 2}]}})

    monkeypatch.setattr(requests.Session, "request", send)
    sessions = fetch_weflow_api_sessions("http://127.0.0.1:5031/api/v1/", "test-only", 300)
    assert [(item["display_name"], item["is_chatroom"]) for item in sessions] == [("测试群", True)]
    assert calls == [
        ("GET", "http://127.0.0.1:5031/v1/capabilities"),
        ("POST", "http://127.0.0.1:5031/v1/query"),
        ("POST", "http://127.0.0.1:5031/v1/query"),
    ]


def test_resync_recovers_both_nicknames_for_old_messages(monkeypatch, db):
    stamp = 1780000000123
    incoming, outgoing = [
        {"id": str(index), "conversationId": "peer", "sentAtUnixMs": str(stamp + index),
         "senderId": sender, "kind": "text", "text": "示例消息", "direction": index}
        for index, sender in ((1, "peer"), (2, "owner"))
    ]
    allow_account = False

    def send(self, method, url, **kwargs):
        if method == "GET":
            operations = ["messages.list", "accounts.list"] if allow_account else ["messages.list"]
            return response({"capabilities": [{"operation": name} for name in operations]})
        if kwargs["json"]["operation"] == "accounts.list":
            assert kwargs["json"]["input"] == {}
            return response({"data": {"items": [{"id": "owner", "displayName": "本人昵称"}]}})
        return response({"data": {"items": [incoming, outgoing]}})

    monkeypatch.setattr(requests.Session, "request", send)
    args = dict(
        base_url="http://127.0.0.1:5031", token="test", sessions=[{"session_id": "peer", "display_name": "朋友昵称"}],
        start_time=stamp // 1000, end_time=stamp // 1000 + 1, auto_preprocess=False,
    )
    assert sync_weflow_api_sessions(db, **args)["messages_inserted"] == 2
    assert db.query(RawChat).filter_by(is_sender=True).one().sender_name == "owner"
    allow_account = True
    assert sync_weflow_api_sessions(db, **args)["messages_inserted"] == 0
    app = FastAPI()
    app.include_router(chats.router)
    app.dependency_overrides[get_db] = lambda: db
    history = TestClient(app).get("/api/chats/history/peer").json()["items"]
    assert [(item["sender_name"], item["is_sender"]) for item in history] == [
        ("朋友昵称", False), ("本人昵称", True),
    ]


def test_delete_imported_session_is_authenticated_and_removes_only_its_derived_content(monkeypatch, db):
    for model, fields in (
        (KnowledgeChunk, ("source_ids", "keywords", "entities")),
        (KnowledgeArticle, ("key_points",)),
        (LabeledConversation, ("conversation_json", "source_message_ids", "auto_flags")),
    ):
        for name in fields:
            monkeypatch.setattr(model.__table__.c[name], "type", JSON())
        model.__table__.create(db.get_bind())
    timestamp = 1790000000
    db.add_all([
        ChatSession(session_id="imported", last_time=timestamp),
        ChatSession(session_id="mixed", last_time=timestamp),
        RawChat(session_id="imported", source_db="weflow_lite", msg_type=1, timestamp=timestamp),
        RawChat(session_id="mixed", source_db="weflow_lite", msg_type=1, timestamp=timestamp),
        RawChat(session_id="mixed", source_db="another_source", msg_type=1, timestamp=timestamp),
        StagingConversation(session_id="imported", original_text="example"),
        LabeledConversation(session_id="imported", conversation_text="example"),
        KnowledgeChunk(session_id="imported", content_block="example"),
        KnowledgeChunk(session_id="mixed", content_block="example"),
        KnowledgeArticle(source_session_id="imported", scene="example", customer_says="example", recommended_response="example"),
    ])
    db.commit()
    app = FastAPI()
    app.include_router(chats.router)
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    endpoint = "/api/chats/sessions"
    assert client.delete(f"{endpoint}/imported").status_code == 401
    app.dependency_overrides[chats.get_current_user] = lambda: object()
    assert client.delete(f"{endpoint}/mixed").status_code == 409
    assert client.delete(f"{endpoint}/imported").json() == {"messages_deleted": 1}
    assert client.get(f"{endpoint}/imported").status_code == 404
    assert db.query(RawChat).count() == 2
    assert db.query(StagingConversation).count() == 0
    assert db.query(LabeledConversation).count() == 0
    assert db.query(KnowledgeArticle).count() == 0
    assert db.query(KnowledgeChunk).one().session_id == "mixed"


def test_lite_sync_reaches_new_messages_after_overlap_and_keeps_direction(monkeypatch, db):
    stamp = 1780000000123
    source = [
        {"id": "received-7", "conversationId": "wxid_test", "sentAtUnixMs": str(stamp),
         "senderId": "wxid_test", "kind": "text", "text": "客户消息", "direction": 1},
        {"id": "sent-7", "conversationId": "wxid_test", "sentAtUnixMs": str(stamp),
         "senderId": "wxid_self", "kind": "text", "text": "客服回复", "direction": 2},
        {"id": "sent-8", "conversationId": "wxid_test", "sentAtUnixMs": str(stamp + 5),
         "senderId": "wxid_self", "kind": "text", "text": "继续回复", "direction": 2},
    ]
    starts = []

    def send(self, method, url, **kwargs):
        if method == "GET":
            return response({"version": "1", "capabilities": [{"operation": "messages.list"}]})
        assert url.endswith("/v1/query")
        query = kwargs["json"]
        assert query["operation"] == "messages.list"
        params = query["input"]
        assert params["conversationId"] == "wxid_test"
        start = params.get("startTimeUnixMs")
        starts.append(start)
        allowed = [item for item in source if start is None or int(item["sentAtUnixMs"]) >= start]
        offset = int(params.get("cursor", 0))
        next_cursor = str(offset + 1) if offset + 1 < len(allowed) else ""
        return response({"data": {"items": allowed[offset:offset + 1], "nextCursor": next_cursor}})

    monkeypatch.setattr(requests.Session, "request", send)
    args = dict(
        base_url="http://127.0.0.1:5031", token="test-only",
        sessions=[{"session_id": "wxid_test", "display_name": "测试会话"}],
        limit_per_session=1, auto_preprocess=False,
    )
    assert sync_weflow_api_sessions(db, **args)["messages_inserted"] == 1
    assert sync_weflow_api_sessions(db, **args)["messages_inserted"] == 1
    assert sync_weflow_api_sessions(db, **args)["messages_inserted"] == 1
    repeat = sync_weflow_api_sessions(db, **args)
    assert repeat["messages_inserted"] == 0
    assert repeat["messages_skipped_duplicate"] == 1
    assert starts == [None, stamp, stamp, stamp, stamp, stamp, stamp + 5]
    rows = db.query(RawChat).order_by(RawChat.id).all()
    assert [(r.content, r.is_sender, r.timestamp) for r in rows] == [
        ("客户消息", False, stamp // 1000),
        ("客服回复", True, stamp // 1000),
        ("继续回复", True, stamp // 1000),
    ]


def test_lite_permission_failure_does_not_fall_back_to_old_routes(monkeypatch, db):
    def send(self, method, url, **kwargs):
        if url.endswith("/v1/capabilities"):
            return response({"version": "1", "capabilities": [{"operation": "conversations.list"}]})
        assert url.endswith("/v1/query")
        return response({"error": {"code": "SCOPE_DENIED"}}, 403)

    monkeypatch.setattr(requests.Session, "request", send)
    with pytest.raises(RuntimeError, match="消息分页"):
        sync_weflow_api_sessions(
            db, base_url="http://127.0.0.1:5031", token="test-only",
            sessions=[{"session_id": "wxid_test"}], auto_preprocess=False,
        )
    assert db.query(RawChat).count() == 0


def test_legacy_weflow_still_uses_get_routes_when_lite_is_absent(monkeypatch, db):
    def send(self, method, url, **kwargs):
        assert method == "GET"
        if url.endswith(("/v1/capabilities", "/sessions/wxid_test/messages")):
            return response({"error": {"code": "NOT_FOUND"}}, 404)
        if url.endswith("/api/v1/sessions"):
            return response({"sessions": [{"talker": "wxid_test", "nickName": "客户"}]})
        assert url.endswith("/api/v1/messages")
        assert kwargs["params"]["talker"] == "wxid_test"
        return response({"messages": [{"id": "42", "content": "测试", "createTime": 1780000000}]})

    monkeypatch.setattr(requests.Session, "request", send)
    base = "http://127.0.0.1:5031"
    sessions = fetch_weflow_api_sessions(base, "test-only")
    assert sessions[0]["display_name"] == "客户"
    result = sync_weflow_api_sessions(
        db, base_url=base, token="test-only", sessions=sessions, auto_preprocess=False,
    )
    assert result["messages_inserted"] == 1
    assert db.query(RawChat).one().msg_server_id == 42


def test_file_preview_import_and_chat_list_share_contact_and_date_selection(db):
    app = FastAPI()
    app.include_router(admin.router)
    app.include_router(chats.router)
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    start = 1748736000  # History before the default chat list time floor.
    end = start + 86400

    def upload():
        rows = [
            {"talker": "a", "text": "before", "timestamp": start - 1, "id": 1},
            {"talker": "a", "text": "start", "timestamp": start, "id": 2},
            {"talker": "a", "text": "last second", "timestamp": end - 1, "id": 3},
            {"talker": "a", "text": "after", "timestamp": end, "id": 4},
            {"talker": "a", "text": "date missing", "id": 5},
            {"talker": "b", "text": "unselected", "timestamp": start, "id": 6},
        ]
        return {"files": ("wechat.json", json.dumps(rows), "application/json")}

    preview = client.post("/api/admin/import/weflow/file/preview", files=upload())
    assert preview.status_code == 200
    assert {row["session_id"]: row["message_count"] for row in preview.json()["sessions"]} == {"a": 5, "b": 1}
    assert db.query(RawChat).count() == 0
    result = client.post("/api/admin/import/weflow/file", files=upload(), data={
        "session_ids": ["a"], "start_time": start, "end_time": end, "auto_preprocess": "false",
    })
    assert result.status_code == 200, result.text
    assert result.json()["stats"]["messages_inserted"] == 2
    session_list = client.get("/api/chats/sessions", params={"corpus": "weflow"})
    assert [row["session_id"] for row in session_list.json()["items"]] == ["a"]
    history = client.get("/api/chats/history/a")
    assert [row["content"] for row in history.json()["items"]] == ["start", "last second"]


def test_lite_date_range_is_forwarded_and_can_backfill(monkeypatch, db):
    start, end = 1748736000, 1748822400

    def send(self, method, url, **kwargs):
        if method == "GET":
            return response({"capabilities": [{"operation": "messages.list"}]})
        params = kwargs["json"]["input"]
        assert params["startTimeUnixMs"] == start * 1000
        assert params["endTimeUnixMs"] == end * 1000 - 1
        return response({"data": {"items": [
            {"id": "within", "conversationId": "wxid_test", "sentAtUnixMs": str(end * 1000 - 1),
             "kind": "text", "text": "last millisecond", "direction": 1},
        ]}})

    from app.services.weflow_import import _LITE_SOURCE
    db.add(RawChat(session_id="wxid_test", source_db=_LITE_SOURCE, timestamp=end + 1000, msg_server_id=99,
                   extra_data={"weflow_sent_at_ms": (end + 1000) * 1000}))
    db.commit()
    monkeypatch.setattr(requests.Session, "request", send)
    result = sync_weflow_api_sessions(
        db, base_url="http://127.0.0.1:5031", token="test-only", sessions=[{"session_id": "wxid_test"}],
        auto_preprocess=False, start_time=start, end_time=end,
    )
    assert result["messages_inserted"] == 1
    assert db.query(RawChat).filter(RawChat.content == "last millisecond").one().timestamp == end - 1


def test_lite_resync_adds_available_voice_transcript_without_replacing_original(monkeypatch, db):
    stamp = 1780000000123
    voice = {
        "id": "voice-7", "conversationId": "wxid_test", "sentAtUnixMs": str(stamp),
        "senderId": "wxid_test", "kind": "voice", "text": "[语音]", "direction": 1,
    }

    def send(self, method, url, **kwargs):
        if method == "GET":
            return response({"capabilities": [{"operation": "messages.list"}]})
        reply = {
            "id": "message-8", "conversationId": "wxid_test", "sentAtUnixMs": str(stamp + 5000),
            "kind": "text", "text": "今天下午发货", "direction": 2,
        }
        return response({"data": {"items": [voice, reply]}})

    monkeypatch.setattr(requests.Session, "request", send)
    args = dict(
        base_url="http://127.0.0.1:5031", token="test-only",
        sessions=[{"session_id": "wxid_test"}], start_time=stamp // 1000, end_time=stamp // 1000 + 10,
    )
    assert sync_weflow_api_sessions(db, **args)["voice_transcripts_imported"] == 0
    voice["voiceTranscript"] = "我的手机号是 13800000000，请问多久发货？"
    updated = sync_weflow_api_sessions(db, **args)
    assert updated["voice_transcripts_imported"] == 1
    assert updated["messages_inserted"] == 0
    assert sync_weflow_api_sessions(db, **args)["voice_transcripts_imported"] == 0
    stored = db.query(RawChat).filter_by(msg_type=34).one()
    assert stored.content == "[语音]"
    assert chats.MessageResponse.model_validate(stored).voice_transcript == voice["voiceTranscript"]
    staged = db.query(StagingConversation).one()
    assert staged.status == "pending"
    assert "【手机号】" in staged.cleaned_text
    assert "13800000000" not in staged.cleaned_text


def test_self_built_corpus_lists_authored_conversations_and_their_history(db):
    row = CustomConversation(
        title="自建退货问答", description="七天退货",
        conversation_json=[{"role": "user", "content": "能退吗？"}, {"role": "assistant", "content": "可以。"}],
    )
    db.add_all([row, ChatSession(session_id="demo-old", display_name="旧语料", last_time=1780000000)])
    db.commit()
    app = FastAPI()
    app.include_router(chats.router)
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    result = client.get("/api/chats/sessions", params={"corpus": "custom", "search": "退货"}).json()
    sid = f"custom:{row.id}"
    assert result["total"] == 1
    assert result["items"][0]["session_id"] == sid
    assert client.get(f"/api/chats/sessions/{sid}").json()["display_name"] == row.title
    history = client.get(f"/api/chats/history/{sid}", params={"page_size": 1}).json()
    assert history["items"][0]["content"] == "可以。"
    assert history["items"][0]["is_sender"] is True
    assert history["has_more"] is True


def test_weflow_review_source_keeps_old_imports_and_excludes_other_conversations(db):
    db.add_all([
        RawChat(session_id="wxid_review", source_db="weflow_lite", msg_type=1, timestamp=1748736000),
        StagingConversation(session_id="wxid_review", status="pending", start_time=1748736000, original_text="示例"),
        StagingConversation(session_id="wxid_review", status="rejected", start_time=1748736000, original_text="示例"),
        StagingConversation(session_id="legacy_review", status="pending", start_time=1790000000, original_text="示例"),
    ])
    db.commit()
    app = FastAPI()
    app.include_router(admin.router)
    app.dependency_overrides[get_db] = lambda: db
    client = TestClient(app)
    route = "/api/admin/staging/list"
    assert client.get(route).json()["total"] == 2
    weflow = client.get(route, params={"source": "weflow"}).json()
    assert weflow["total"] == 1
    assert weflow["items"][0]["session_id"] == "wxid_review"
    assert client.get(route, params={"source": "weflow", "status": "rejected"}).json()["total"] == 1


def test_export_preview_stats_respect_category_and_custom_toggle(db):
    turns = [{"role": "user", "content": "什么时候发货？"}, {"role": "assistant", "content": "今天下午发货。"}]
    db.add_all([
        StagingConversation(session_id="review1", status="approved", auto_category="qa", original_text="示例", conversation_json=turns),
        StagingConversation(session_id="review2", status="approved", auto_category="sales", original_text="示例", conversation_json=turns),
        CustomConversation(category="qa", is_active=True, conversation_json=turns),
        CustomConversation(category="sales", is_active=True, conversation_json=turns),
    ])
    db.commit()
    config = {"db": db, "limit": 10}
    with_custom = export.preview_labeled_export(export.LabeledExportConfig(format="alpaca", categories=["qa"]), **config)
    reviewed = export.preview_labeled_export(
        export.LabeledExportConfig(format="alpaca", categories=["qa"], include_custom=False), **config,
    )
    assert with_custom["statistics"]["by_category"] == {"qa": 2}
    assert with_custom["statistics"]["total"] == 2
    assert reviewed["statistics"]["by_category"] == {"qa": 1}
    assert reviewed["statistics"]["price_filtered"] == 0


def test_batch_import_fetches_audio_from_local_service_and_updates_selected_original(monkeypatch, db):
    stamp = 1790000000123
    task_id = "cabf72ab-01cc-44e9-8bb8-2fc6e6e9185d"
    imported = RawChat(
        session_id="wxid_test", sender_wxid="wxid_test", timestamp=stamp // 1000, msg_type=34,
        source_db="weflow_lite", content="[语音]", msg_server_id=11,
        extra_data={"weflow_raw_id": "voice-A", "weflow_sent_at_ms": stamp},
    )
    db.add(imported)
    db.commit()

    @contextmanager
    def session():
        yield db

    monkeypatch.setattr(weflow_voice, "get_session_local", lambda: session)
    voice_document = json.dumps({"conversation": {"id": "wxid_test"}, "messages": [
        {"id": "voice-A", "conversation_id": "wxid_test", "sender_id": "wxid_test", "sent_at_unix_ms": stamp,
         "kind": "voice", "platform_message_id": "1234567890123456789", "refs": [{"kind": "voice", "uri": "voice/clip.wav"}]},
    ]}).encode()
    files = {"a" * 64: voice_document, "b" * 64: b"test-audio"}
    calls = []
    task_keys = []
    monkeypatch.setattr(weflow_voice, "sleep", lambda _: None)

    def send(self, method, url, **kwargs):
        endpoint = url.removeprefix("http://127.0.0.1:5031")
        calls.append(endpoint)
        assert kwargs["headers"]["Authorization"] == "Bearer local-test"
        if endpoint == "/v1/capabilities":
            return response({"capabilities": [{"operation": "exports.start"}]})
        if endpoint == "/v1/tasks":
            assert method == "POST"
            assert kwargs["json"]["input"]["conversationIds"] == ["wxid_test"]
            assert kwargs["json"]["input"]["media"] == ["voice"]
            task_keys.append(kwargs["json"]["idempotencyKey"])
            if len(task_keys) == 1:
                raise requests.ReadTimeout("response lost after submission")
            return response({"id": task_id}, 202)
        if endpoint == f"/v1/tasks/{task_id}":
            return response({"state": "completed"})
        if endpoint.endswith("/result"):
            return response({"files": [
                {"name": "session/weflow.json", "id": "a" * 64, "size": len(voice_document)},
                {"name": "session/voice/clip.wav", "id": "b" * 64, "size": len(files["b" * 64])},
            ]})
        payload = response({})
        payload._content = files[endpoint.rsplit("/", 1)[1]]
        payload._content_consumed = True
        return payload

    monkeypatch.setattr(requests.Session, "request", send)

    def recognize(path):
        assert path.read_bytes() == b"test-audio"
        return "这个型号还有库存吗？"

    monkeypatch.setattr(weflow_voice, "_recognize", recognize)
    options = admin.WeFlowSyncRequest(token="local-test", sessions=[{"session_id": "wxid_test"}], auto_preprocess=False)
    stats = weflow_voice.transcribe_sessions(options, lambda _: None)
    assert stats == {"total": 1, "transcribed": 1, "unavailable": 0, "failed": 0, "issues": {}}
    assert len(task_keys) == 2 and task_keys[0] == task_keys[1]
    assert db.query(RawChat).one().voice_transcript == "这个型号还有库存吗？"
    assert db.query(RawChat).one().content == "[语音]"
    prior_calls = len(calls)
    assert weflow_voice.transcribe_sessions(options, lambda _: None)["total"] == 0
    assert len(calls) == prior_calls


def test_native_voice_without_a_matching_message_id_does_not_reuse_another_voice():
    from types import SimpleNamespace

    stamp = 1790000000
    row = SimpleNamespace(timestamp=stamp, sender_wxid="peer", extra_data={"weflow_raw_id": "a"})
    other = SimpleNamespace(
        timestamp=stamp, sender_wxid="peer", extra_data={"weflow_raw_id": "b", "weflow_lite_export": True},
    )
    assert list(weflow_voice._match_messages([row], [("conversation.json", other)])) == []
