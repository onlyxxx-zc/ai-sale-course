# -*- coding: utf-8 -*-
"""
聊天记录相关 API
"""
import os
import re
from fastapi import APIRouter, Depends, Query, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session as DBSession
from sqlalchemy import desc, func, or_
from typing import List, Optional
from pydantic import BaseModel
from datetime import datetime, timezone

from app.models.database import get_db
from app.deps import get_current_user
from app.models.chat import (
    Contact, CustomConversation, KnowledgeArticle, KnowledgeChunk,
    LabeledConversation, RawChat, Session, StagingConversation,
)
from app.config import get_settings
from app.services.ecom_corpus import CORPUS_PREFIXES, SCENE_GROUPS

settings = get_settings()

router = APIRouter(prefix="/api/chats", tags=["chats"])

# 时间过滤：只显示 2025年10月 及以后的数据
MIN_TIMESTAMP = 1759248000  # 2025-10-01 00:00:00 CST (秒级)
CUSTOM_SESSION_PREFIX = "custom:"


# ==================== 响应模型 ====================

class SessionResponse(BaseModel):
    """会话响应"""
    id: int
    session_id: str
    display_name: Optional[str]
    is_chatroom: bool
    last_message: Optional[str]
    last_time: Optional[int]
    message_count: int
    is_weflow: bool = False
    
    class Config:
        from_attributes = True


class MessageResponse(BaseModel):
    """消息响应"""
    id: int
    local_id: Optional[int]
    session_id: str
    sender_wxid: Optional[str]
    sender_name: Optional[str]
    content: Optional[str]
    msg_type: int
    is_sender: bool
    timestamp: int
    display_content: Optional[str]
    voice_path: Optional[str] = None
    voice_transcript: Optional[str] = None
    
    class Config:
        from_attributes = True


class ContactResponse(BaseModel):
    """联系人响应"""
    id: int
    wxid: str
    alias: Optional[str]
    nickname: Optional[str]
    remark: Optional[str]
    display_name: Optional[str]
    avatar_url: Optional[str]
    is_chatroom: bool
    
    class Config:
        from_attributes = True


class PaginatedResponse(BaseModel):
    """分页响应"""
    items: List
    total: int
    page: int
    page_size: int
    has_more: bool


def _custom_conversation(db: DBSession, session_id: str) -> CustomConversation:
    key = session_id.removeprefix(CUSTOM_SESSION_PREFIX)
    if re.fullmatch(r"[1-9][0-9]{0,9}", key) and int(key) <= 2147483647:
        row = db.get(CustomConversation, int(key))
        if row is not None:
            return row
    raise HTTPException(status_code=404, detail="Session not found")


def _custom_session(row: CustomConversation) -> SessionResponse:
    turns = row.conversation_json or []
    created_at = row.created_at
    if created_at is not None and created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=timezone.utc)
    return SessionResponse(
        id=row.id,
        session_id=f"{CUSTOM_SESSION_PREFIX}{row.id}",
        display_name=row.title or f"自建对话 #{row.id}",
        is_chatroom=False,
        last_message=turns[-1]["content"] if turns else None,
        last_time=int(created_at.timestamp()) if created_at is not None else None,
        message_count=len(turns),
    )


def _message_responses(db: DBSession, messages: list[RawChat]) -> list[MessageResponse]:
    imported = [msg for msg in messages if (msg.source_db or "").startswith("weflow")]
    sender_ids = {msg.sender_wxid for msg in imported if msg.sender_wxid}
    contacts = {
        contact.wxid: (contact.nickname or contact.display_name)
        for contact in db.query(Contact).filter(Contact.wxid.in_(sender_ids))
    } if sender_ids else {}
    result = []
    for msg in messages:
        response = MessageResponse.model_validate(msg)
        if (msg.source_db or "").startswith("weflow"):
            sender_name = (msg.sender_name or "").strip()
            if not sender_name or sender_name == msg.sender_wxid or (
                sender_name == "客服" and msg.sender_wxid == "self"
            ):
                response.sender_name = contacts.get(msg.sender_wxid) or None
        result.append(response)
    return result


