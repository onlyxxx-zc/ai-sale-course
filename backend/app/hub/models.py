from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase
from pgvector.sqlalchemy import Vector


class HubBase(DeclarativeBase):
    pass


def utcnow():
    return datetime.now(UTC)


def stamp():
    return Column(DateTime(timezone=True), default=utcnow, nullable=False)


class Profile(HubBase):
    __tablename__ = "hub_profiles"
    user_id = Column(Integer, primary_key=True)
    team = Column(String(80), nullable=False)
    job = Column(String(80), nullable=False)


class WorkspaceIdentity(HubBase):
    __tablename__ = "hub_workspace_identities"
    workspace_user_id = Column(Integer, primary_key=True, autoincrement=False)
    workspace_username = Column(String(50), nullable=False)
    hub_user_id = Column(Integer, nullable=False, unique=True)


class Batch(HubBase):
    __tablename__ = "hub_batches"
    id = Column(Integer, primary_key=True)
    source_ref = Column(String(250), nullable=False)
    origin = Column(String(20), nullable=False)
    split = Column(String(16), nullable=False)
    format = Column(String(12), nullable=False)
    identity = Column(String(64), unique=True, nullable=False)
    raw = Column(LargeBinary, nullable=False)
    created_by = Column(Integer, nullable=False)
    created_at = stamp()
    rule = Column(String(40), nullable=False)
    mapping = Column(JSON, nullable=False)


class Asset(HubBase):
    __tablename__ = "hub_assets"
    __table_args__ = (
        UniqueConstraint("batch_id", "line"),
        Index("ix_hub_work", "state", "id"),
    )
    id = Column(Integer, primary_key=True)
    batch_id = Column(Integer, ForeignKey("hub_batches.id"), nullable=False, index=True)
    line = Column(Integer, nullable=False)
    original = Column(Text, nullable=False)
    parsed = Column(Text, nullable=False)
    state = Column(String(20), nullable=False, default="queued")
    group_key = Column(String(250), nullable=False, index=True)
    version = Column(Integer, nullable=False, default=0)
    duplicate_of = Column(Integer)
    issues = Column(JSON, nullable=False, default=list)
    failure = Column(String(100))
    parse_error = Column(String(100))
    digest = Column(String(64), index=True)
    created_at = stamp()


class MediaSource(HubBase):
    __tablename__ = "hub_media_sources"
    id = Column(Integer, primary_key=True)
    url = Column(String(1000), unique=True, nullable=False)
    title = Column(String(120), nullable=False)
    allowed_uses = Column(JSON, nullable=False)
    interval_hours = Column(Integer, nullable=False)
    next_check = Column(DateTime(timezone=True), index=True)
    last_check = Column(DateTime(timezone=True))
    last_error = Column(String(60))
    latest_job_id = Column(Integer)
    created_by = Column(Integer, nullable=False)


class MediaJob(HubBase):
    __tablename__ = "hub_media_jobs"
    id = Column(Integer, primary_key=True)
    fingerprint = Column(String(64), nullable=False, unique=True)
    input_digest = Column(String(64), nullable=False)
    parser_version = Column(String(40), nullable=False)
    object_key = Column(String(255), nullable=False)
    title = Column(String(120), nullable=False)
    media_type = Column(String(60), nullable=False)
    allowed_uses = Column(JSON, nullable=False)
    state = Column(String(20), nullable=False, default="queued", index=True)
    failure = Column(String(60))
    attempts = Column(Integer, nullable=False, default=0)
    lease_until = Column(DateTime(timezone=True))
    source_id = Column(Integer, ForeignKey("hub_media_sources.id"), index=True)
    batch_id = Column(Integer, ForeignKey("hub_batches.id"), unique=True)
    pages = Column(JSON, nullable=False, default=list)
    created_by = Column(Integer, nullable=False)
    created_at = stamp()


class MediaPublication(HubBase):
    __tablename__ = "hub_media_publications"
    publication_id = Column(Integer, ForeignKey("hub_publications.id"), primary_key=True)
    allow_original = Column(Boolean, nullable=False, default=False)


