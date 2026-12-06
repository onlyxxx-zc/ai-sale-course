"""Incremental indexing of published knowledge. Keyword search remains available during indexing."""

import hashlib
from datetime import timedelta
from math import sqrt

from sqlalchemy import and_, exists, func, or_, select
from sqlalchemy.exc import IntegrityError

from app.config import get_settings
from app.services.curation import clean_material
from . import models as m
from .ark import ProviderError, embed_text
from .common import active


def configured_space(settings):
    if not (
        settings.hub_embedding_url
        and settings.hub_embedding_model
        and settings.hub_embedding_key
    ):
        return None
    return hashlib.sha256(
        (settings.hub_embedding_url + "|" + settings.hub_embedding_model).encode()
    ).hexdigest()


def chunks(text):
    for pos in range(0, len(text), 1100):
        yield text[pos : pos + 1200]
        if pos + 1200 >= len(text):
            break


def index_one(db, embed=embed_text):
    cfg = get_settings()
    space = configured_space(cfg)
    if not space:
        return False
    live_ids = active("knowledge").with_only_columns(m.Publication.id)
    now = m.utcnow()
    pending = (
        select(m.VectorIndex)
        .where(
            m.VectorIndex.publication_id.in_(live_ids),
            m.VectorIndex.space == space,
            m.VectorIndex.complete.is_(False),
            or_(m.VectorIndex.retry_at.is_(None), m.VectorIndex.retry_at <= now),
        )
        .order_by(m.VectorIndex.publication_id)
        .with_for_update(skip_locked=True)
        .limit(1)
    )
    job = db.scalar(pending)
    if job is None:
        pub_id = db.scalar(
            live_ids.where(
                ~exists().where(
                    m.VectorIndex.publication_id == m.Publication.id,
                    m.VectorIndex.space == space,
                )
            )
            .order_by(m.Publication.id)
            .limit(1)
        )
        if pub_id is None:
            return False
        try:
            with db.begin_nested():
                job = m.VectorIndex(publication_id=pub_id, space=space)
                db.add(job)
                db.flush()
        except IntegrityError:
            return False

    row = db.execute(
        active("knowledge").where(m.Publication.id == job.publication_id)
    ).first()
    if row is None:
        return False
    parts = list(chunks(clean_material(row[1].content).text))
    try:
        vector = embed(cfg, parts[job.next_chunk])
    except (ProviderError, ValueError) as exc:
        job.failures += 1
        job.error = (
            str(exc) if isinstance(exc, ProviderError) else "provider_invalid_embedding"
        )
        job.retry_at = now + timedelta(
            seconds=min(3600, 30 * 2 ** min(job.failures, 7))
        )
        return True
    db.add(
        m.KnowledgeVector(
            publication_id=job.publication_id,
            space=space,
            chunk=job.next_chunk,
            embedding=vector,
        )
    )
    job.next_chunk += 1
    job.complete = job.next_chunk == len(parts)
    job.retry_at, job.error, job.failures = None, None, 0
    return True


def semantic_hits(db, q, filters, embed=embed_text):
    cfg = get_settings()
    space = configured_space(cfg)
    if not space:
        return {}, "keyword"
    stmt = active("knowledge").join(
        m.VectorIndex,
        and_(
            m.VectorIndex.publication_id == m.Publication.id,
            m.VectorIndex.space == space,
            m.VectorIndex.complete.is_(True),
        ),
    )
    for key, value in filters.items():
        if value:
            field = m.Revision.details[key].as_string()
            stmt = stmt.where(or_(field.is_(None), field == value))
    if db.scalar(stmt.with_only_columns(m.Publication.id).limit(1)) is None:
        return {}, "keyword"
    try:
        query_vector = embed(cfg, clean_material(q).text)
    except ProviderError:
        return {}, "keyword_fallback"
    candidates = stmt.with_only_columns(m.Publication.id)
    table = m.KnowledgeVector
    where = (table.space == space, table.publication_id.in_(candidates))
    if db.get_bind().dialect.name == "postgresql":
        score = 1 - func.min(table.embedding.cosine_distance(query_vector))
        rows = db.execute(
            select(table.publication_id, score)
            .where(*where)
            .group_by(table.publication_id)
            .having(score >= cfg.hub_vector_min_similarity)
            .order_by(score.desc())
            .limit(100)
        )
        return {p: float(s) for p, s in rows}, "hybrid"
    scores = {}
    norm = sqrt(sum(x * x for x in query_vector))
    for pub, vec in db.execute(
        select(table.publication_id, table.embedding).where(*where)
    ):
        sim = sum(a * b for a, b in zip(query_vector, vec)) / (
            norm * sqrt(sum(x * x for x in vec))
        )
        if sim >= cfg.hub_vector_min_similarity:
            scores[pub] = max(scores.get(pub, -1), sim)
    return scores, "hybrid"
