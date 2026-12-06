import hashlib
import json
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import AwareDatetime, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.database import get_db
from app.services.curation import (
    MAX_BYTES,
    InvalidMaterial,
    clean_material,
    content_digest,
)
from . import models as m
from .common import (
    BodyText,
    Details,
    Model,
    Origin,
    Purpose,
    Short,
    Split,
    audit,
    conflict,
    edit,
    get,
    review,
)
from .intake import cleaned, parse
from .matching import closest, signature, tokens

router = APIRouter(prefix="/api/curation", tags=["素材中台"])
RULE = "ecom-text-1"


class ImportRequest(Model):
    source_ref: Short
    origin: Origin = "business"
    split: Split = "unsplit"
    format: Literal["txt", "csv", "jsonl"] = "txt"
    text: str = Field(min_length=1, max_length=MAX_BYTES)
    mapping: dict[Short, Short] = Field(default_factory=dict, max_length=100)
    group_ref: Short | None = None
    # Explicitly set the permitted uses from the source license/owner.
    allowed_uses: list[Purpose] = Field(default_factory=list, max_length=4)


def batch_view(db, batch):
    counts = dict(
        db.execute(
            select(m.Asset.state, func.count())
            .where(m.Asset.batch_id == batch.id)
            .group_by(m.Asset.state)
        ).all()
    )
    status = (
        "queued"
        if counts.get("queued")
        else "partial_failure"
        if counts.get("failed")
        else "complete"
    )
    return {
        "id": batch.id,
        "format": batch.format,
        "source_ref": batch.source_ref,
        "origin": batch.origin,
        "split": batch.split,
        "rule": batch.rule,
        "status": status,
        "counts": counts,
        "total": sum(counts.values()),
        "created_at": batch.created_at,
    }


def read_records(raw, fmt, mapping):
    try:
        return parse(raw, fmt, mapping)
    except InvalidMaterial as exc:
        raise HTTPException(422, str(exc)) from None


def ingest(db, uid, req, raw, records, *, source_lines=None, source_format=None):
    fmt = source_format or req.format
    identity = hashlib.sha256(
        json.dumps(
            [
                req.source_ref,
                req.origin,
                req.split,
                fmt,
                req.mapping,
                req.group_ref,
                sorted(set(req.allowed_uses)),
            ],
            ensure_ascii=False,
            sort_keys=True,
        ).encode()
        + b"\0"
        + raw
    ).hexdigest()
    previous = db.scalar(select(m.Batch).where(m.Batch.identity == identity))
    if previous:
        return batch_view(db, previous)
    batch = m.Batch(
        source_ref=req.source_ref,
        origin=req.origin,
        split=req.split,
        format=fmt,
        identity=identity,
        raw=raw,
        created_by=uid,
        rule=RULE,
        mapping={"fields": req.mapping, "allowed_uses": sorted(set(req.allowed_uses))},
    )
    db.add(batch)
    try:
        db.flush()
        for i, r in enumerate(records):
            group_key = req.group_ref or (f"{req.source_ref}:{r.line}")
            db.add(
                m.Asset(
                    batch_id=batch.id,
                    line=source_lines[i] if source_lines else r.line,
                    original=r.raw,
                    parsed=r.text,
                    state="failed" if r.error else "queued",
                    group_key=group_key,
                    failure=r.error,
                    parse_error=r.error,
                )
            )
        audit(db, uid, "batch.import", batch.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        replay = db.scalar(select(m.Batch).where(m.Batch.identity == identity))
        if replay is None:
            raise
        return batch_view(db, replay)
    return batch_view(db, batch)


@router.post("/preview")
def preview(req: ImportRequest, user=Depends(edit)):
    headers, rows = read_records(req.text.encode(), req.format, req.mapping)
    return {
        "headers": headers,
        "total": len(rows),
        "invalid": sum(bool(r.error) for r in rows),
        "sample": [
            {"line": r.line, "cleaned": cleaned(r.text)[0][:500], "error": r.error}
            for r in rows[:5]
        ],
    }


@router.post("/batches", status_code=202)
def import_text(req: ImportRequest, user=Depends(edit), db: Session = Depends(get_db)):
    try:
        raw = req.text.encode()
    except UnicodeEncodeError:
        raise HTTPException(422, "文本包含无效字符") from None
    _, records = read_records(raw, req.format, req.mapping)
    return ingest(db, user.id, req, raw, records)


@router.post("/attachments", status_code=202)
def attachment(
    file: UploadFile = File(...),
    extracted_text: str = Form(min_length=1, max_length=30000),
    source_ref: str = Form(min_length=1, max_length=120),
    allowed_uses: list[Purpose] = Form(default=[]),
    user=Depends(edit),
    db: Session = Depends(get_db),
):
    from .intake import Record

    raw = file.file.read(MAX_BYTES + 1)
    if not 0 < len(raw) <= MAX_BYTES:
        raise HTTPException(422, "附件不能为空，且不能超过 1 MiB")
    req = ImportRequest(
        source_ref=source_ref,
        origin="manual",
        allowed_uses=allowed_uses,
        text=extracted_text,
    )
    # Keep the original blob; clean only the human transcription. Distinguish revised transcripts.
    req.mapping = {
        "transcript_sha256": hashlib.sha256(extracted_text.encode()).hexdigest()
    }
    return ingest(
        db,
        user.id,
        req,
        raw,
        [Record(1, extracted_text, extracted_text)],
        source_format="file",
    )


@router.post("/uploads", status_code=202)
def upload(
    file: UploadFile = File(...),
    source_ref: str = Form(min_length=1, max_length=120),
    format: Literal["txt", "csv", "jsonl"] = Form(...),
    origin: Origin = Form("business"),
    split: Split = Form("unsplit"),
    allowed_uses: list[Purpose] = Form(default=[]),
    fields_json: str = Form("{}"),
    user=Depends(edit),
    db: Session = Depends(get_db),
):
    raw = file.file.read(MAX_BYTES + 1)
    try:
        req = ImportRequest(
            source_ref=source_ref,
            origin=origin,
            split=split,
            format=format,
            allowed_uses=allowed_uses,
            mapping=json.loads(fields_json),
            text="upload",
        )
    except ValueError:
        raise HTTPException(422, "字段映射或来源信息无效") from None
    _, rows = read_records(raw, format, req.mapping)
    return ingest(db, user.id, req, raw, rows)


@router.get("/batches")
def batches(
    after: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100),
    user=Depends(edit),
    db: Session = Depends(get_db),
):
    return [
        batch_view(db, b)
        for b in db.scalars(
            select(m.Batch).where(m.Batch.id > after).order_by(m.Batch.id).limit(limit)
        )
    ]