class Revision(HubBase):
    __tablename__ = "hub_revisions"
    __table_args__ = (UniqueConstraint("asset_id", "version"),)
    id = Column(Integer, primary_key=True)
    asset_id = Column(Integer, ForeignKey("hub_assets.id"), nullable=False, index=True)
    version = Column(Integer, nullable=False)
    content = Column(Text, nullable=False)
    details = Column(JSON, nullable=False)
    issues = Column(JSON, nullable=False)
    created_by = Column(Integer, nullable=False)
    created_at = stamp()


class Decision(HubBase):
    __tablename__ = "hub_decisions"
    id = Column(Integer, primary_key=True)
    revision_id = Column(
        Integer, ForeignKey("hub_revisions.id"), unique=True, nullable=False
    )
    approved = Column(Boolean, nullable=False)
    reason = Column(String(500), nullable=False)
    reviewer = Column(Integer, nullable=False)
    created_at = stamp()


class Publication(HubBase):
    __tablename__ = "hub_publications"
    id = Column(Integer, primary_key=True)
    asset_id = Column(Integer, ForeignKey("hub_assets.id"), nullable=False, index=True)
    revision_id = Column(Integer, ForeignKey("hub_revisions.id"), nullable=False)
    purpose = Column(String(20), nullable=False, index=True)
    active = Column(Boolean, nullable=False, default=True)
    valid_from = Column(DateTime(timezone=True), nullable=False)
    valid_until = Column(DateTime(timezone=True))
    publisher = Column(Integer, nullable=False)
    created_at = stamp()


class Partition(HubBase):
    """One persistent use per provenance/content group, including withdrawn versions."""

    __tablename__ = "hub_partitions"
    key = Column(String(320), primary_key=True)
    bucket = Column(String(16), nullable=False)


class Signature(HubBase):
    __tablename__ = "hub_signatures"
    asset_id = Column(Integer, ForeignKey("hub_assets.id"), primary_key=True)
    band = Column(String(16), primary_key=True, index=True)
    signature = Column(JSON, nullable=False)


class KnowledgeTerm(HubBase):
    __tablename__ = "hub_knowledge_terms"
    publication_id = Column(
        Integer, ForeignKey("hub_publications.id"), primary_key=True
    )
    term = Column(String(160), primary_key=True, index=True)


VECTOR_DIMENSIONS = 2048


class VectorIndex(HubBase):
    __tablename__ = "hub_vector_index"
    publication_id = Column(
        Integer, ForeignKey("hub_publications.id"), primary_key=True
    )
    space = Column(String(64), primary_key=True)
    next_chunk = Column(Integer, nullable=False, default=0)
    complete = Column(Boolean, nullable=False, default=False)
    failures = Column(Integer, nullable=False, default=0)
    retry_at = Column(DateTime(timezone=True))
    error = Column(String(80))


class KnowledgeVector(HubBase):
    __tablename__ = "hub_knowledge_vectors"
    publication_id = Column(
        Integer, ForeignKey("hub_publications.id"), primary_key=True
    )
    space = Column(String(64), primary_key=True)
    chunk = Column(Integer, primary_key=True)
    embedding = Column(
        Vector(VECTOR_DIMENSIONS).with_variant(JSON(), "sqlite"), nullable=False
    )


class Manifest(HubBase):
    __tablename__ = "hub_manifests"
    id = Column(Integer, primary_key=True)
    digest = Column(String(64), nullable=False, unique=True)
    entries = Column(JSON, nullable=False)
    exclusions = Column(JSON, nullable=False)
    created_at = stamp()


class Audit(HubBase):
    __tablename__ = "hub_audit"
    id = Column(Integer, primary_key=True)
    actor = Column(Integer, nullable=False)
    action = Column(String(48), nullable=False)
    subject = Column(String(100), nullable=False)
    created_at = stamp()


class Question(HubBase):
    __tablename__ = "hub_questions"
    id = Column(Integer, primary_key=True)
    publication_id = Column(
        Integer, ForeignKey("hub_publications.id"), nullable=False, index=True
    )
    skill = Column(String(80), nullable=False)
    job = Column(String(80), nullable=False)
    difficulty = Column(String(12), nullable=False)
    prompt = Column(Text, nullable=False)
    answer = Column(Text, nullable=False)
    rubric = Column(JSON, nullable=False)
    redlines = Column(JSON, nullable=False)
    approved = Column(Boolean, nullable=False, default=False)
    generated_by = Column(String(100), nullable=False)
    created_at = stamp()


