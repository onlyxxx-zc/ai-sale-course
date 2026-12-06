import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from time import perf_counter
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Response
from pydantic import Field, PositiveInt
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DBSession

from app.config import get_settings
from app.deps import get_current_user, require_admin
from app.models.chat import RawChat, Session as ChatSession
from app.models.database import get_db
from app.models.presales import (
    PresalesCatalogVersion, PresalesDraft, PresalesDraftRequest, PresalesMessageOrder, PresalesSessionProducts,
)
from app.models.user import User
from app.services.presales import (
    Catalog, DraftRequest, OrderContext, Outcome, PresalesModel, ProductSelection, Resolution, Sku, Suggestion,
    UnknownSku, suggest,
)


router = APIRouter(prefix="/api/presales", tags=["电商售前"], dependencies=[Depends(get_current_user)])


class CatalogResponse(PresalesModel):
    version: int
    published_at: datetime
    catalog: Catalog


class CatalogRevision(PresalesModel):
    version: int
    published_at: datetime
    published_by: int


class SessionDraftRequest(PresalesModel):
    message_id: PositiveInt
    target_sku: Sku | None = None


class MessageOrderContext(PresalesModel):
    order_context: OrderContext


class DraftSource(ProductSelection, MessageOrderContext):
    chat_session_id: int
    message_id: int
    target_sku: Sku | None = None


class DraftReview(PresalesModel):
    can_use: bool
    reasons: list[str] = Field(default_factory=list)


class DraftResponse(Suggestion):
    draft_id: UUID
    catalog_version: int
    created_at: datetime
    outcome: Outcome | None = None
    source_context: DraftSource | None = None
    review: DraftReview


class DraftSummary(PresalesModel):
    draft_id: UUID
    catalog_version: int
    created_at: datetime
    resolution: Resolution
    outcome: Outcome | None
    source_context: DraftSource | None


class DraftPage(PresalesModel):
    items: list[DraftSummary]
    next_before: UUID | None


class FeedbackRequest(PresalesModel):
    outcome: Outcome


class FeedbackResponse(FeedbackRequest):
    draft_id: UUID


class MetricsResponse(PresalesModel):
    since: datetime
    generated: int
    reviewed: int
    used: int
    use_rate_among_reviewed: float | None
    incorrect_rate_among_reviewed: float | None
    mean_generation_ms: float | None
    by_outcome: dict[Outcome, int] = Field(default_factory=dict)
    by_resolution: dict[Resolution, int] = Field(default_factory=dict)


def _as_utc(value: datetime) -> datetime:
    # SQLite returns naive values for DateTime(timezone=True); writes are always in UTC.
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _find_catalog(db: DBSession, version: int | None = None) -> PresalesCatalogVersion:
    statement = select(PresalesCatalogVersion)
    if version is not None:
        statement = statement.where(PresalesCatalogVersion.id == version)
    row = db.scalar(statement.order_by(PresalesCatalogVersion.id.desc()).limit(1))
    if row is None:
        raise HTTPException(404, "指定资料版本不存在" if version is not None else "店铺还没有发布售前资料")
    return row


def _catalog_response(row: PresalesCatalogVersion) -> CatalogResponse:
    return CatalogResponse(version=row.id, published_at=_as_utc(row.published_at),
                           catalog=Catalog.model_validate(row.payload))


def _draft_response(row: PresalesDraft, review: DraftReview) -> DraftResponse:
    data = {key: value for key, value in row.suggestion.items() if key != "_source_identity"}
    return DraftResponse(**data, draft_id=row.id, catalog_version=row.catalog_version, review=review,
                         created_at=_as_utc(row.created_at), outcome=row.outcome)


def _identity(*parts: str | int) -> str:
    # Imported IDs can be reused after a data reset. Bind only to the original record.
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


def _chat_session(db: DBSession, chat_session_id: int, *, lock: bool = False) -> tuple[ChatSession, str]:
    statement = select(ChatSession).where(ChatSession.id == chat_session_id, ChatSession.is_chatroom.is_(False))
    row = db.scalar(statement.with_for_update() if lock else statement)
    if row is None:
        raise HTTPException(404, "私聊会话不存在")
    if row.created_at is None:
        raise HTTPException(409, "会话缺少导入时间，无法安全绑定")
    return row, _identity(row.id, row.session_id, row.created_at.isoformat())