@router.get("/batches/{batch_id}")
def batch_info(batch_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    return batch_view(db, get(db, m.Batch, batch_id))


@router.get("/batches/{batch_id}/original")
def original(batch_id: int, user=Depends(review), db: Session = Depends(get_db)):
    batch = get(db, m.Batch, batch_id)
    audit(db, user.id, "original.read", batch.id)
    data = batch.raw
    db.commit()
    return Response(
        data,
        media_type="application/octet-stream",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="batch-{batch_id}.bin"',
        },
    )


def item_view(db, item):
    r = db.scalar(
        select(m.Revision).where(
            m.Revision.asset_id == item.id, m.Revision.version == item.version
        )
    )
    return {
        "id": item.id,
        "batch_id": item.batch_id,
        "line": item.line,
        "status": item.state,
        "version": item.version,
        "issues": item.issues,
        "duplicate_of": item.duplicate_of,
        "failure": item.failure,
        "content": r.content if r else None,
        "details": r.details if r else None,
    }


@router.get("/assets/{asset_id}/history")
def history(asset_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    get(db, m.Asset, asset_id)
    rows = db.execute(
        select(m.Revision, m.Decision)
        .outerjoin(m.Decision, m.Decision.revision_id == m.Revision.id)
        .where(m.Revision.asset_id == asset_id)
        .order_by(m.Revision.version.desc())
    )
    return [
        {
            "version": r.version,
            "content": r.content,
            "details": r.details,
            "created_at": r.created_at,
            "decision": None
            if not d
            else {"approved": d.approved, "reviewer": d.reviewer, "reason": d.reason},
        }
        for r, d in rows
    ]


@router.get("/assets")
def assets(
    batch_id: int | None = None,
    status: str | None = None,
    after: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100),
    user=Depends(edit),
    db: Session = Depends(get_db),
):
    q = select(m.Asset).where(m.Asset.id > after)
    if batch_id is not None:
        q = q.where(m.Asset.batch_id == batch_id)
    if status:
        q = q.where(m.Asset.state == status)
    return [item_view(db, a) for a in db.scalars(q.order_by(m.Asset.id).limit(limit))]


