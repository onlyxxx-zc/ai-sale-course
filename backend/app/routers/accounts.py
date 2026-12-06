"""Workspace account permissions, managed by the designated owner."""

import logging
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.deps import get_current_user
from app.models.database import get_db
from app.models.user import User

router = APIRouter(prefix="/api/accounts", tags=["账号管理"])
logger = logging.getLogger(__name__)


def is_workspace_owner(account: User, config: Settings) -> bool:
    return (
        config.backend_mode == "legacy"
        and config.workspace_super_admin_user_id == account.id
        and account.username == "only"
        and account.role == "admin"
        and account.is_active
    )


def require_workspace_owner(request: Request, account: User = Depends(get_current_user)) -> User:
    if not is_workspace_owner(account, request.app.state.workspace_config):
        raise HTTPException(403, "只有超级管理员可以管理账号权限")
    return account


class AccountInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    nickname: str | None
    role: str
    is_active: bool
    created_at: datetime
    is_super_admin: bool = False


class RoleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["admin", "user"]


@router.get("", response_model=list[AccountInfo])
def list_accounts(
    response: Response, owner: User = Depends(require_workspace_owner), db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    users = db.scalars(select(User).order_by((User.id == owner.id).desc(), User.id))
    return [AccountInfo.model_validate(user).model_copy(update={"is_super_admin": user.id == owner.id})
            for user in users]


@router.patch("/{account_id}/role", response_model=AccountInfo)
def change_account_role(
    body: RoleUpdate, response: Response, account_id: int = Path(gt=0),
    owner: User = Depends(require_workspace_owner), db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    if account_id == owner.id:
        raise HTTPException(409, "超级管理员的权限不可在此修改")
    account = db.get(User, account_id, with_for_update=True)
    if account is None:
        raise HTTPException(404, "账号不存在")
    if body.role != account.role:
        previous = account.role
        account.role = body.role
        db.commit()
        logger.info("Workspace role changed actor=%s account=%s from=%s to=%s",
                    owner.id, account_id, previous, body.role)
    return AccountInfo.model_validate(account)
