# -*- coding: utf-8 -*-
"""清空课程会话表，写入三份电商客服语料。"""
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session as DBSession

from app.models.chat import Contact, RawChat, Session
from app.services.ecom_corpus import (
    AGENT_NAME,
    AGENT_WXID,
    CUSTOMER_GIVEN_NAMES,
    CUSTOMER_NAME,
    CUSTOMER_SURNAMES,
    CUSTOMER_WXID,
    QINGSHAN_AS_FILE,
    QINGSHAN_AS_SOURCE,
    QINGSHAN_CS_FILE,
    QINGSHAN_CS_SOURCE,
    SHOP_DEV_FILE,
    SHOP_TEST_FILE,
    SHOP_TRAIN_FILE,
    DialogueRecord,
    iter_qingshan_records,
    iter_shop_records,
)

COURSE_TABLES = (
    "quiz_attempts",
    "quizzes",
    "knowledge_articles",
    "knowledge_chunks",
    "labeled_conversations",
    "custom_conversations",
    "staging_conversations",
    "raw_chats",
    "sessions",
    "contacts",
)


def clear_course_tables(db: DBSession) -> list[str]:
    """清空课程聊天及其派生表。不碰 students、materials、users。"""
    present = set(inspect(db.get_bind()).get_table_names())
    cleared = []
    dialect = db.get_bind().dialect.name
    cleared = [table for table in COURSE_TABLES if table in present]
    if dialect == "postgresql" and cleared:
        db.execute(text(f"TRUNCATE TABLE {', '.join(cleared)} RESTART IDENTITY"))
    elif dialect != "postgresql":
        for table in cleared:
            db.execute(text(f"DELETE FROM {table}"))
    return cleared


def _ensure_people(db: DBSession) -> None:
    existing = {
        row[0]
        for row in db.query(Contact.wxid).filter(Contact.wxid.in_([AGENT_WXID, CUSTOMER_WXID]))
    }
    if CUSTOMER_WXID not in existing:
        db.add(Contact(
            wxid=CUSTOMER_WXID,
            nickname=CUSTOMER_NAME,
            display_name=CUSTOMER_NAME,
            is_chatroom=False,
        ))
    if AGENT_WXID not in existing:
        db.add(Contact(
            wxid=AGENT_WXID,
            nickname=AGENT_NAME,
            display_name=AGENT_NAME,
            is_chatroom=False,
        ))
    db.flush()


def _insert_batch(db: DBSession, records: list[DialogueRecord]) -> int:
    if not records:
        return 0
    ids = [item.session_id for item in records]
    found = {
        row[0]
        for row in db.query(Session.session_id).filter(Session.session_id.in_(ids))
    }
    fresh = [item for item in records if item.session_id not in found]
    if not fresh:
        return 0
    db.execute(Session.__table__.insert(), [
        {
            "session_id": item.session_id,
            "display_name": item.display_name,
            "is_chatroom": False,
            "last_message": item.last_message,
            "last_time": item.last_time,
            "message_count": 2,
        }
        for item in fresh
    ])
    messages = []
    for item in fresh:
        messages.append({
            "local_id": 1,
            "session_id": item.session_id,
            "sender_wxid": CUSTOMER_WXID,
            "sender_name": item.display_name,
            "content": item.user_text,
            "msg_type": 1,
            "is_sender": False,
            "timestamp": item.user_time,
            "extra_data": item.extra,
            "source_db": "DATASET",
            "status": "pending",
            "auto_category": item.auto_category,
        })
        messages.append({
            "local_id": 2,
            "session_id": item.session_id,
            "sender_wxid": AGENT_WXID,
            "sender_name": AGENT_NAME,
            "content": item.agent_text,
            "msg_type": 1,
            "is_sender": True,
            "timestamp": item.agent_time,
            "extra_data": item.extra,
            "source_db": "DATASET",
            "status": "pending",
            "auto_category": item.auto_category,
        })
    db.execute(RawChat.__table__.insert(), messages)
    return len(fresh)