def _customer_message(db: DBSession, chat: ChatSession, message_id: int) -> tuple[str, str]:
    row = db.execute(select(RawChat.id, RawChat.content, RawChat.timestamp, RawChat.created_at).where(
        RawChat.id == message_id, RawChat.session_id == chat.session_id,
        RawChat.is_sender.is_(False), RawChat.msg_type == 1,
    )).one_or_none()
    if row is None:
        raise HTTPException(404, "会话中没有这条客户文本消息")
    question = (row.content or "").strip()
    if not question or len(question) > 1500:
        raise HTTPException(422, "仅支持 1 到 1500 字的客户文本消息")
    if row.created_at is None:
        raise HTTPException(409, "消息缺少导入时间，无法安全绑定")
    return question, _identity(row.id, row.timestamp, row.created_at.isoformat())


def _review_draft(db: DBSession, row: PresalesDraft) -> DraftResponse:
    result = _draft_response(row, DraftReview(can_use=False))
    reasons = result.review.reasons
    if db.scalar(select(func.max(PresalesCatalogVersion.id))) != row.catalog_version:
        reasons.append("catalog_changed")
    now = datetime.now(UTC)
    if any(not fact.is_current(now) for fact in result.evidence):
        reasons.append("evidence_expired")
    source = result.source_context
    if source is not None:
        expected = row.suggestion.get("_source_identity")
        try:
            chat, session_key = _chat_session(db, source.chat_session_id)
            _, message_key = _customer_message(db, chat, source.message_id)
        except HTTPException:
            reasons.append("source_unavailable")
        else:
            if expected != [session_key, message_key]:
                reasons.append("source_changed")
            else:
                order = db.get(PresalesMessageOrder, (row.owner_id, session_key, message_key))
                current_order = OrderContext.EXISTING_ORDER if order else OrderContext.UNKNOWN
                if current_order != source.order_context:
                    reasons.append("order_context_changed")
                if not order and source.order_context == OrderContext.UNKNOWN:
                    products = db.get(PresalesSessionProducts, (row.owner_id, session_key))
                    if (products.skus if products else []) != source.skus:
                        reasons.append("products_changed")
    result.review.can_use = result.resolution == Resolution.READY and not reasons
    return result


def _request_key(key: UUID | None, scope: str, request: PresalesModel) -> tuple[str, str] | None:
    if key is None:
        return None
    secret = get_settings().jwt_secret_key.encode()
    body = json.dumps([scope, request.model_dump(mode="json")], sort_keys=True, ensure_ascii=False).encode()
    return str(key), hmac.new(secret, body, hashlib.sha256).hexdigest()


def _replay_draft(db: DBSession, owner_id: int, key: tuple[str, str] | None) -> DraftResponse | None:
    if key is None:
        return None
    previous = db.get(PresalesDraftRequest, (owner_id, key[0]))
    if previous is None:
        return None
    if not hmac.compare_digest(previous.fingerprint, key[1]):
        raise HTTPException(409, "此 Idempotency-Key 已用于其他草稿请求")
    return _review_draft(db, db.get(PresalesDraft, previous.draft_id))


def _store_draft(db: DBSession, user: User, row: PresalesCatalogVersion, request: DraftRequest,
                 start: float, response: Response, key: tuple[str, str] | None = None,
                 source: DraftSource | None = None, identity: tuple[str, str] | None = None) -> DraftResponse:
    now = datetime.now(UTC)
    try:
        from app.services.shop_catalog import maybe_shared_catalog

        suggestion = suggest(maybe_shared_catalog(Catalog.model_validate(row.payload)), request, now)
    except UnknownSku as exc:
        raise HTTPException(422, f"已发布资料中没有这些 SKU：{exc}") from exc
    payload = suggestion.model_dump(mode="json")
    if source is not None:
        payload["source_context"] = source.model_dump(mode="json")
        payload["_source_identity"] = list(identity) if identity else None
    draft = PresalesDraft(
        id=str(uuid4()), owner_id=user.id, catalog_version=row.id, created_at=now,
        resolution=suggestion.resolution.value, suggestion=payload,
        generation_ms=round((perf_counter() - start) * 1000),
    )
    owner_id = user.id
    db.add(draft)
    try:
        if key is not None:
            db.flush()
            db.add(PresalesDraftRequest(owner_id=owner_id, key=key[0], fingerprint=key[1], draft_id=draft.id))
        db.commit()
    except IntegrityError:
        db.rollback()
        replay = _replay_draft(db, owner_id, key)
        if replay is None:
            raise
        response.status_code = 200
        return replay
    return _review_draft(db, draft)


