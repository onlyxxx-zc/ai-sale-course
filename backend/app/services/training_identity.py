"""Authenticate a workspace user's request at the separate training service."""

import secrets
from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from jose import JWTError, jwt
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.deps import get_current_user, security
from app.models.database import get_db
from app.models.user import User

ISSUER = "sales-workspace"
AUDIENCE = "staff-training"


def sign_identity(user: User, method: str, path: str, key: str) -> str:
    return jwt.encode(
        {
            "iss": ISSUER, "aud": AUDIENCE, "sub": str(user.id),
            "exp": datetime.now(UTC) + timedelta(seconds=30),
            "username": user.username, "nickname": user.nickname, "role": user.role,
            "method": method, "path": path,
        },
        key,
        algorithm="HS256",
    )


def _find_or_create_account(db: Session, claims: dict) -> User:
    from app.hub.models import WorkspaceIdentity

    workspace_id = int(claims["sub"])
    link = db.get(WorkspaceIdentity, workspace_id)
    if link is None:
        username = claims["username"]
        # A matching username in two databases does not establish ownership.
        if db.scalar(select(User.id).where(User.username == username)) is not None:
            username = f"workspace-{workspace_id}-{secrets.token_hex(8)}"
        try:
            with db.begin_nested():
                user = User(
                    username=username,
                    nickname=claims["nickname"] or claims["username"],
                    hashed_password="!workspace-identity",
                    role="user",
                    is_active=True,
                )
                db.add(user)
                db.flush()
                link = WorkspaceIdentity(
                    workspace_user_id=workspace_id, workspace_username=claims["username"], hub_user_id=user.id,
                )
                db.add(link)
                db.flush()
            db.commit()
        except IntegrityError:
            link = db.get(WorkspaceIdentity, workspace_id)
            if link is None:
                raise HTTPException(409, "培训身份开通冲突，请重试") from None
    user = db.get(User, link.hub_user_id)
    if link.workspace_username != claims["username"] or user is None or not user.is_active:
        raise HTTPException(403, "当前工作台账号的培训权限不可用")
    if claims["role"] == "admin" or user.role == "admin":
        # The current workspace permission takes precedence over an old bridge mapping.
        # Direct hub login keeps its own role.
        db.expunge(user)
        user.role = "admin" if claims["role"] == "admin" else "user"
    return user


def hub_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User:
    assertion = request.headers.get("X-Workspace-Identity")
    if assertion is None:
        return get_current_user(credentials, db)
    key = request.app.state.training_bridge_key
    if len(key) < 32 or not request.url.path.startswith(("/api/training/", "/api/media-library/")):
        raise HTTPException(401, "培训服务无法验证工作台身份")
    try:
        claims = jwt.decode(
            assertion, key, algorithms=["HS256"], issuer=ISSUER, audience=AUDIENCE,
            options={"require_exp": True, "require_iss": True, "require_aud": True, "require_sub": True},
        )
        if (claims["method"] != request.method or claims["path"] != request.url.path or
            int(claims["sub"]) <= 0 or not 0 < len(claims["username"]) <= 50):
            raise ValueError
    except (JWTError, KeyError, ValueError, TypeError):
        raise HTTPException(401, "培训服务无法验证工作台身份") from None
    return _find_or_create_account(db, claims)
