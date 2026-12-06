# -*- coding: utf-8 -*-
"""
后台管理服务
用于数据预处理、会话流构建、Q&A提取等
"""
from typing import List, Dict, Optional
from datetime import datetime
import json

from sqlalchemy import or_

from app.models.chat import RawChat, StagingConversation, LabelStatus
from app.services.ecom_clean import (
    assess_turns, extract_ordered_qa, has_business_intent, mask_chat_privacy, prepare_chat_message,
)
from app.services.filter import ContentCategory, get_data_filter
from app.services.quality_scorer import LLMQualityScorer
from app.services.staging_text import clean_staging_output, clean_staging_turns, normalize_conversation_json, rebuild_cleaned_text
from app.config import get_settings

settings = get_settings()

# 时间过滤：只处理 2025年10月 及以后的数据
# 2025-10-01 00:00:00 北京时间 的 Unix 时间戳（秒级）
MIN_TIMESTAMP = 1759248000  # 2025-10-01 00:00:00 CST


class AdminService:
    """后台管理服务"""
    
    def __init__(self):
        self.data_filter = get_data_filter()
        self.quality_scorer = LLMQualityScorer() if (settings.deepseek_api_key or settings.openai_api_key) else None
    
    def preprocess_session(self, db_session, session_id: str,
                          window_seconds: int = 300,
                           min_timestamp: Optional[int] = None,
                           refresh_message_ids: Optional[set[int]] = None) -> int:
        """
        预处理会话：将原始消息转换为暂存区对话块
        
        Args:
            db_session: 数据库会话
            session_id: 会话ID
            window_seconds: 对话窗口（秒），超过此时间间隔视为新对话
            min_timestamp: 可选时间下限；None 表示默认规则（2025-10-01 及以后，或 WeFlow 导入会话）；0 表示不限时间
        
        Returns:
            创建的暂存区对话块数量
        """
        # 过滤群聊：session_id 以 @chatroom 结尾的是群聊
        if session_id.endswith('@chatroom'):
            return 0
        
        # 获取该会话的所有消息（按时间排序），过滤时间
        msg_query = db_session.query(RawChat).filter(RawChat.session_id == session_id)
        if min_timestamp is None:
            msg_query = msg_query.filter(
                or_(RawChat.timestamp >= MIN_TIMESTAMP, RawChat.source_db.like('weflow%'))
            )
        elif min_timestamp > 0:
            msg_query = msg_query.filter(RawChat.timestamp >= min_timestamp)
        messages = msg_query.order_by(RawChat.timestamp, RawChat.id).all()
        
        if not messages:
            return 0
        
        conversation_blocks = self._build_conversation_blocks(messages, window_seconds)
        
        if not conversation_blocks:
            # All messages were filtered out — create a rejected marker
            # so this session won't be re-processed in future batches.
            marker = StagingConversation(
                original_text='',
                cleaned_text='',
                conversation_json=[],
                session_id=session_id,
                source_message_ids=[],
                start_time=messages[0].timestamp,
                end_time=messages[-1].timestamp,
                auto_category='junk',
                auto_quality_score=0,
                auto_flags={'empty_session': True, 'all_filtered': True},
                status=LabelStatus.REJECTED.value
            )
            db_session.add(marker)
            db_session.commit()
            return 0
        
        created_count = 0
        for block in conversation_blocks:
            related = db_session.query(StagingConversation).filter(StagingConversation.session_id == session_id)
            existing = related.filter(
                StagingConversation.start_time == block['start_time'],
                StagingConversation.end_time == block['end_time'],
            ).first()
            refreshing = bool(refresh_message_ids and refresh_message_ids.intersection(block['message_ids']))
            if refreshing:
                overlapping = related.filter(
                    StagingConversation.start_time <= block['end_time'],
                    StagingConversation.end_time >= block['start_time'],
                ).limit(2).all()
                if len(overlapping) > 1:
                    continue
                existing = overlapping[0] if overlapping else None
            if existing is not None and (
                not refreshing or existing.reviewed_at is not None or existing.reviewed_by
                or (existing.auto_flags or {}).get("human_edited")
                or existing.status not in (LabelStatus.PENDING.value, LabelStatus.REJECTED.value)
            ):
                continue
            
            verdict = assess_turns(block['conversation_json'])
            question, answer = extract_ordered_qa(block['conversation_json'])
            flags = {"reason": verdict.reason}
            if not verdict.useful:
                flags["filtered_before_review"] = True

            fields = dict(
                original_text=block['original_text'],
                cleaned_text=block['cleaned_text'],
                conversation_json=block['conversation_json'],
                session_id=session_id,
                source_message_ids=block['message_ids'],
                start_time=block['start_time'],
                end_time=block['end_time'],
                auto_question=question,
                auto_answer=answer,
                auto_category=verdict.category,
                auto_quality_score=verdict.score,
                auto_flags=flags,
                status=LabelStatus.PENDING.value if verdict.useful else LabelStatus.REJECTED.value,
            )
            
            if existing is None:
                db_session.add(StagingConversation(**fields))
                created_count += 1
            else:
                for key, value in fields.items():
                    setattr(existing, key, value)
        
        db_session.commit()
        return created_count
    
    def _build_conversation_blocks(self, messages: List[RawChat], 
                                   window_seconds: int) -> List[Dict]:
        """
        将消息列表构建为对话块
        
        规则：
        1. 按时间窗口切分（超过window_seconds视为新对话）
        2. 过滤掉垃圾、系统消息等
        3. 合并连续的消息（同一人连续发送）
        """
        blocks = []
        current: list[tuple[RawChat, str, ContentCategory]] = []

        def reject(msg: RawChat, category: str) -> None:
            if msg.status == 'pending':
                msg.status = 'rejected'
                msg.auto_category = category
                msg.auto_flags = {'reason': 'filtered_by_rule'}

        def finish() -> None:
            if any(has_business_intent(clean) for _, clean, _ in current):
                selected = current
            else:
                selected = []
                for row in current:
                    if row[2] == ContentCategory.CHITCHAT:
                        reject(row[0], row[2].value)
                    else:
                        selected.append(row)
            if selected:
                blocks.append(self._finalize_block({
                    'start_time': selected[0][0].timestamp,
                    'end_time': selected[-1][0].timestamp,
                    'original_text': ''.join(
                        f"{msg.sender_name or '未知'}: {original_message_text(msg)}\n" for msg, _, _ in selected
                    ),
                    'conversation_json': [self._make_turn(msg, clean) for msg, clean, _ in selected],
                    'message_ids': [msg.id for msg, _, _ in selected],
                }))

        def original_message_text(msg: RawChat) -> str:
            transcript = getattr(msg, "voice_transcript", None)
            return f"[语音转写] {transcript}" if transcript else msg.content

        for msg in messages:
            transcript = getattr(msg, "voice_transcript", None)
            clean, category = prepare_chat_message(transcript or msg.content or '', 1 if transcript else msg.msg_type or 1)
            if not clean:
                reject(msg, category.value)
                continue
            # 原始表的 Unix 时间戳和窗口都是秒。
            if current and msg.timestamp - current[-1][0].timestamp > window_seconds:
                finish()
                current.clear()
            current.append((msg, clean, category))
        finish()
        return blocks

    @staticmethod
    def _make_turn(msg: RawChat, content: str) -> Dict:
        return {
            'role': 'assistant' if msg.is_sender else 'user',
            'content': content,
            'sender_name': '客服' if msg.is_sender else '客户',
            'msg_id': msg.id,
            'timestamp': msg.timestamp,
        }
    
    def _finalize_block(self, block: Dict) -> Dict:
        """完成对话块的构建"""
        # 合并同一人连续的消息
        merged_json = []
        last_role = None
        
        for item in block['conversation_json']:
            if item['role'] == last_role:
                # 合并到上一条
                merged_json[-1]['content'] += '\n' + item['content']
            else:
                merged_json.append(item)
                last_role = item['role']
        
        block['conversation_json'] = normalize_conversation_json(merged_json)
        
        # 重新构建文本
        block['cleaned_text'] = rebuild_cleaned_text(block['conversation_json'])
        
        return block
    
    def _auto_classify_block(self, text: str) -> Tuple[str, Dict]:
        """自动分类对话块"""
        category = self.data_filter.classify_content(text, 1)
        
        flags = {}
        if category.value == 'sensitive':
            flags['has_sensitive'] = True
        if category.value == 'spam':
            flags['is_junk'] = True
        if len(text) < 50:
            flags['too_short'] = True
        
        return category.value, flags
    
    def _auto_quality_score(self, text: str) -> Optional[float]:
        """自动质量评分"""
        if not self.quality_scorer:
            # 简单规则评分
            score = 5.0
            if len(text) > 100:
                score += 1.0
            if '?' in text or '？' in text:
                score += 1.0
            return min(score, 10.0)
        
        try:
            result = self.quality_scorer.score_conversation(text[:2000])
            return result.get('score', 5.0)
        except:
            return 5.0
    
    def merge_messages(self, message_ids: List[int], 
                      db_session) -> Optional[StagingConversation]:
        """
        合并多条消息为一个对话块
        """
        messages = db_session.query(RawChat).filter(
            RawChat.id.in_(message_ids),
            RawChat.timestamp >= MIN_TIMESTAMP  # 只处理2025年10月以后的数据
        ).order_by(RawChat.timestamp, RawChat.id).all()
        
        if not messages:
            return None
        
        # 检查是否是群聊
        if messages[0].session_id.endswith('@chatroom'):
            return None
        
        # 构建对话块
        block = {
            'messages': messages,
            'start_time': messages[0].timestamp,
            'end_time': messages[-1].timestamp,
            'original_text': '',
            'cleaned_text': '',
            'conversation_json': [],
            'message_ids': [m.id for m in messages]
        }
        
        for msg in messages:
            block['original_text'] += f"{msg.sender_name or '未知'}: {msg.content}\n"
            block['conversation_json'].append(self._make_turn(msg, mask_chat_privacy(msg.content or '')))
        
        block = self._finalize_block(block)
        
        # 创建暂存区记录
        auto_category, auto_flags = self._auto_classify_block(block['cleaned_text'])
        auto_quality = self._auto_quality_score(block['cleaned_text'])
        question, answer = extract_ordered_qa(block['conversation_json'])
        
        session_id = messages[0].session_id
        staging = StagingConversation(
            original_text=block['original_text'],
            cleaned_text=block['cleaned_text'],
            conversation_json=block['conversation_json'],
            session_id=session_id,
            source_message_ids=block['message_ids'],
            start_time=block['start_time'],
            end_time=block['end_time'],
            auto_question=question,
            auto_answer=answer,
            auto_category=auto_category,
            auto_quality_score=auto_quality,
            auto_flags=auto_flags,
            status=LabelStatus.PENDING.value
        )
        
        db_session.add(staging)
        db_session.commit()
        
        return staging
    
    def publish_to_production(self, staging_id: int, db_session) -> bool:
        """
        发布暂存区对话到生产区（创建LabeledConversation）
        """
        staging = db_session.query(StagingConversation).filter(
            StagingConversation.id == staging_id
        ).first()
        
        if not staging or staging.status != LabelStatus.APPROVED.value:
            return False
        content = clean_staging_output(staging.cleaned_text, staging.conversation_json)
        if not content:
            return False
        turns = clean_staging_turns(staging.conversation_json)
        
        # 创建LabeledConversation（如果不存在）
        from app.models.chat import LabeledConversation
        
        existing = db_session.query(LabeledConversation).filter(
            LabeledConversation.session_id == staging.session_id,
            LabeledConversation.start_time == staging.start_time,
            LabeledConversation.end_time == staging.end_time
        ).first()
        
        if existing:
            # 更新现有记录
            existing.conversation_text = content
            existing.conversation_json = turns
            existing.human_category = staging.human_category or staging.auto_category
            existing.human_quality = 'high' if staging.auto_quality_score and staging.auto_quality_score >= 7 else 'medium'
            existing.status = LabelStatus.APPROVED.value
        else:
            # 创建新记录
            labeled = LabeledConversation(
                conversation_text=content,
                conversation_json=turns,
                session_id=staging.session_id,
                source_message_ids=staging.source_message_ids,
                start_time=staging.start_time,
                end_time=staging.end_time,
                auto_category=staging.auto_category,
                auto_quality_score=staging.auto_quality_score,
                auto_flags=staging.auto_flags,
                human_category=staging.human_category or staging.auto_category,
                human_quality='high' if staging.auto_quality_score and staging.auto_quality_score >= 7 else 'medium',
                status=LabelStatus.APPROVED.value,
                labeled_by=staging.reviewed_by,
                labeled_at=staging.reviewed_at or datetime.utcnow()
            )
            db_session.add(labeled)
        
        db_session.commit()
        return True