def _publish_catalog(catalog: Catalog, admin_id: int, db: DBSession) -> CatalogResponse:
    row = PresalesCatalogVersion(published_by=admin_id, published_at=datetime.now(UTC),
                                 payload=catalog.model_dump(mode="json"))
    db.add(row)
    db.flush()
    response = _catalog_response(row)
    db.commit()
    return response


@router.post("/catalog/publish", status_code=201, response_model=CatalogResponse)
def publish_catalog(catalog: Catalog, admin: User = Depends(require_admin), db: DBSession = Depends(get_db)):
    """发布完整的单店资料快照；旧版本仍可查，失败不会替换旧版本。"""
    return _publish_catalog(catalog, admin.id, db)


@router.get("/catalog/revisions", response_model=list[CatalogRevision], dependencies=[Depends(require_admin)])
def list_catalog_revisions(before: int | None = Query(default=None, gt=0), limit: int = Query(20, ge=1, le=100),
                           db: DBSession = Depends(get_db)):
    revisions = select(PresalesCatalogVersion.id, PresalesCatalogVersion.published_at, PresalesCatalogVersion.published_by)
    if before is not None:
        revisions = revisions.where(PresalesCatalogVersion.id < before)
    return [CatalogRevision(version=r.id, published_at=_as_utc(r.published_at), published_by=r.published_by)
            for r in db.execute(revisions.order_by(PresalesCatalogVersion.id.desc()).limit(limit))]


@router.post("/catalog/revisions/{version}/restore", status_code=201, response_model=CatalogResponse)
def restore_catalog(version: int = Path(gt=0), admin: User = Depends(require_admin), db: DBSession = Depends(get_db)):
    """将历史资料重新发布为新版本，原有事实的有效期保持不变。"""
    return _publish_catalog(Catalog.model_validate(_find_catalog(db, version).payload), admin.id, db)


@router.get("/catalog", response_model=CatalogResponse)
def get_catalog(version: int | None = Query(None, ge=1), db: DBSession = Depends(get_db)):
    """取最新发布资料；指定版本可追溯历史回复。"""
    return _catalog_response(_find_catalog(db, version))


@router.get("/sessions/{chat_session_id}/products", response_model=ProductSelection)
def get_session_products(chat_session_id: int = Path(gt=0), user: User = Depends(get_current_user),
                         db: DBSession = Depends(get_db)):
    """读取当前账号在该私聊中的商品选择。"""
    _, session_key = _chat_session(db, chat_session_id)
    binding = db.get(PresalesSessionProducts, (user.id, session_key))
    return ProductSelection(skus=binding.skus if binding else [])


@router.put("/sessions/{chat_session_id}/products", response_model=ProductSelection)
def set_session_products(selection: ProductSelection, chat_session_id: int = Path(gt=0),
                         user: User = Depends(get_current_user), db: DBSession = Depends(get_db)):
    """更新当前账号选中的商品；空数组清除绑定。"""
    _, session_key = _chat_session(db, chat_session_id, lock=True)
    binding = db.get(PresalesSessionProducts, (user.id, session_key))
    if selection.skus:
        catalog = Catalog.model_validate(_find_catalog(db).payload)
        valid_skus = {product.sku for product in catalog.products}
        if not valid_skus.issuperset(selection.skus):
            raise HTTPException(422, "所选 SKU 不在当前发布的资料中")
        if binding is None:
            db.add(PresalesSessionProducts(owner_id=user.id, session_identity=session_key, skus=selection.skus))
        else:
            binding.skus = selection.skus
    elif binding is not None:
        db.delete(binding)
    db.commit()
    return selection