@router.get("/assets/{asset_id}/original")
def asset_original(asset_id: int, user=Depends(review), db: Session = Depends(get_db)):
    a = get(db, m.Asset, asset_id)
    result = {"batch_id": a.batch_id, "line": a.line, "original": a.original}
    audit(db, user.id, "original.item", asset_id)
    db.commit()
    return Response(
        json.dumps(result, ensure_ascii=False),
        media_type="application/json",
        headers={"Cache-Control": "no-store"},
    )


def write_revision(db, a, uid, text, details):
    value, flags, digest = cleaned(text)
    match = db.scalar(
        select(m.Asset.id)
        .where(m.Asset.digest == digest, m.Asset.id != a.id)
        .order_by(m.Asset.id)
        .limit(1)
    )
    if match is None:
        match = closest(db, a.id, value)
    db.execute(delete(m.Signature).where(m.Signature.asset_id == a.id))
    sig = signature(value)
    db.add_all(m.Signature(asset_id=a.id, band=band, signature=sig) for band in sig[:8])
    if match:
        flags.append("duplicate_candidate")
    if details.kind == "policy" and details.scene != "待分类":
        # Flag overlapping scopes for a reviewer. Similarity alone cannot decide a policy conflict.
        for r in db.scalars(
            select(m.Revision)
            .join(m.Publication, m.Publication.revision_id == m.Revision.id)
            .where(
                m.Publication.active.is_(True),
                m.Publication.purpose == "knowledge",
                m.Revision.asset_id != a.id,
            )
        ):
            if (
                r.details.get("kind") == "policy"
                and r.details.get("scene") == details.scene
                and all(
                    not getattr(details, k)
                    or not r.details.get(k)
                    or r.details[k] == getattr(details, k)
                    for k in ("shop", "platform", "sku")
                )
                and r.content != value
            ):
                flags.append("policy_scope_overlap")
                break
    a.digest, a.issues, a.duplicate_of = digest, flags, match
    a.version += 1
    a.state, a.failure = "pending", None
    rev = m.Revision(
        asset_id=a.id,
        version=a.version,
        content=value,
        issues=flags,
        details=details.model_dump(),
        created_by=uid,
    )
    db.add(rev)
    db.flush()
    return rev


def process_one(db):
    # A claim lives only inside this short transaction: a dead worker releases it automatically.
    a = db.scalar(
        select(m.Asset)
        .where(m.Asset.state == "queued")
        .order_by(m.Asset.id)
        .with_for_update(skip_locked=True)
        .limit(1)
    )
    if a is None:
        return False
    try:
        with db.begin_nested():
            write_revision(db, a, 0, a.parsed, Details())
    except (InvalidMaterial, ValueError):
        a.state, a.failure = "failed", "cleaning_failed"
    return True


class Change(Model):
    version: int = Field(ge=0)
    content: BodyText
    details: Details = Field(default_factory=Details)


@router.put("/assets/{asset_id}")
def revise(
    asset_id: int, req: Change, user=Depends(edit), db: Session = Depends(get_db)
):
    a = get(db, m.Asset, asset_id, True)
    if req.version != a.version or a.state == "queued":
        conflict("版本已改变或清洗尚未结束")
    write_revision(db, a, user.id, req.content, req.details)
    audit(db, user.id, "asset.revise", a.id)
    db.commit()
    return item_view(db, a)