class Learning(HubBase):
    __tablename__ = "hub_learning"
    __table_args__ = (UniqueConstraint("employee", "publication_id"),)
    id = Column(Integer, primary_key=True)
    employee = Column(Integer, nullable=False, index=True)
    publication_id = Column(Integer, ForeignKey("hub_publications.id"), nullable=False)
    completed = Column(Boolean, nullable=False, default=False)


class Attempt(HubBase):
    __tablename__ = "hub_attempts"
    id = Column(Integer, primary_key=True)
    employee = Column(Integer, nullable=False, index=True)
    job = Column(String(80), nullable=False)
    kind = Column(String(16), nullable=False)
    state = Column(String(20), nullable=False)
    snapshot = Column(JSON, nullable=False)
    answers = Column(JSON)
    evaluation = Column(JSON)
    manual = Column(JSON)
    failure = Column(String(100))
    created_at = stamp()


class QuestionBankEntry(HubBase):
    __tablename__ = "hub_question_bank"
    question_id = Column(Integer, ForeignKey("hub_questions.id"), primary_key=True)
    family_id = Column(Integer, ForeignKey("hub_questions.id"), nullable=False, index=True)
    pool = Column(String(16), nullable=False, index=True)
    points = Column(JSON, nullable=False)
    enabled = Column(Boolean, nullable=False, default=True)


class ExamBlueprint(HubBase):
    __tablename__ = "hub_exam_blueprints"
    __table_args__ = (UniqueConstraint("job", "version"),)
    id = Column(Integer, primary_key=True)
    job = Column(String(80), nullable=False)
    version = Column(Integer, nullable=False)
    rules = Column(JSON, nullable=False)
    created_by = Column(Integer, nullable=False)
    created_at = stamp()


class AssessmentRun(HubBase):
    __tablename__ = "hub_assessment_runs"
    attempt_id = Column(Integer, ForeignKey("hub_attempts.id"), primary_key=True)
    config = Column(JSON, nullable=False)
    draft = Column(JSON)
    ai_meta = Column(JSON)
    review = Column(JSON)
    result = Column(JSON)
    cancelled = Column(Boolean, nullable=False, default=False)


class AssessmentResult(HubBase):
    __tablename__ = "hub_assessment_results"
    id = Column(Integer, primary_key=True)
    attempt_id = Column(Integer, ForeignKey("hub_assessment_runs.attempt_id"), nullable=False, index=True)
    data = Column(JSON, nullable=False)
    created_at = stamp()


class StudyExposure(HubBase):
    __tablename__ = "hub_study_exposures"
    employee = Column(Integer, primary_key=True)
    question_id = Column(Integer, ForeignKey("hub_questions.id"), primary_key=True)


class VariantDraft(HubBase):
    __tablename__ = "hub_variant_drafts"
    id = Column(Integer, primary_key=True)
    parent_id = Column(Integer, ForeignKey("hub_questions.id"), nullable=False)
    requested_by = Column(Integer, nullable=False)
    state = Column(String(20), nullable=False)
    result = Column(JSON)


class WeakEvidence(HubBase):
    __tablename__ = "hub_weak_evidence"
    attempt_id = Column(Integer, ForeignKey("hub_assessment_runs.attempt_id"), primary_key=True)
    question_id = Column(Integer, ForeignKey("hub_questions.id"), primary_key=True)
    employee = Column(Integer, nullable=False, index=True)
    data = Column(JSON, nullable=False)


class Generation(HubBase):
    __tablename__ = "hub_generation"
    id = Column(Integer, primary_key=True)
    publication_id = Column(Integer, ForeignKey("hub_publications.id"), nullable=False)
    requested_by = Column(Integer, nullable=False)
    job = Column(String(80), nullable=False)
    skill = Column(String(80), nullable=False)
    difficulty = Column(String(12), nullable=False)
    state = Column(String(20), nullable=False)
    question_id = Column(Integer, ForeignKey("hub_questions.id"))
    failure = Column(String(100))
    created_at = stamp()


class ContentIssue(HubBase):
    __tablename__ = "hub_content_issues"
    id = Column(Integer, primary_key=True)
    publication_id = Column(Integer, ForeignKey("hub_publications.id"), nullable=False)
    reporter = Column(Integer, nullable=False)
    reason = Column(Text, nullable=False)
    status = Column(String(12), nullable=False, default="open")
    resolution = Column(Text)
    created_at = stamp()