@router.get("/sessions/{chat_session_id}/messages/{message_id}/order-context", response_model=MessageOrderContext)
def get_message_order_context(chat_session_id: int = Path(gt=0), message_id: int = Path(gt=0),
                              user: User = Depends(get_current_user), db: DBSession = Depends(get_db)):
    """读取当前账号对这条客户消息确认的订单上下文。"""
    chat, session_key = _chat_session(db, chat_session_id)
    _, message_key = _customer_message(db, chat, message_id)
    binding = db.get(PresalesMessageOrder, (user.id, session_key, message_key))
    return MessageOrderContext(order_context=OrderContext.EXISTING_ORDER if binding else OrderContext.UNKNOWN)


@router.put("/sessions/{chat_session_id}/messages/{message_id}/order-context", response_model=MessageOrderContext)
def set_message_order_context(context: MessageOrderContext, chat_session_id: int = Path(gt=0),
                              message_id: int = Path(gt=0), user: User = Depends(get_current_user),
                              db: DBSession = Depends(get_db)):
    """只标记这条消息；unknown 清除标记，不记录订单号。"""
    chat, session_key = _chat_session(db, chat_session_id, lock=True)
    _, message_key = _customer_message(db, chat, message_id)
    binding = db.get(PresalesMessageOrder, (user.id, session_key, message_key))
    if context.order_context == OrderContext.EXISTING_ORDER and binding is None:
        db.add(PresalesMessageOrder(owner_id=user.id, session_identity=session_key, message_identity=message_key))
    elif context.order_context == OrderContext.UNKNOWN and binding is not None:
        db.delete(binding)
    db.commit()
    return context


@router.post("/sessions/{chat_session_id}/drafts", status_code=201, response_model=DraftResponse,
             responses={200: {"model": DraftResponse, "description": "Existing idempotent draft"}})
def create_session_draft(prepared: SessionDraftRequest, response: Response, chat_session_id: int = Path(gt=0),
                         idempotency_key: UUID | None = Header(default=None),
                         user: User = Depends(get_current_user), db: DBSession = Depends(get_db)):
    """按所选私聊的真实客户消息、当前账号的商品和逐条订单标记生成回复。"""
    start = perf_counter()
    key = _request_key(idempotency_key, f"session:{chat_session_id}", prepared)
    replay = _replay_draft(db, user.id, key)
    if replay is not None:
        response.status_code = 200
        return replay
    chat, session_key = _chat_session(db, chat_session_id)
    question, message_key = _customer_message(db, chat, prepared.message_id)
    products = db.get(PresalesSessionProducts, (user.id, session_key))
    order = db.get(PresalesMessageOrder, (user.id, session_key, message_key))
    skus = products.skus if products else []
    catalog = _find_catalog(db)
    if order:
        # Stale product selection must not prevent a known order from being routed for verification.
        skus = []
    elif skus and not {product["sku"] for product in catalog.payload["products"]}.issuperset(skus):
        raise HTTPException(409, "会话中的商品已下架或变更，请重新选择")
    if not order and prepared.target_sku is not None and prepared.target_sku not in skus:
        raise HTTPException(422, "目标 SKU 必须是当前会话所选商品之一")
    target_sku = None if order else prepared.target_sku
    order_context = OrderContext.EXISTING_ORDER if order else OrderContext.UNKNOWN
    request = DraftRequest(question=question, skus=skus, target_sku=target_sku, order_context=order_context)
    source = DraftSource(chat_session_id=chat_session_id, message_id=prepared.message_id, skus=skus,
                         target_sku=target_sku, order_context=order_context)
    return _store_draft(db, user, catalog, request, start, response, key, source, (session_key, message_key))


@router.post("/drafts", status_code=201, response_model=DraftResponse,
             responses={200: {"model": DraftResponse, "description": "Existing idempotent draft"}})
def create_draft(request: DraftRequest, response: Response, idempotency_key: UUID | None = Header(default=None),
                 user: User = Depends(get_current_user), db: DBSession = Depends(get_db)):
    """依据当前发布资料生成回复草稿、核实事项和下一步建议。"""
    start = perf_counter()
    key = _request_key(idempotency_key, "manual", request)
    replay = _replay_draft(db, user.id, key)
    if replay is not None:
        response.status_code = 200
        return replay
    return _store_draft(db, user, _find_catalog(db), request, start, response, key)