@router.post("/batches/{batch_id}/retry")
def retry(batch_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    get(db, m.Batch, batch_id)
    n = db.execute(
        update(m.Asset)
        .where(
            m.Asset.batch_id == batch_id,
            m.Asset.state == "failed",
            m.Asset.parse_error.is_(None),
        )
        .values(state="queued", failure=None)
    ).rowcount
    audit(db, user.id, "batch.retry", batch_id)
    db.commit()
    return {
        "queued": n,
        "parse_errors": "使用编辑接口逐条修复，或以新批次重新导入原文件",
    }


class ReviewBody(Model):
    version: int = Field(gt=0)
    approve: bool
    reason: Short
    duplicate_checked: bool = False
    scope_checked: bool = False


def current_revision(db, a, version):
    if a.version != version:
        conflict("素材已修改，请重新读取")
    return db.scalar(
        select(m.Revision).where(
            m.Revision.asset_id == a.id, m.Revision.version == version
        )
    )


@router.post("/assets/{asset_id}/review")
def decide(
    asset_id: int, req: ReviewBody, user=Depends(review), db: Session = Depends(get_db)
):
    a = get(db, m.Asset, asset_id, True)
    revision = current_revision(db, a, req.version)
    if a.state != "pending":
        conflict("只有待审版本可提交审核")
    if req.approve and (
        "insufficient_content" in a.issues or not revision.content.strip()
    ):
        conflict("有效内容不足，需先修订")
    if req.approve and a.duplicate_of and not req.duplicate_checked:
        conflict("需核对重复来源或拒绝此记录")
    if req.approve and "policy_scope_overlap" in a.issues and not req.scope_checked:
        conflict("需核对同一范围内的政策差异")
    a.state = "approved" if req.approve else "rejected"
    db.add(
        m.Decision(
            revision_id=revision.id,
            approved=req.approve,
            reason=clean_material(req.reason).text,
            reviewer=user.id,
        )
    )
    audit(db, user.id, "review." + a.state, revision.id)
    db.commit()
    return item_view(db, a)


class Publish(Model):
    version: int = Field(gt=0)
    purpose: Purpose
    valid_from: AwareDatetime | None = None
    valid_until: AwareDatetime | None = None
    allow_original: bool = False


def partition_keys(a, rev):
    keys = {"group:" + a.group_key, "text:" + content_digest(rev.content)}
    if rev.details.get("turns"):
        keys.add(
            "dialogue:"
            + content_digest("\n".join(t["content"] for t in rev.details["turns"]))
        )
    return keys


def related_keys(db, a, rev):
    keys = partition_keys(a, rev)
    # Provenance, near duplicates and exact duplicates have the same disclosure boundary.
    candidates = set(
        db.scalars(
            select(m.Asset.id).where(
                (m.Asset.group_key == a.group_key)
                | (m.Asset.digest == a.digest)
                | (m.Asset.duplicate_of == a.id)
            )
        )
    )
    if a.duplicate_of:
        candidates.add(a.duplicate_of)
        candidates.update(
            db.scalars(select(m.Asset.id).where(m.Asset.duplicate_of == a.duplicate_of))
        )
    heldout = False
    for item, batch in db.execute(
        select(m.Asset, m.Batch)
        .join(m.Batch, m.Batch.id == m.Asset.batch_id)
        .where(m.Asset.id.in_(candidates))
    ):
        keys.add("group:" + item.group_key)
        heldout |= batch.split in ("dev", "test")
    return keys, heldout


@router.post("/assets/{asset_id}/publish", status_code=201)
def publish(
    asset_id: int, req: Publish, user=Depends(review), db: Session = Depends(get_db)
):
    result = publish_version(db, user, asset_id, req)
    db.commit()
    return result


def publish_version(db, user, asset_id, req, *, source_switch=False):
    a = get(db, m.Asset, asset_id, True)
    rev = current_revision(db, a, req.version)
    b = get(db, m.Batch, a.batch_id)
    media = db.scalar(select(m.MediaJob).where(m.MediaJob.batch_id == b.id))
    if media and media.source_id and not source_switch:
        conflict("线上快照需要整版发布")
    if req.allow_original and (media is None or req.purpose != "knowledge" or media.media_type == "text/html"):
        conflict("当前用途或格式无法开放原件预览")
    if a.state != "approved" or req.purpose not in b.mapping["allowed_uses"]:
        conflict("版本未通过审核或来源未许可该用途")
    start = req.valid_from or m.utcnow()
    if req.valid_until and req.valid_until <= start:
        conflict("失效时间必须晚于生效时间")
    if (
        req.purpose == "knowledge"
        and b.origin in ("public", "demo", "ai")
        and rev.details["kind"] not in ("case", "dialogue")
    ):
        conflict("此来源只能作为参考案例，不能发布为正式事实")
    if req.purpose == "finetune":
        turns = rev.details["turns"]
        if (
            b.split in ("dev", "test")
            or len(turns) < 2
            or turns[-1]["role"] != "assistant"
            or any(
                t["role"] != ("user" if i % 2 == 0 else "assistant")
                or not t["content"].strip()
                for i, t in enumerate(turns)
            )
        ):
            conflict("留出样本或未明确交替角色的对话不能进入训练")
    if req.purpose in ("finetune", "assessment"):
        bucket = "train" if req.purpose == "finetune" else "sealed"
        keys, heldout = related_keys(db, a, rev)
        if heldout and bucket == "train":
            conflict("来源或重复组包含保留集")
        occupied = set(
            db.scalars(select(m.Partition.bucket).where(m.Partition.key.in_(keys)))
        )
        if req.purpose == "finetune" and b.split == "unsplit":
            if len(occupied) == 1 and "sealed" not in occupied:
                bucket = occupied.pop()
            elif (
                not occupied
                and int(hashlib.sha256(a.group_key.encode()).hexdigest()[:8], 16) % 10
                == 0
            ):
                bucket = "validation"
        for key in sorted(keys):
            part = db.get(m.Partition, key)
            if part and part.bucket != bucket:
                conflict("同组素材已保留给另一用途")
            if part is None:
                db.add(m.Partition(key=key, bucket=bucket))
    try:
        db.flush()
        db.execute(
            update(m.Publication)
            .where(
                m.Publication.asset_id == a.id,
                m.Publication.purpose == req.purpose,
                m.Publication.active.is_(True),
            )
            .values(active=False)
        )
        p = m.Publication(
            asset_id=a.id,
            revision_id=rev.id,
            purpose=req.purpose,
            active=True,
            valid_from=start,
            valid_until=req.valid_until,
            publisher=user.id,
        )
        db.add(p)
        db.flush()
        if req.allow_original:
            db.add(m.MediaPublication(publication_id=p.id, allow_original=True))
        if req.purpose == "knowledge":
            db.add_all(
                m.KnowledgeTerm(publication_id=p.id, term=t)
                for t in tokens(rev.content + " " + rev.details["scene"])
                if len(t) <= 160
            )
        audit(db, user.id, "publish." + req.purpose, p.id)
        db.flush()
    except IntegrityError:
        db.rollback()
        conflict("分组发生并发发布，请重新检查再发布")
    return {
        "publication_id": p.id,
        "asset_id": a.id,
        "version": rev.version,
        "purpose": req.purpose,
    }


@router.post("/publications/{pub_id}/withdraw")
def withdraw(pub_id: int, user=Depends(review), db: Session = Depends(get_db)):
    p = get(db, m.Publication, pub_id, True)
    p.active = False
    audit(db, user.id, "withdraw." + p.purpose, p.id)
    db.commit()
    return {"withdrawn": pub_id}


@router.get("/publications")
def publications(
    asset_id: int | None = None,
    after: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100),
    user=Depends(review),
    db: Session = Depends(get_db),
):
    stmt = select(m.Publication).where(m.Publication.id > after)
    if asset_id is not None:
        stmt = stmt.where(m.Publication.asset_id == asset_id)
    return [
        {
            "id": p.id,
            "asset_id": p.asset_id,
            "revision_id": p.revision_id,
            "purpose": p.purpose,
            "active": p.active,
            "publisher": p.publisher,
            "valid_from": p.valid_from,
            "valid_until": p.valid_until,
        }
        for p in db.scalars(stmt.order_by(m.Publication.id).limit(limit))
    ]