# ==================== API 端点 ====================

@router.get("/sessions", response_model=PaginatedResponse)
def get_sessions(
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
    search: Optional[str] = None,
    session_type: Optional[str] = Query(None, description="会话类型: all, private, chatroom"),
    exclude_chatroom: bool = Query(True, description="是否排除群聊（默认排除）"),
    scene: Optional[str] = Query(None, description="青山语料的 scene 原词"),
    scene_group: Optional[str] = Query(None, description="售前、订单与售后、退换退款、质量、维权投诉、差评、补偿"),
    corpus: Optional[str] = Query(None, description="weflow、custom、demo、shop、qingshan-cs、qingshan-as"),
    db: DBSession = Depends(get_db)
):
    """
    获取会话列表
    - 默认只显示私聊（exclude_chatroom=True）
    - 默认只显示2025年10月之后有消息的会话
    """
    if corpus == "custom":
        query = db.query(CustomConversation)
        if session_type == "chatroom":
            query = query.filter(False)
        if search:
            query = query.filter(or_(
                CustomConversation.title.icontains(search, autoescape=True),
                CustomConversation.description.icontains(search, autoescape=True),
            ))
        total = query.count()
        rows = query.order_by(CustomConversation.created_at.desc().nullslast(), CustomConversation.id.desc()) \
            .offset((page - 1) * page_size).limit(page_size).all()
        return PaginatedResponse(
            items=[_custom_session(row) for row in rows], total=total,
            page=page, page_size=page_size, has_more=page * page_size < total,
        )

    query = db.query(Session)
    
    if corpus == "weflow":
        imported_ids = db.query(RawChat.session_id).filter(RawChat.source_db.like("weflow%"))
        query = query.filter(Session.session_id.in_(imported_ids))
    else:
        query = query.filter(Session.last_time >= MIN_TIMESTAMP)
    
    # 群聊过滤
    if session_type == "private":
        query = query.filter(Session.is_chatroom == False)
    elif session_type == "chatroom":
        query = query.filter(Session.is_chatroom == True)
    elif exclude_chatroom:
        # 默认排除群聊
        query = query.filter(Session.is_chatroom == False)
    
    # 搜索过滤
    if search:
        query = query.filter(Session.display_name.ilike(f"%{search}%"))

    if corpus is not None and corpus != "weflow":
        prefixes = CORPUS_PREFIXES.get(corpus)
        if prefixes is None:
            raise HTTPException(status_code=400, detail="未知语料来源")
        query = query.filter(or_(*[
            Session.session_id.startswith(prefix, autoescape=True) for prefix in prefixes
        ]))

    if scene_group is not None and scene_group not in SCENE_GROUPS:
        raise HTTPException(status_code=400, detail="未知场景分组")
    if scene is not None or scene_group is not None:
        file_key = None
        scenes = [scene] if scene is not None else []
        if scene_group is not None:
            file_key, group_scenes = SCENE_GROUPS[scene_group]
            if scene is None:
                scenes = list(group_scenes)
            elif scene in group_scenes:
                scenes = [scene]
            else:
                scenes = []
        if not scenes:
            return PaginatedResponse(
                items=[], total=0, page=page, page_size=page_size, has_more=False
            )
        scene_ids = db.query(RawChat.session_id).filter(RawChat.auto_category.in_(scenes))
        if file_key is not None:
            scene_ids = scene_ids.filter(
                RawChat.session_id.startswith(f"{file_key}#", autoescape=True)
            )
        query = query.filter(Session.session_id.in_(scene_ids))
    
    # 统计总数
    total = query.count()
    
    # 分页查询
    sessions = query.order_by(desc(Session.last_time))\
        .offset((page - 1) * page_size)\
        .limit(page_size)\
        .all()
    
    return PaginatedResponse(
        items=[SessionResponse.model_validate(s).model_copy(update={"is_weflow": corpus == "weflow"}) for s in sessions],
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total
    )


