import argparse
import getpass
import re
import sys
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import get_settings  # noqa: E402
from app.models.database import get_session_local  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services.auth import hash_password  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Create or disable a project pilot account.")
    parser.add_argument("action", choices=("create", "disable"))
    parser.add_argument("username")
    parser.add_argument("--role", choices=("admin", "editor", "reviewer", "trainer", "user"), default="user")
    args = parser.parse_args()
    if get_settings().backend_mode not in ("pilot", "hub"):
        parser.error("Use BACKEND_MODE=pilot or hub with the intended database.")
    if not re.fullmatch(r"[A-Za-z0-9_.-]{3,50}", args.username):
        parser.error("Invalid username (3 to 50 letters, digits, or ._-).")
    if args.action == "create":
        password = getpass.getpass("Password: ")
        if password != getpass.getpass("Confirm password: ") or not 12 <= len(password.encode()) <= 72:
            parser.error("Passwords must match and contain 12 to 72 UTF-8 bytes.")
        try:
            with get_session_local().begin() as db:
                db.add(User(username=args.username, hashed_password=hash_password(password),
                            role=args.role, is_active=True))
        except IntegrityError:
            parser.error("Username already exists.")
    else:
        with get_session_local().begin() as db:
            user = db.scalar(select(User).where(User.username == args.username))
            if user is None:
                parser.error("Username does not exist.")
            user.is_active = False
    print(f"{args.action}: {args.username}")


if __name__ == "__main__":
    main()