@router.get("/issues")
def issues(
    user=Depends(review),
    db: Session = Depends(get_db),
    after: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
):
    return [
        {
            "id": i.id,
            "publication_id": i.publication_id,
            "reason": i.reason,
            "status": i.status,
            "resolution": i.resolution,
        }
        for i in db.scalars(
            select(m.ContentIssue)
            .where(m.ContentIssue.id > after)
            .order_by(m.ContentIssue.id)
            .limit(limit)
        )
    ]


class IssueDecision(Model):
    resolution: Short


@router.put("/issues/{issue_id}/resolve")
def resolve(
    issue_id: int,
    req: IssueDecision,
    user=Depends(review),
    db: Session = Depends(get_db),
):
    i = get(db, m.ContentIssue, issue_id, True)
    i.status, i.resolution = "resolved", clean_material(req.resolution).text
    audit(db, user.id, "issue.resolve", i.id)
    db.commit()
    return {"status": i.status}


@router.get("/metrics")
def metrics(user=Depends(review), db: Session = Depends(get_db)):
    def by(column):
        return dict(db.execute(select(column, func.count()).group_by(column)).all())

    return {
        "assets_by_state": by(m.Asset.state),
        "batches_by_origin": by(m.Batch.origin),
        "duplicate_candidates": db.scalar(
            select(func.count(m.Asset.id)).where(m.Asset.duplicate_of.is_not(None))
        ),
        "open_content_issues": db.scalar(
            select(func.count(m.ContentIssue.id)).where(m.ContentIssue.status == "open")
        ),
        "grade_states": by(m.Attempt.state),
        "generation_states": by(m.Generation.state),
    }


@router.get("/audit")
def logs(
    after: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    user=Depends(review),
    db: Session = Depends(get_db),
):
    return [
        {
            "id": a.id,
            "actor": a.actor,
            "action": a.action,
            "subject": a.subject,
            "at": a.created_at,
        }
        for a in db.scalars(
            select(m.Audit).where(m.Audit.id > after).order_by(m.Audit.id).limit(limit)
        )
    ]