@router.get("/drafts", response_model=DraftPage)
def list_drafts(before: UUID | None = Query(None), limit: int = Query(20, ge=1, le=100),
                user: User = Depends(get_current_user), db: DBSession = Depends(get_db)):
    """列出当前账号的历史草稿，详情接口会复核当前资料及证据。"""
    drafts = select(PresalesDraft).where(PresalesDraft.owner_id == user.id)
    if before is not None:
        anchor = db.execute(select(PresalesDraft.created_at, PresalesDraft.id).where(
            PresalesDraft.owner_id == user.id, PresalesDraft.id == str(before),
        )).one_or_none()
        if anchor is None:
            raise HTTPException(404, "草稿分页游标不存在")
        t, draft_id = anchor
        drafts = drafts.where((PresalesDraft.created_at < t) | (
            (PresalesDraft.created_at == t) & (PresalesDraft.id < draft_id)))
    rows = db.scalars(drafts.order_by(PresalesDraft.created_at.desc(), PresalesDraft.id.desc()).limit(limit + 1)).all()
    items = [DraftSummary(draft_id=row.id, catalog_version=row.catalog_version, created_at=_as_utc(row.created_at),
                          resolution=row.resolution, outcome=row.outcome,
                          source_context=row.suggestion.get("source_context")) for row in rows[:limit]]
    return DraftPage(items=items, next_before=items[-1].draft_id if len(rows) > limit else None)


@router.get("/drafts/{draft_id}", response_model=DraftResponse)
def get_draft(draft_id: UUID, user: User = Depends(get_current_user), db: DBSession = Depends(get_db)):
    """由创建者查询当时生成的回复、证据和反馈结果。"""
    draft = db.scalar(select(PresalesDraft).where(PresalesDraft.id == str(draft_id), PresalesDraft.owner_id == user.id))
    if draft is None:
        raise HTTPException(404, "草稿不存在")
    return _review_draft(db, draft)


@router.put("/drafts/{draft_id}/feedback", response_model=FeedbackResponse)
def record_feedback(draft_id: UUID, feedback: FeedbackRequest, user: User = Depends(get_current_user),
                    db: DBSession = Depends(get_db)):
    """只接受草稿创建者的反馈；每份草稿在统计中最多计一次。"""
    match = (PresalesDraft.id == str(draft_id), PresalesDraft.owner_id == user.id)
    result = db.execute(update(PresalesDraft).where(
        *match, PresalesDraft.outcome.is_distinct_from(feedback.outcome.value),
    ).values(outcome=feedback.outcome.value, feedback_at=datetime.now(UTC)))
    if result.rowcount == 0 and db.scalar(select(PresalesDraft.id).where(*match)) is None:
        raise HTTPException(404, "草稿不存在")
    db.commit()
    return FeedbackResponse(draft_id=draft_id, outcome=feedback.outcome)


@router.get("/metrics", response_model=MetricsResponse, dependencies=[Depends(require_admin)])
def metrics(days: int = Query(30, ge=1, le=90), db: DBSession = Depends(get_db)):
    """按草稿创建时间统计，使用率包含直接采用和编辑后采用。"""
    since = datetime.now(UTC) - timedelta(days=days)
    rows = db.execute(select(
        PresalesDraft.resolution, PresalesDraft.outcome, func.count(), func.sum(PresalesDraft.generation_ms),
    ).where(PresalesDraft.created_at >= since).group_by(PresalesDraft.resolution, PresalesDraft.outcome))
    by_outcome = dict.fromkeys(Outcome, 0)
    by_resolution = dict.fromkeys(Resolution, 0)
    generated = total_ms = 0
    for resolution, outcome, count, group_ms in rows:
        by_resolution[Resolution(resolution)] += count
        if outcome is not None:
            by_outcome[Outcome(outcome)] += count
        generated += count
        total_ms += group_ms
    reviewed = sum(by_outcome.values())
    used = by_outcome[Outcome.ACCEPTED] + by_outcome[Outcome.EDITED]
    return MetricsResponse(
        since=since, generated=generated, reviewed=reviewed, used=used,
        use_rate_among_reviewed=used / reviewed if reviewed else None,
        incorrect_rate_among_reviewed=by_outcome[Outcome.INCORRECT] / reviewed if reviewed else None,
        mean_generation_ms=round(total_ms / generated, 2) if generated else None,
        by_outcome=by_outcome, by_resolution=by_resolution,
    )