@router.get("/sessions/{session_id}", response_model=SessionResponse)
def get_session(session_id: str, db: DBSession = Depends(get_db)):
    """获取单个会话详情"""
    if session_id.startswith(CUSTOM_SESSION_PREFIX):
        return _custom_session(_custom_conversation(db, session_id))
    session = db.query(Session).filter(Session.session_id == session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    imported = db.query(RawChat.id).filter(
        RawChat.session_id == session_id, RawChat.source_db.like("weflow%"),
    ).first() is not None
    return SessionResponse.model_validate(session).model_copy(update={"is_weflow": imported})


@router.delete("/sessions/{session_id}", dependencies=[Depends(get_current_user)])
def delete_weflow_session(session_id: str, db: DBSession = Depends(get_db)):
    session = db.query(Session).filter(Session.session_id == session_id).with_for_update().first()
    if session is None:
        raise HTTPException(404, "这段会话已不存在。")

    messages = db.query(RawChat).filter(RawChat.session_id == session_id)
    imported = messages.filter(RawChat.source_db.like("weflow%"))
    if imported.first() is None:
        raise HTTPException(409, "这里仅支持删除微信导入的会话。")
    if messages.filter(or_(RawChat.source_db.is_(None), ~RawChat.source_db.like("weflow%"))).first() is not None:
        raise HTTPException(409, "这段会话包含其他来源的消息，无法整段删除。")

    chunk_ids = db.query(KnowledgeChunk.id).filter(KnowledgeChunk.session_id == session_id)
    db.query(KnowledgeArticle).filter(or_(
        KnowledgeArticle.source_session_id == session_id,
        KnowledgeArticle.source_chunk_id.in_(chunk_ids),
    )).delete(synchronize_session=False)
    for model in (StagingConversation, LabeledConversation, KnowledgeChunk):
        db.query(model).filter(model.session_id == session_id).delete(synchronize_session=False)
    count = imported.delete(synchronize_session=False)
    db.delete(session)
    db.commit()
    return {"messages_deleted": count}


@router.get("/history/{session_id}", response_model=PaginatedResponse)
def get_chat_history(
    session_id: str,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    before_time: Optional[int] = None,
    after_time: Optional[int] = None,
    msg_type: Optional[int] = None,
    db: DBSession = Depends(get_db)
):
    """获取聊天历史记录"""
    if session_id.startswith(CUSTOM_SESSION_PREFIX):
        row = _custom_conversation(db, session_id)
        timestamp = _custom_session(row).last_time or 0
        turns = row.conversation_json or []
        if (
            (before_time is not None and timestamp >= before_time)
            or (after_time is not None and timestamp <= after_time)
            or (msg_type is not None and msg_type != 1)
        ):
            turns = []
        total = len(turns)
        end = max(0, total - (page - 1) * page_size)
        start = max(0, end - page_size)
        names = {"user": "客户", "assistant": "客服", "system": "系统"}
        items = [
            MessageResponse(
                id=index, local_id=index, session_id=session_id,
                sender_wxid=None, sender_name=names.get(turn["role"], turn["role"]),
                content=turn["content"], display_content=turn["content"],
                msg_type=1, is_sender=turn["role"] == "assistant", timestamp=timestamp,
            )
            for index, turn in enumerate(turns[start:end], start + 1)
        ]
        return PaginatedResponse(
            items=items, total=total, page=page, page_size=page_size, has_more=start > 0,
        )

    query = db.query(RawChat).filter(RawChat.session_id == session_id)
    
    # 时间筛选
    if before_time:
        query = query.filter(RawChat.timestamp < before_time)
    if after_time:
        query = query.filter(RawChat.timestamp > after_time)
    
    # 消息类型筛选
    if msg_type is not None:
        query = query.filter(RawChat.msg_type == msg_type)
    
    # 统计总数
    total = query.count()
    
    # 分页查询 (按时间倒序)
    messages = query.order_by(desc(RawChat.timestamp), desc(RawChat.id))\
        .offset((page - 1) * page_size)\
        .limit(page_size)\
        .all()
    
    # 反转顺序，使最新消息在最后
    messages.reverse()
    
    return PaginatedResponse(
        items=_message_responses(db, messages),
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total
    )


@router.get("/contacts", response_model=PaginatedResponse)
def get_contacts(
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
    search: Optional[str] = None,
    db: DBSession = Depends(get_db)
):
    """获取联系人列表"""
    query = db.query(Contact).filter(Contact.is_chatroom == False)
    
    if search:
        query = query.filter(
            (Contact.display_name.ilike(f"%{search}%")) |
            (Contact.nickname.ilike(f"%{search}%")) |
            (Contact.remark.ilike(f"%{search}%"))
        )
    
    total = query.count()
    
    contacts = query.order_by(Contact.display_name)\
        .offset((page - 1) * page_size)\
        .limit(page_size)\
        .all()
    
    return PaginatedResponse(
        items=[ContactResponse.model_validate(c) for c in contacts],
        total=total,
        page=page,
        page_size=page_size,
        has_more=(page * page_size) < total
    )


@router.get("/contacts/{wxid}", response_model=ContactResponse)
def get_contact(wxid: str, db: DBSession = Depends(get_db)):
    """获取单个联系人详情"""
    contact = db.query(Contact).filter(Contact.wxid == wxid).first()
    if not contact:
        raise HTTPException(status_code=404, detail="Contact not found")
    return ContactResponse.model_validate(contact)


@router.get("/voice/{filename}")
def get_voice_file(filename: str):
    """提供语音文件下载/播放"""
    # 安全校验：只允许 .mp3 文件，防止路径遍历
    if not filename.endswith('.mp3') or '/' in filename or '..' in filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    
    file_path = os.path.join(settings.voice_file_path, filename)
    
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="Voice file not found")
    
    return FileResponse(
        file_path, 
        media_type="audio/mpeg",
        headers={"Accept-Ranges": "bytes"}
    )


