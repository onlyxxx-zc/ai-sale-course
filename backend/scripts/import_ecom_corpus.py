# -*- coding: utf-8 -*-
"""清空课程聊天并导入三份电商客服语料。

在 backend 目录执行：

    uv run python scripts/import_ecom_corpus.py --clear
"""
import argparse
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND_ROOT / ".env")
sys.path.insert(0, str(BACKEND_ROOT))

from app.models.database import get_session_local  # noqa: E402
from app.services.ecom_import import import_corpus_files, validate_corpus_files  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--clear",
        action="store_true",
        help="先清空课程聊天、暂存、知识库、考核表，再导入",
    )
    parser.add_argument(
        "--data-root",
        type=Path,
        default=BACKEND_ROOT.parent / "data_raw" / "ecom-inspect",
    )
    parser.add_argument("--dry-run", action="store_true", help="只校验输入文件并计数，不连接数据库")
    args = parser.parse_args()

    try:
        if args.dry_run:
            for file_key, count in validate_corpus_files(args.data_root).items():
                print(f"{file_key}: {count}")
            return
        with get_session_local().begin() as db:
            summary = import_corpus_files(db, args.data_root, replace=args.clear)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"[ERROR] {exc}\n")

    inserted = sum(item["inserted"] for item in summary.values())
    invalid = sum(item["skipped_invalid"] for item in summary.values())
    print(f"[DONE] 新写入会话 {inserted}，跳过无效行 {invalid}")


if __name__ == "__main__":
    main()
