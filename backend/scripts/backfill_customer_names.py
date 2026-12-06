# -*- coding: utf-8 -*-
"""把会话列表标题从顾客原话改成客户姓名。"""
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))
load_dotenv(BACKEND_ROOT / ".env")

from app.models.database import get_session_local
from app.services.ecom_import import backfill_customer_display_names

if __name__ == "__main__":
    db = get_session_local()()
    try:
        backfill_customer_display_names(db)
    finally:
        db.close()
    print("[DONE] 会话标题已改为客户姓名")
