import hashlib
import json
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.deps import get_current_user
from app.models.database import get_db
from . import models as m
from .common import Model, Short, active, audit, conflict, get, review
from .matching import tokens
from .semantic import semantic_hits
from .curation import related_keys

router = APIRouter(tags=["知识与微调"])
EXPORT_RULE = "chat-jsonl-v1"


def wire(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


@router.get("/api/knowledge/search")
def search(
    q: str = Query(min_length=1, max_length=200),
    shop: str | None = None,
    platform: str | None = None,
    sku: str | None = None,
    limit: int = Query(10, ge=1, le=50),
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return search_published(q, shop, platform, sku, limit, db)


def search_published(q, shop, platform, sku, limit, db, *, media_only=False):
    from .media import evidence

    # The relational publication/revision join is the pilot's live knowledge index. No stale cache.
    terms = tokens(q)
    similarities, retrieval = semantic_hits(
        db, q, {"shop": shop, "platform": platform, "sku": sku}
    )
    hits = []
    scores = (
        select(m.KnowledgeTerm.publication_id, func.count().label("score"))
        .where(m.KnowledgeTerm.term.in_(terms))
        .group_by(m.KnowledgeTerm.publication_id)
        .subquery()
    )
    stmt = (
        active("knowledge")
        .outerjoin(scores, scores.c.publication_id == m.Publication.id)
        .where(
            or_(
                scores.c.publication_id.is_not(None),
                m.Publication.id.in_(list(similarities)),
            )
        )
        .add_columns(scores.c.score)
    )
    if media_only:
        stmt = stmt.join(m.Asset, m.Asset.id == m.Publication.asset_id).join(
            m.MediaJob, m.MediaJob.batch_id == m.Asset.batch_id
        )
    for p, r, overlap in db.execute(stmt):
        d = r.details
        if any(
            expected and d.get(k) not in (None, expected)
            for k, expected in (("shop", shop), ("platform", platform), ("sku", sku))
        ):
            continue
        overlap = overlap or 0
        similarity = similarities.get(p.id)
        relevance = overlap / max(1, len(terms)) + (similarity or 0.0)
        authority = d["kind"] in ("policy", "sop", "product")
        hits.append(
            (
                authority,
                relevance,
                p.id,
                {
                    "publication_id": p.id,
                    "asset_id": r.asset_id,
                    "version": r.version,
                    "reference_only": not authority,
                    "vector_similarity": round(similarity, 4)
                    if similarity is not None
                    else None,
                    "keyword_matches": overlap,
                    "content": r.content,
                    "scope": {
                        k: d.get(k) for k in ("shop", "platform", "sku", "conditions")
                    },
                },
            )
        )
    hits.sort(key=lambda x: x[:3], reverse=True)
    items = [h[-1] for h in hits[:limit]]
    for item in items:
        source = evidence(db, item["publication_id"], item["asset_id"])
        if source:
            item["source"] = source
    return {
        "retrieval": retrieval,
        "items": items,
        "requires_verification": not hits
        or not hits[0][0]
        or any(
            any(
                h[-1]["scope"][k] and not supplied
                for k, supplied in (
                    ("shop", shop),
                    ("platform", platform),
                    ("sku", sku),
                )
            )
            for h in hits
            if h[0]
        )
        or len({h[-1]["content"] for h in hits if h[0]}) > 1,
    }


@router.post("/api/knowledge/rebuild")
def rebuild(user=Depends(review), db: Session = Depends(get_db)):
    db.execute(delete(m.KnowledgeTerm))
    count = 0
    for p, r in db.execute(active("knowledge")):
        db.add_all(
            m.KnowledgeTerm(publication_id=p.id, term=t)
            for t in tokens(r.content + " " + r.details["scene"])
            if len(t) <= 160
        )
        count += 1
    audit(db, user.id, "knowledge.rebuild", count)
    db.commit()
    return {"indexed": count}


class ExportFilter(Model):
    shop: Short | None = None
    scene: Short | None = None


def materialize(db, f):
    rows = db.execute(active("finetune").order_by(m.Publication.id))
    entries, excluded, seen = [], [], set()
    for p, r in rows:
        a = db.get(m.Asset, r.asset_id)
        b = db.get(m.Batch, a.batch_id)
        reason = None
        if any(
            value and r.details.get(key) != value
            for key, value in f.model_dump().items()
        ):
            reason = "filtered"
        messages = r.details.get("turns", [])
        digest = hashlib.sha256(wire(messages).encode()).hexdigest()
        if digest in seen:
            reason = "duplicate"
        _, heldout = related_keys(db, a, r)
        if heldout or not messages:
            reason = "ineligible"
        if reason:
            excluded.append({"publication_id": p.id, "reason": reason})
            continue
        seen.add(digest)
        entries.append(
            {
                "publication_id": p.id,
                "revision": r.id,
                "asset": a.id,
                "batch": b.id,
                "source_ref": b.source_ref,
                "source_line": a.line,
                "group": a.group_key,
                "source_split": b.split,
                "split": db.get(m.Partition, "group:" + a.group_key).bucket,
                "clean_rule": b.rule,
                "content_sha256": digest,
            }
        )
    return entries, excluded


@router.post("/api/datasets/preview", dependencies=[Depends(review)])
def preview_dataset(f: ExportFilter, db: Session = Depends(get_db)):
    entries, excluded = materialize(db, f)
    return {
        "count": len(entries),
        "excluded": excluded,
        "sample": [
            {**e, "messages": db.get(m.Revision, e["revision"]).details["turns"]}
            for e in entries[:5]
        ],
    }


@router.post("/api/datasets", status_code=201)
def dataset(f: ExportFilter, user=Depends(review), db: Session = Depends(get_db)):
    entries, excluded = materialize(db, f)
    if not entries:
        conflict("没有可导出的已发布训练对话")
    identity = hashlib.sha256(
        wire([EXPORT_RULE, f.model_dump(), entries, excluded]).encode()
    ).hexdigest()
    row = db.scalar(select(m.Manifest).where(m.Manifest.digest == identity))
    if row is None:
        row = m.Manifest(
            digest=identity,
            entries=entries,
            exclusions={
                "rule": EXPORT_RULE,
                "filter": f.model_dump(),
                "items": excluded,
            },
        )
        db.add(row)
        try:
            db.flush()
            audit(db, user.id, "dataset.build", row.id)
            db.commit()
        except IntegrityError:
            db.rollback()
            row = db.scalar(select(m.Manifest).where(m.Manifest.digest == identity))
            if row is None:
                raise
    return {
        "id": row.id,
        "manifest_sha256": identity,
        "entries": entries,
        "details": row.exclusions,
    }


@router.get("/api/datasets/{dataset_id}/download")
def download(
    dataset_id: int,
    split: Literal["train", "validation"] = "train",
    user=Depends(review),
    db: Session = Depends(get_db),
):
    row = get(db, m.Manifest, dataset_id)
    live_ids = {p.id for p, r in db.execute(active("finetune"))}
    if any(e["publication_id"] not in live_ids for e in row.entries):
        conflict("快照含已撤回、过期或被替换的素材，请重新构建")
    for entry in row.entries:
        _, heldout = related_keys(
            db, db.get(m.Asset, entry["asset"]), db.get(m.Revision, entry["revision"])
        )
        if heldout:
            conflict("该数据集包含后来识别为保留组的来源")
    payload = "".join(
        wire({"messages": db.get(m.Revision, e["revision"]).details["turns"]}) + "\n"
        for e in row.entries
        if e["split"] == split
    ).encode()
    audit(db, user.id, "dataset.download", row.id)
    db.commit()
    return Response(
        payload,
        media_type="application/x-ndjson",
        headers={
            "X-Content-SHA256": hashlib.sha256(payload).hexdigest(),
            "Content-Disposition": f'attachment; filename="dataset-{dataset_id}-{split}.jsonl"',
            "Cache-Control": "no-store",
        },
    )
