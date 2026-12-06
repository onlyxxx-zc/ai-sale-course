# -*- coding: utf-8 -*-
"""
本地演示与开发启动脚本：
- 读取 backend/.env 中的真实 LLM / Embedding / Vision 配置与固定 JWT 密钥
- 挂载包含完整演示数据的 SQLite 数据库，避免覆盖或清空线上 PostgreSQL
- 注册 SQLite 对 JSONB / BigInteger 的编译兼容钩子
"""
import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
os.chdir(BACKEND_DIR)
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

DEFAULT_DEMO_DB = BACKEND_DIR / "workspace-demo.sqlite"
db_path = Path(os.environ.get("LOCAL_DEMO_DB", str(DEFAULT_DEMO_DB)))
if not db_path.is_file():
    raise FileNotFoundError(f"Demo SQLite database not found: {db_path}")

os.environ["DATABASE_URL"] = "sqlite:///" + db_path.as_posix()
os.environ.setdefault("BACKEND_MODE", "legacy")

from sqlalchemy import BigInteger
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles


@compiles(JSONB, "sqlite")
def _compile_jsonb_sqlite(element, compiler, **kw):
    return "JSON"


@compiles(BigInteger, "sqlite")
def _compile_bigint_sqlite(element, compiler, **kw):
    return "INTEGER"


from app.main import app  # noqa: E402
import uvicorn  # noqa: E402

if __name__ == "__main__":
    port = int(os.environ.get("API_PORT", "8001"))
    uvicorn.run(app, host="127.0.0.1", port=port)
