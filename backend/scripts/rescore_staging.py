# -*- coding: utf-8 -*-
"""把已经进审核台的碎片标成已拒绝，只留能标注的成对对话。"""
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))
load_dotenv(BACKEND_ROOT / ".env")

from app.models.chat import StagingConversation
from app.models.database import get_session_local
from app.services.ecom_clean import assess_turns

if __name__ == "__main__":
    db = get_session_local()()
    kept = rejected = 0
    try:
        query = db.query(StagingConversation).filter(StagingConversation.human_category.is_(None))
        for row in query.yield_per(500):
            verdict = assess_turns(row.conversation_json or [])
            row.auto_category = verdict.category
            row.auto_quality_score = verdict.score
            row.auto_flags = {"reason": verdict.reason, "filtered_before_review": not verdict.useful}
            row.status = "pending" if verdict.useful else "rejected"
            if verdict.useful:
                kept += 1
            else:
                rejected += 1
            if (kept + rejected) % 2000 == 0:
                db.commit()
                print(f"[INFO] 已处理 {kept + rejected}，保留 {kept}，拒绝 {rejected}")
        db.commit()
    finally:
        db.close()
    print(f"[DONE] 保留待审核 {kept}，自动拒绝 {rejected}")
