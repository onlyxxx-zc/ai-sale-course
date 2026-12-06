"""Private media storage, extraction queue, and publication evidence."""

import hashlib
import json
import logging
import uuid
from datetime import timedelta
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.deps import get_current_user
from app.models.database import get_db
from app.services import tos_service
from app.services.curation import InvalidMaterial, clean_material
from . import curation, models as m
from .common import Details, Purpose, active, audit, conflict, edit, get, review
from .media_extract import MAX_FILE, PARSER_VERSION, MediaError, detect_media, extract

router = APIRouter(prefix="/api/media-library", tags=["多模态素材库"])
LOG = logging.getLogger(__name__)


def put(config, key, data, mime):
    if config.hub_media_local_dir:
        target = Path(config.hub_media_local_dir) / key
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    else:
        tos_service.upload_object(key, data, mime)


def read(config, job):
    if config.hub_media_local_dir:
        data = (Path(config.hub_media_local_dir) / job.object_key).read_bytes()
    else:
        result = tos_service.get_tos_client().get_object(tos_service.get_bucket(), job.object_key)
        try:
            chunks = bytearray()
            while len(chunks) <= MAX_FILE:
                chunk = result.read(min(65536, MAX_FILE + 1 - len(chunks)))
                if not chunk:
                    break
                chunks.extend(chunk)
            data = bytes(chunks)
        finally:
            close = getattr(result, "close", None)
            if close:
                close()
    if len(data) > MAX_FILE or hashlib.sha256(data).hexdigest() != job.input_digest:
        raise MediaError("object_integrity")
    return data


def discard(config, key):
    if config.hub_media_local_dir:
        (Path(config.hub_media_local_dir) / key).unlink(missing_ok=True)
    else:
        tos_service.delete_object(key)


def queue(db, config, *, uid, data, title, mime, uses, source_id=None, capture=None):
    digest = hashlib.sha256(data).hexdigest()
    fingerprint = hashlib.sha256(json.dumps([
        digest, PARSER_VERSION, title, mime, sorted(set(uses)), source_id, capture,
    ], ensure_ascii=False).encode()).hexdigest()
    existing = db.scalar(select(m.MediaJob).where(m.MediaJob.fingerprint == fingerprint))
    if existing:
        return existing
    key = "hub-media/" + uuid.uuid4().hex
    try:
        put(config, key, data, mime)
    except Exception:
        LOG.warning("Could not write hub media object")
        raise MediaError("object_store_unavailable") from None
    try:
        with db.begin_nested():
            job = m.MediaJob(
                fingerprint=fingerprint, input_digest=digest, parser_version=PARSER_VERSION,
                object_key=key, title=title, media_type=mime, allowed_uses=sorted(set(uses)),
                source_id=source_id, created_by=uid,
            )
            db.add(job)
            db.flush()
            audit(db, uid, "media.queue", job.id)
    except IntegrityError:
        discard(config, key)
        return db.scalar(select(m.MediaJob).where(m.MediaJob.fingerprint == fingerprint))
    return job


def job_view(job):
    return {
        "id": job.id, "title": job.title, "media_type": job.media_type,
        "status": job.state, "failure": job.failure, "attempts": job.attempts,
        "batch_id": job.batch_id, "source_id": job.source_id,
        "allowed_uses": job.allowed_uses, "created_at": job.created_at,
    }


def error(code):
    status = 503 if code == "object_store_unavailable" else 422
    return HTTPException(status, code)


@router.get("/permissions")
def permissions(user=Depends(get_current_user)):
    return {
        "edit": user.role in {"admin", "editor", "reviewer"},
        "review": user.role in {"admin", "reviewer"},
    }


@router.post("/uploads", status_code=202)
def upload(
    request: Request,
    file: UploadFile = File(...),
    allowed_uses: list[Purpose] = Form(default=[]),
    user=Depends(edit),
    db: Session = Depends(get_db),
):
    return enqueue_upload(request, file, allowed_uses, user, db)


