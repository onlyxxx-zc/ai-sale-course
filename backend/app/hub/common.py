from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from sqlalchemy import or_, select

from app.deps import get_current_user
from app.models.user import User
from app.services.curation import clean_material
from .models import Audit, Profile, Publication, Revision

Short = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
BodyText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30000)
]
Purpose = Literal["knowledge", "finetune", "staff_learning", "assessment"]
Origin = Literal["business", "public", "demo", "manual", "ai"]
Split = Literal["unsplit", "train", "dev", "test"]
Kind = Literal["case", "product", "policy", "sop", "training", "dialogue", "other"]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Details(Model):
    kind: Kind = "other"
    scene: Short = "待分类"
    shop: Short | None = None
    platform: Short | None = None
    sku: Short | None = None
    conditions: Short | None = None
    # For finetuning the reviewer explicitly identifies the roles, never guessed by an LLM.
    turns: list["Turn"] = Field(default_factory=list, max_length=100)

    @field_validator("scene", "shop", "platform", "sku", "conditions")
    @classmethod
    def scrub(cls, value):
        return clean_material(value).text if value else value


class Turn(Model):
    role: Literal["user", "assistant"]
    content: BodyText

    @field_validator("content")
    @classmethod
    def scrub(cls, value):
        return clean_material(value).text


Details.model_rebuild()


def roles(*allowed):
    def check(user: User = Depends(get_current_user)):
        if user.role != "admin" and user.role not in allowed:
            raise HTTPException(403, "没有此操作的权限")
        return user

    return check


edit = roles("editor", "reviewer")
review = roles("reviewer")
train = roles("trainer")


def get(db, cls, key, lock=False):
    row = db.get(cls, key, with_for_update=lock)
    if row is None:
        raise HTTPException(404, "记录不存在")
    return row


def conflict(msg):
    raise HTTPException(409, msg)


def audit(db, user_id, action, subject):
    db.add(Audit(actor=user_id, action=action, subject=str(subject)))


def active(purpose, now=None):
    now = now or datetime.now(UTC)
    return (
        select(Publication, Revision)
        .join(Revision, Revision.id == Publication.revision_id)
        .where(
            Publication.active.is_(True),
            Publication.purpose == purpose,
            Publication.valid_from <= now,
            or_(Publication.valid_until.is_(None), Publication.valid_until > now),
        )
    )


def live(db, pub_id, purpose):
    row = db.execute(active(purpose).where(Publication.id == pub_id)).first()
    if row is None:
        conflict("发布版本未生效、已撤回、已过期或用途不符")
    return row


def in_team(db, user, employee):
    target = db.get(Profile, employee)
    if target is None:
        raise HTTPException(404, "员工岗位档案不存在")
    if user.role != "admin":
        mine = db.get(Profile, user.id)
        if mine is None or mine.team != target.team:
            raise HTTPException(403, "员工不在授权团队")
    return target