@router.get("/context/{message_id}")
def get_message_context(
    message_id: int,
    context_size: int = Query(25, ge=5, le=100, description="目标消息前后各取多少条"),
    db: DBSession = Depends(get_db)
):
    """
    获取消息上下文：返回目标消息前后各 context_size 条消息
    用于搜索结果跳转定位
    """
    # 1. 查找目标消息
    target = db.query(RawChat).filter(RawChat.id == message_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Message not found")
    
    # 2. 查询该消息之前的消息（含自身）
    before = db.query(RawChat).filter(
        RawChat.session_id == target.session_id,
        RawChat.timestamp <= target.timestamp,
        RawChat.id <= target.id
    ).order_by(desc(RawChat.timestamp), desc(RawChat.id)).limit(context_size + 1).all()
    
    # 3. 查询该消息之后的消息
    after = db.query(RawChat).filter(
        RawChat.session_id == target.session_id,
        (RawChat.timestamp > target.timestamp) | 
        ((RawChat.timestamp == target.timestamp) & (RawChat.id > target.id))
    ).order_by(RawChat.timestamp, RawChat.id).limit(context_size).all()
    
    # 4. 合并并按时间排序
    all_messages = list(reversed(before)) + after
    # 去重（target 可能在 before 和 after 中都出现）
    seen_ids = set()
    unique_messages = []
    for msg in all_messages:
        if msg.id not in seen_ids:
            seen_ids.add(msg.id)
            unique_messages.append(msg)
    
    unique_messages.sort(key=lambda m: (m.timestamp, m.id))
    
    return {
        "target_message_id": message_id,
        "session_id": target.session_id,
        "items": _message_responses(db, unique_messages),
        "total": len(unique_messages)
    }
