from sqlalchemy import Column, DateTime, ForeignKey, Integer, JSON, String

from app.models.database import Base


class PresalesCatalogVersion(Base):
    __tablename__ = "presales_catalog_versions"

    id = Column(Integer, primary_key=True)
    published_by = Column(Integer, nullable=False)
    published_at = Column(DateTime(timezone=True), nullable=False)
    payload = Column(JSON, nullable=False)


class PresalesDraft(Base):
    __tablename__ = "presales_drafts"

    id = Column(String(36), primary_key=True)
    owner_id = Column(Integer, nullable=False, index=True)
    catalog_version = Column(Integer, ForeignKey("presales_catalog_versions.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, index=True)
    resolution = Column(String(32), nullable=False)
    suggestion = Column(JSON, nullable=False)
    generation_ms = Column(Integer, nullable=False)
    outcome = Column(String(16), nullable=True)
    feedback_at = Column(DateTime(timezone=True), nullable=True)


class PresalesSessionProducts(Base):
    __tablename__ = "presales_session_products"

    owner_id = Column(Integer, primary_key=True)
    session_identity = Column(String(64), primary_key=True)
    skus = Column(JSON, nullable=False)


class PresalesMessageOrder(Base):
    __tablename__ = "presales_message_orders"

    owner_id = Column(Integer, primary_key=True)
    session_identity = Column(String(64), primary_key=True)
    message_identity = Column(String(64), primary_key=True)


class PresalesDraftRequest(Base):
    __tablename__ = "presales_draft_requests"

    owner_id = Column(Integer, primary_key=True)
    key = Column(String(36), primary_key=True)
    fingerprint = Column(String(64), nullable=False)
    draft_id = Column(String(36), ForeignKey("presales_drafts.id", ondelete="CASCADE"), nullable=False, unique=True)
