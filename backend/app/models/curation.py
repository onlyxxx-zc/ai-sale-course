from sqlalchemy import Column, DateTime, ForeignKey, Integer, JSON, String, Text, UniqueConstraint

from app.models.database import Base


class CurationBatch(Base):
    __tablename__ = "curation_batches"

    id = Column(Integer, primary_key=True)
    source_format = Column(String(8), nullable=False)
    source_ref = Column(String(100), nullable=True)
    source_digest = Column(String(64), nullable=False, unique=True)
    created_by = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False)


class CurationItem(Base):
    __tablename__ = "curation_items"
    __table_args__ = (UniqueConstraint("batch_id", "approved_digest", name="uq_curation_approved_content"),)

    id = Column(Integer, primary_key=True)
    batch_id = Column(Integer, ForeignKey("curation_batches.id", ondelete="CASCADE"), nullable=False, index=True)
    source_line = Column(Integer, nullable=False)
    raw_text = Column(Text, nullable=False)
    cleaned_text = Column(Text, nullable=False)
    issues = Column(JSON, nullable=False)
    duplicate_of_line = Column(Integer, nullable=True)
    status = Column(String(16), nullable=False, index=True)
    revision = Column(Integer, nullable=False, default=1)
    approved_digest = Column(String(64), nullable=True)
    reviewed_by = Column(Integer, nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
