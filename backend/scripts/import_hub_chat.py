import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.config import get_settings
from app.models.database import get_session_local
from app.models.chat import RawChat
from app.models.user import User
from app.hub.curation import ImportRequest, ingest, read_records
from app.services.curation import MAX_BYTES


def main():
    parser = argparse.ArgumentParser(
        description="Migrate explicitly selected chat sessions into the hub."
    )
    parser.add_argument("--session", action="append", required=True)
    parser.add_argument(
        "--origin", required=True, choices=["business", "public", "demo"]
    )
    parser.add_argument(
        "--source", required=True, help="Stable, non-personal source alias"
    )
    parser.add_argument(
        "--split", choices=["unsplit", "train", "dev", "test"], required=True
    )
    parser.add_argument(
        "--allow",
        action="append",
        default=[],
        choices=["knowledge", "finetune", "staff_learning", "assessment"],
    )
    parser.add_argument("--actor", required=True, help="Hub admin/editor account")
    parser.add_argument(
        "--apply", action="store_true", help="Default is a read-only inventory"
    )
    args = parser.parse_args()
    settings = get_settings()
    source_url = os.environ.get("HUB_SOURCE_DATABASE_URL")
    if (
        settings.backend_mode != "hub"
        or not source_url
        or make_url(source_url).get_backend_name() != "postgresql"
    ):
        parser.error(
            "Set BACKEND_MODE=hub and HUB_SOURCE_DATABASE_URL for a read-only PostgreSQL source"
        )
    src, dst = make_url(source_url), make_url(settings.database_url)
    if (src.host, src.port or 5432, src.database) == (
        dst.host,
        dst.port or 5432,
        dst.database,
    ):
        parser.error("Source and destination must be separate databases")
    engine = create_engine(source_url, hide_parameters=True)
    try:
        with Session(engine) as old, get_session_local()() as hub:
            old.execute(
                text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            )
            actor = hub.scalar(
                select(User).where(
                    User.username == args.actor,
                    User.role.in_(["editor", "admin"]),
                    User.is_active.is_(True),
                )
            )
            if not actor:
                parser.error("Active hub editor/admin account required")
            for sid in dict.fromkeys(args.session):
                rows = old.execute(
                    select(RawChat.id, RawChat.content, RawChat.is_sender)
                    .where(RawChat.session_id == sid, RawChat.msg_type == 1)
                    .order_by(RawChat.timestamp, RawChat.id)
                ).all()
                if not rows:
                    parser.error("Selected session has no text messages")
                actual_split = args.split
                for prefix, original in (
                    ("dev_clean_v2.jsonl#", "dev"),
                    ("test_clean_v2.jsonl#", "test"),
                    ("train_clean_v2_small.jsonl#", "train"),
                ):
                    if sid.startswith(prefix):
                        actual_split = original
                turns = [
                    {
                        "source_message_id": r.id,
                        "role": "assistant"
                        if r.is_sender
                        else "user"
                        if r.is_sender is False
                        else "unknown",
                        "content": r.content or "",
                    }
                    for r in rows
                ]
                raw = json.dumps(
                    {"source_session_id": sid, "messages": turns}, ensure_ascii=False
                ).encode()
                if len(raw) > MAX_BYTES:
                    parser.error(
                        "Selected session exceeds intake limit; split into excerpts with a shared group_ref"
                    )
                alias = (
                    args.source + "-" + hashlib.sha256(sid.encode()).hexdigest()[:20]
                )
                req = ImportRequest(
                    source_ref=alias,
                    group_ref=alias,
                    origin=args.origin,
                    split=actual_split,
                    format="jsonl",
                    text="local migration",
                    allowed_uses=args.allow,
                )
                _, parsed = read_records(raw, "jsonl", {})
                if any(r.error for r in parsed):
                    parser.error("Selected conversation requires bounded excerpts")
                result = ingest(hub, actor.id, req, raw, parsed) if args.apply else {}
                print(
                    json.dumps(
                        {
                            "source_ref": alias,
                            "message_count": len(rows),
                            "split": actual_split,
                            "batch_id": result.get("id"),
                        }
                    )
                )
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