def backfill_customer_display_names(db: DBSession) -> None:
    """把已导入会话的标题从顾客原话改成稳定客户姓名。"""
    surnames = "ARRAY[" + ",".join(f"'{name}'" for name in CUSTOMER_SURNAMES) + "]"
    given_names = "ARRAY[" + ",".join(f"'{name}'" for name in CUSTOMER_GIVEN_NAMES) + "]"
    given_count = len(CUSTOMER_GIVEN_NAMES)
    surname_count = len(CUSTOMER_SURNAMES)
    db.execute(text(f"""
        UPDATE sessions
        SET display_name = (
            ({surnames})[1 + ((split_part(session_id, '#', 2)::int / {given_count}) % {surname_count})]
            || ({given_names})[1 + (split_part(session_id, '#', 2)::int % {given_count})]
        )
        WHERE position('#' in session_id) > 0
          AND split_part(session_id, '#', 2) ~ '^[0-9]+$'
    """))
    db.execute(text("""
        UPDATE raw_chats AS message
        SET sender_name = session.display_name
        FROM sessions AS session
        WHERE message.session_id = session.session_id
          AND message.is_sender = false
          AND message.source_db = 'DATASET'
    """))
    db.commit()


def import_records(db: DBSession, records, batch_size: int = 1000, *, strict: bool = False) -> dict:
    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    _ensure_people(db)
    inserted = 0
    skipped_invalid = 0
    seen = 0
    batch: list[DialogueRecord] = []
    for line_no, record in records:
        seen += 1
        if record is None:
            if strict:
                raise ValueError(f"语料第 {line_no} 条不符合格式，替换已取消")
            skipped_invalid += 1
            continue
        batch.append(record)
        if len(batch) >= batch_size:
            inserted += _insert_batch(db, batch)
            batch = []
            if inserted and inserted % 20000 == 0:
                print(f"[INFO] 已写入 {inserted} 个会话")
    inserted += _insert_batch(db, batch)
    return {
        "seen": seen,
        "inserted": inserted,
        "skipped_existing": seen - skipped_invalid - inserted,
        "skipped_invalid": skipped_invalid,
    }


def corpus_jobs(data_root: Path) -> tuple:
    return (
        (data_root / "ecom-cs" / SHOP_TRAIN_FILE, SHOP_TRAIN_FILE, "shop"),
        (data_root / "ecom-cs" / SHOP_DEV_FILE, SHOP_DEV_FILE, "shop"),
        (data_root / "ecom-cs" / SHOP_TEST_FILE, SHOP_TEST_FILE, "shop"),
        (data_root / "qingshan-cs" / "data.jsonl", QINGSHAN_CS_FILE, "cs"),
        (data_root / "qingshan-as" / "data.jsonl", QINGSHAN_AS_FILE, "as"),
    )


def _records(handle, file_key: str, kind: str):
    if kind == "shop":
        return iter_shop_records(handle, file_key)
    return iter_qingshan_records(handle, file_key, QINGSHAN_CS_SOURCE if kind == "cs" else QINGSHAN_AS_SOURCE)


def validate_corpus_files(data_root: Path) -> dict[str, int]:
    counts = {}
    for path, file_key, kind in corpus_jobs(data_root):
        count = 0
        with path.open(encoding="utf-8") as handle:
            for line_no, record in _records(handle, file_key, kind):
                if record is None:
                    raise ValueError(f"{file_key} 第 {line_no} 条不符合格式")
                count += 1
        if not count:
            raise ValueError(f"{file_key} 没有可用记录")
        counts[file_key] = count
    return counts


def import_corpus_files(db: DBSession, data_root: Path, batch_size: int = 1000, *,
                        replace: bool = False) -> dict:
    """Validate and replace/import in one database transaction owned by the caller."""
    expected = validate_corpus_files(data_root)
    if replace:
        clear_course_tables(db)
    summary = {}
    for path, file_key, kind in corpus_jobs(data_root):
        print(f"[INFO] 导入 {path}")
        with path.open(encoding="utf-8") as handle:
            stats = import_records(db, _records(handle, file_key, kind), batch_size=batch_size, strict=True)
        if stats["seen"] != expected[file_key]:
            raise ValueError(f"导入时 {file_key} 的记录数发生变化，操作已取消")
        summary[file_key] = stats
    return summary