@router.post("/workspace-import", status_code=202)
def workspace_import(
    request: Request,
    file: UploadFile = File(...),
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Only the workspace can sign a request for this endpoint. Review stays role-gated.
    if not request.app.state.training_bridge_key or not request.headers.get("X-Workspace-Identity"):
        raise HTTPException(403, "仅工作台可提交聊天素材")
    return enqueue_upload(request, file, ["knowledge"], user, db)


def enqueue_upload(request, file, allowed_uses, user, db):
    data = file.file.read(MAX_FILE + 1)
    if not data or len(data) > MAX_FILE:
        raise HTTPException(413, "文件须为 1 字节至 20 MiB")
    filename = (file.filename or "未命名素材").replace("\\", "/").rsplit("/", 1)[-1]
    try:
        title = clean_material(filename[:120]).text or "未命名素材"
    except InvalidMaterial:
        title = "未命名素材"
    try:
        declared = file.content_type
        if filename.lower().endswith((".txt", ".md")):
            declared = "text/plain"
        mime = detect_media(data, declared)
        if mime == "text/html":
            raise MediaError("unsupported_type")
        job = queue(db, request.app.state.workspace_config, uid=user.id, data=data,
                    title=title, mime=mime, uses=allowed_uses)
        db.commit()
    except MediaError as exc:
        raise error(str(exc)) from None
    return job_view(job)


@router.get("/jobs")
def jobs(user=Depends(edit), db: Session = Depends(get_db)):
    return [job_view(j) for j in db.scalars(select(m.MediaJob).order_by(m.MediaJob.id.desc()).limit(100))]


@router.get("/job-status")
def job_status(ids: list[int] = Query(max_length=200), user=Depends(edit), db: Session = Depends(get_db)):
    return [{"id": job.id, "status": job.state} for job in db.scalars(
        select(m.MediaJob).where(m.MediaJob.id.in_(ids))
    )]

@router.post("/jobs/{job_id}/retry", status_code=202)
def retry(job_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    job = get(db, m.MediaJob, job_id, True)
    if job.state != "failed":
        conflict("只有失败的解析任务可以重试")
    job.state, job.failure = "queued", None
    audit(db, user.id, "media.retry", job.id)
    db.commit()
    return job_view(job)


@router.get("/jobs/{job_id}")
def job_details(job_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    job = get(db, m.MediaJob, job_id)
    assets = list(db.scalars(select(m.Asset).where(
        m.Asset.batch_id == job.batch_id
    ).order_by(m.Asset.line))) if job.batch_id else []
    result = job_view(job)
    result["pages"] = []
    for asset in assets:
        item = curation.item_view(db, asset)
        item["locator"] = locator(job, asset.line)
        item["publications"] = [
            {"id": row.id, "purpose": row.purpose, "version": revision.version}
            for row, revision in db.execute(
                select(m.Publication, m.Revision)
                .join(m.Revision, m.Revision.id == m.Publication.revision_id)
                .where(m.Publication.asset_id == asset.id, m.Publication.active.is_(True))
            )
        ]
        result["pages"].append(item)
    return result


def locator(job, number):
    return next((page for page in job.pages if page["page"] == number), {"page": number, "regions": []})


def original_response(config, job):
    try:
        data = read(config, job)
    except Exception:
        raise HTTPException(503, "素材原件暂不可读取") from None
    mime = job.media_type if job.media_type != "text/html" else "text/plain; charset=utf-8"
    return Response(data, media_type=mime, headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(job.title, safe='')}",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
    })


@router.get("/jobs/{job_id}/original")
def original(job_id: int, request: Request, user=Depends(review), db: Session = Depends(get_db)):
    job = get(db, m.MediaJob, job_id)
    response = original_response(request.app.state.workspace_config, job)
    audit(db, user.id, "media.original", job.id)
    db.commit()
    return response


def find_media(db, asset):
    return db.scalar(select(m.MediaJob).where(m.MediaJob.batch_id == asset.batch_id))


def evidence(db, publication_id, asset_id):
    row = db.execute(
        select(m.MediaJob, m.Asset.line, m.MediaSource.url, m.MediaPublication.allow_original)
        .join(m.Asset, m.Asset.batch_id == m.MediaJob.batch_id)
        .outerjoin(m.MediaSource, m.MediaSource.id == m.MediaJob.source_id)
        .outerjoin(m.MediaPublication, m.MediaPublication.publication_id == publication_id)
        .where(m.Asset.id == asset_id)
    ).first()
    if not row:
        return None
    job, line, url, allow = row
    return {
        "title": job.title, "media_type": job.media_type, "source_url": url,
        "original_available": bool(allow), "captured_at": job.created_at,
        **locator(job, line),
    }


@router.get("/publications/{publication_id}/original")
def released_original(publication_id: int, request: Request, user=Depends(get_current_user),
                      db: Session = Depends(get_db)):
    publication = db.execute(active("knowledge").where(m.Publication.id == publication_id)).first()
    permission = db.get(m.MediaPublication, publication_id)
    if not publication or not permission or not permission.allow_original:
        raise HTTPException(404, "当前版本未开放原件预览")
    job = find_media(db, get(db, m.Asset, publication[0].asset_id))
    if job is None:
        raise HTTPException(404, "没有原件")
    response = original_response(request.app.state.workspace_config, job)
    audit(db, user.id, "media.original.released", publication_id)
    db.commit()
    return response


@router.get("/search")
def search(q: str, shop: str | None = None, platform: str | None = None, sku: str | None = None,
           user=Depends(get_current_user), db: Session = Depends(get_db)):
    from .outputs import search_published

    if not 1 <= len(q.strip()) <= 200:
        raise HTTPException(422, "搜索词为 1 至 200 个字符")
    return search_published(q.strip(), shop, platform, sku, 30, db, media_only=True)


router.add_api_route("/assets/{asset_id}", curation.revise, methods=["PUT"])
router.add_api_route("/assets/{asset_id}/review", curation.decide, methods=["POST"])
router.add_api_route("/assets/{asset_id}/publish", curation.publish, methods=["POST"], status_code=201)
router.add_api_route("/publications/{pub_id}/withdraw", curation.withdraw, methods=["POST"])


def claimable():
    return (select(m.MediaJob).where(or_(
        m.MediaJob.state == "queued",
        (m.MediaJob.state == "processing") & (m.MediaJob.lease_until <= m.utcnow()),
    )).order_by(m.MediaJob.id).with_for_update(skip_locked=True).limit(1))


def run_media(factory, config):
    with factory.begin() as db:
        job = db.scalar(claimable())
        if job is None:
            return False
        job.state = "processing"
        job.attempts += 1
        job.lease_until = m.utcnow() + timedelta(minutes=2)
        identifier = job.id
        attempt = job.attempts
    with factory.begin() as db:
        job = db.get(m.MediaJob, identifier, with_for_update=True)
        if job.state == "processing" and job.attempts == attempt:
            process_media(db, config, job=job)
    return True


def process_media(db, config, extractor=extract, *, job=None):
    if job is None:
        job = db.scalar(claimable())
        if job is not None:
            job.attempts += 1
    if job is None:
        return False
    try:
        with db.begin_nested():
            pages = extractor(read(config, job), job.media_type)
            batch = m.Batch(
                source_ref=job.title, origin="business", split="unsplit", format="media",
                identity=job.fingerprint, raw=b"", created_by=job.created_by,
                rule=job.parser_version, mapping={"allowed_uses": job.allowed_uses},
            )
            db.add(batch)
            db.flush()
            for page in pages:
                group = f"online-source:{job.source_id}:{page.number}" if job.source_id else f"media:{job.input_digest}"
                asset = m.Asset(batch_id=batch.id, line=page.number, original=page.text,
                                parsed=page.text, state="queued", group_key=group)
                db.add(asset)
                db.flush()
                try:
                    with db.begin_nested():
                        curation.write_revision(db, asset, job.created_by, page.text, Details(scene=job.title))
                except (InvalidMaterial, ValueError):
                    asset.state, asset.failure = "failed", "cleaning_failed"
            job.batch_id = batch.id
            job.pages = [{"page": page.number, "regions": page.regions} for page in pages]
            job.state, job.failure = "ready", None
    except SQLAlchemyError:
        raise
    except MediaError as exc:
        job.state, job.failure = "failed", str(exc)
    except Exception as exc:
        LOG.warning("Media extraction failed (job %s, %s)", job.id, type(exc).__name__)
        job.state, job.failure = "failed", "processing_failed"
    job.lease_until = None
    return True
