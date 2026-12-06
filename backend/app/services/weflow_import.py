# -*- coding: utf-8 -*-
"""
WeFlow 微信数据导入服务
兼容：
1. WeFlow 文件导出：
   - ChatLab JSON / JSONL（含 meta / members / messages）
   - WeFlow 原生 JSON（单会话对象、消息数组、多会话数组、{data: [...]}）
   - WeFlow CSV 表格导出（自动识别 UTF-8 / UTF-8-BOM / GB18030 及中英文列名）
2. WeFlow 本地 HTTP API（默认 http://127.0.0.1:5031，Bearer Token 鉴权）：
   - WeFlow-Lite：GET /v1/capabilities，POST /v1/query
   - 旧版 WeFlow：GET /api/v1/sessions 和消息接口
   - 按 (session_id, msg_server_id) 去重
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import time
from dataclasses import dataclass
from datetime import datetime
from itertools import islice
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional, Sequence, Tuple
from urllib.parse import quote, urlparse

import requests
from sqlalchemy.orm import Session as DBSession

from app.models.chat import Contact, RawChat, Session
from app.services.admin import AdminService


DEFAULT_SELF_ALIASES = {"我", "本人", "自己", "客服", "销售", "店小二", "me", "self", "assistant"}


@dataclass
class NormalizedWeFlowMessage:
    session_id: str
    session_name: str
    is_chatroom: bool
    sender_wxid: str
    sender_name: str
    is_sender: bool
    content: str
    msg_type: int
    timestamp: int
    msg_server_id: int
    extra_data: Optional[Dict[str, Any]] = None


def parse_self_identifiers(raw: Optional[str]) -> set[str]:
    """解析用户输入的「我方微信名 / wxid」（逗号、顿号、分号或换行分隔）"""
    if not raw:
        return set()
    parts = re.split(r"[,，;；\n]+", raw)
    return {p.strip().lower() for p in parts if p and p.strip()}


def _stable_msg_id(
    session_id: str,
    timestamp: int,
    sender: str,
    content: str,
    raw_id: Any = None,
) -> int:
    """将 rawid / platformMessageId 规整为正整数；缺失或非数字时生成稳定 60 位哈希用于去重"""
    if raw_id is not None:
        raw_str = str(raw_id).strip()
        if raw_str:
            digits = re.sub(r"[^\d]", "", raw_str)
            if digits and len(digits) <= 18:
                val = int(digits)
                if val > 0:
                    return val
            digest = hashlib.sha256(f"{session_id}|id|{raw_str}".encode("utf-8")).digest()
            return int.from_bytes(digest[:8], "big") & ((1 << 60) - 1) or 1

    seed = f"{session_id}|{timestamp}|{sender}|{content}"
    digest = hashlib.sha256(seed.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") & ((1 << 60) - 1) or 1


def _parse_timestamp(value: Any, fallback: int) -> int:
    """将秒级/毫秒级时间戳或日期字符串统一转换为 10 位秒级 Unix 时间戳"""
    if value is None or value == "":
        return fallback
    if isinstance(value, (int, float)):
        num = int(value)
        if num <= 0:
            return fallback
        return num // 1000 if num > 10**11 else num

    text = str(value).strip()
    if not text:
        return fallback
    if re.fullmatch(r"\d+(\.\d+)?", text):
        num = int(float(text))
        if num <= 0:
            return fallback
        return num // 1000 if num > 10**11 else num

    normalized = text.replace("/", "-").replace("T", " ").rstrip("Z")
    if "." in normalized:
        normalized = normalized.split(".", 1)[0]
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
        "%Y年%m月%d日 %H:%M:%S",
        "%Y年%m月%d日 %H:%M",
    ):
        try:
            return int(datetime.strptime(normalized, fmt).timestamp())
        except ValueError:
            continue
    try:
        return int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp())
    except ValueError:
        return fallback


def _parse_bool_flag(value: Any) -> Optional[bool]:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(int(value))
    text = str(value).strip().lower()
    if text in ("1", "true", "yes", "y", "是", "发送", "发出", "我", "self", "me", "assistant", "out", "outgoing"):
        return True
    if text in ("0", "false", "no", "n", "否", "接收", "收到", "对方", "客户", "user", "in", "incoming"):
        return False
    return None


def _normalize_msg_type(raw_type: Any, is_chatlab: bool = False) -> int:
    """
    统一消息类型码（与 RawChat.msg_type 一致：1=文本, 3=图片, 34=语音, 43=视频, 47=表情, 49=链接/文件）
    ChatLab 格式中 0 代表文本消息，需要映射为 1。
    """
    if raw_type is None or raw_type == "":
        return 1
    if isinstance(raw_type, (int, float)):
        code = int(raw_type)
        if is_chatlab and code == 0:
            return 1
        if code == 0:
            return 1
        return code

    text = str(raw_type).strip().lower()
    if text in ("1", "0", "text", "txt", "文本", "文字", "消息", "plain"):
        return 1
    if text in ("system", "系统", "系统消息"):
        return 10000
    if text in ("3", "image", "img", "photo", "图片"):
        return 3
    if text in ("34", "voice", "audio", "语音"):
        return 34
    if text in ("43", "video", "视频"):
        return 43
    if text in ("47", "emoji", "sticker", "表情"):
        return 47
    if text in ("49", "file", "link", "app", "card", "文件", "链接", "卡片"):
        return 49
    if text.isdigit():
        val = int(text)
        return 1 if val == 0 else val
    return 1


def _slug_session_id(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\-@]", "", name or "")
    if cleaned and len(cleaned) >= 4:
        return f"weflow_{cleaned[:48]}"
    digest = hashlib.sha1((name or "weflow_session").encode("utf-8")).hexdigest()[:12]
    return f"weflow_{digest}"


def _extract_sender_parts(raw_sender: Any) -> Tuple[str, str]:
    """从 string 或 {id, name} 对象提取 (sender_wxid, sender_name)"""
    if isinstance(raw_sender, dict):
        sid = str(
            raw_sender.get("id")
            or raw_sender.get("platformId")
            or raw_sender.get("wxid")
            or raw_sender.get("username")
            or ""
        ).strip()
        sname = str(
            raw_sender.get("name")
            or raw_sender.get("accountName")
            or raw_sender.get("displayName")
            or raw_sender.get("nickname")
            or raw_sender.get("remark")
            or sid
        ).strip()
        return sid, sname
    s = str(raw_sender or "").strip()
    return s, s


def _determine_is_sender(
    msg: Dict[str, Any],
    sender_wxid: str,
    sender_name: str,
    session_id: str,
    is_chatroom: bool,
    self_identifiers: set[str],
) -> bool:
    # 1. 显式方向字段优先（WeFlow 原生 JSON / HTTP API / CSV）
    for key in ("isSend", "is_send", "is_sender", "isSender", "isSelf", "is_self", "direction", "role", "是否本人", "方向", "角色"):
        if key in msg and msg[key] is not None and msg[key] != "":
            parsed = _parse_bool_flag(msg[key])
            if parsed is not None:
                return parsed

    # 2. 匹配用户指定的「我方微信名 / wxid」
    cand_lower = {v.lower() for v in (sender_wxid, sender_name) if v}
    if self_identifiers and (cand_lower & self_identifiers):
        return True

    # 3. 常见本方称呼
    if cand_lower & DEFAULT_SELF_ALIASES:
        return True

    # 4. 单聊场景下：如果发送者 ID 明确存在且与会话对方 ID（talker/session_id）不同，通常为机主本人
    if (
        not is_chatroom
        and sender_wxid
        and session_id
        and not session_id.startswith("weflow_")
        and sender_wxid != session_id
        and sender_wxid.lower() != (msg.get("talker") or "").strip().lower()
    ):
        return True

    return False


def _normalize_message_dict(
    msg: Dict[str, Any],
    *,
    default_session_id: str,
    default_session_name: str,
    default_is_chatroom: bool,
    member_map: Dict[str, str],
    self_identifiers: set[str],
    is_chatlab: bool,
    fallback_ts: int,
) -> Optional[NormalizedWeFlowMessage]:
    transcript = msg.get("voiceTranscript") or msg.get("voice_transcript")
    transcript = transcript.strip() if isinstance(transcript, str) else ""
    content = (
        msg.get("content")
        if msg.get("content") is not None
        else msg.get("text")
        if msg.get("text") is not None
        else msg.get("StrContent")
        if msg.get("StrContent") is not None
        else msg.get("message")
        if msg.get("message") is not None
        else msg.get("内容")
        if msg.get("内容") is not None
        else msg.get("消息内容")
    )
    if content is None:
        content = ""
    if not isinstance(content, str):
        content = json.dumps(content, ensure_ascii=False)
    content = content.strip()

    session_id = str(
        msg.get("sessionId")
        or msg.get("session_id")
        or msg.get("talker")
        or msg.get("chat_id")
        or msg.get("StrTalker")
        or msg.get("会话ID")
        or msg.get("conversationId")
        or msg.get("conversation_id")
        or default_session_id
        or ""
    ).strip()

    session_type = str(msg.get("sessionType") or msg.get("session_type") or "").strip().lower()
    is_chatroom = (
        default_is_chatroom
        or session_id.endswith("@chatroom")
        or session_type in ("group", "chatroom", "群聊")
    )

    sender_wxid, sender_name_raw = _extract_sender_parts(
        msg.get("sender")
        or msg.get("sender_wxid")
        or msg.get("senderId")
        or msg.get("sender_id")
        or msg.get("from")
        or msg.get("发送者")
        or msg.get("发送人")
    )
    sender_name = str(
        msg.get("accountName")
        or msg.get("sourceName")
        or msg.get("senderName")
        or msg.get("sender_name")
        or msg.get("groupNickname")
        or msg.get("nickName")
        or msg.get("nickname")
        or msg.get("昵称")
        or member_map.get(sender_wxid, "")
        or sender_name_raw
        or ""
    ).strip()

    session_name = str(
        msg.get("displayName")
        or msg.get("sessionName")
        or msg.get("groupName")
        or msg.get("talkerName")
        or msg.get("会话名称")
        or default_session_name
        or ""
    ).strip()

    if not session_id:
        session_id = _slug_session_id(session_name or sender_name or "weflow")

    is_sender = _determine_is_sender(
        msg, sender_wxid, sender_name, session_id, is_chatroom, self_identifiers
    )

    if not session_name:
        if not is_sender and sender_name:
            session_name = sender_name
        else:
            session_name = member_map.get(session_id) or session_id

    if not sender_name:
        sender_name = "我" if is_sender else session_name
    if not sender_wxid:
        sender_wxid = "self" if is_sender else session_id

    ts = _parse_timestamp(
        msg.get("timestamp")
        if msg.get("timestamp") is not None
        else msg.get("createTime")
        if msg.get("createTime") is not None
        else msg.get("CreateTime")
        if msg.get("CreateTime") is not None
        else msg.get("time")
        if msg.get("time") is not None
        else msg.get("StrTime")
        if msg.get("StrTime") is not None
        else msg.get("时间")
        if msg.get("时间") is not None
        else msg.get("发送时间"),
        _parse_timestamp(msg.get("sentAtUnixMs") or msg.get("sent_at_unix_ms"), 0),
    )
    has_timestamp = ts > 0
    ts = ts or fallback_ts

    msg_type = _normalize_msg_type(
        msg.get("localType")
        if msg.get("localType") is not None
        else msg.get("type")
        if msg.get("type") is not None
        else msg.get("msg_type")
        if msg.get("msg_type") is not None
        else msg.get("Type")
        if msg.get("Type") is not None
        else msg.get("消息类型") or msg.get("kind") or msg.get("sourceType"),
        is_chatlab=is_chatlab,
    )
    if not content:
        if msg_type != 34:
            return None
        content = "[语音]"

    native_lite_export = "sent_at_unix_ms" in msg and "conversation_id" in msg
    raw_id = (
        (msg.get("id") if native_lite_export else None)
        or msg.get("rawid")
        or msg.get("rawId")
        or msg.get("platformMessageId")
        or msg.get("msgSvrId")
        or msg.get("MsgSvrID")
        or msg.get("msgId")
        or msg.get("localId")
        or msg.get("id")
        or msg.get("消息ID")
    )
    msg_server_id = _stable_msg_id(session_id, ts, sender_wxid or sender_name, content, raw_id)

    extra: Dict[str, Any] = {}
    if not has_timestamp:
        extra["weflow_timestamp_missing"] = True
    if msg.get("media"):
        extra["media"] = msg["media"]
    if msg_type == 34:
        for key in ("attachments", "attachment", "mediaPath", "voicePath", "audioPath", "filePath", "refs"):
            if msg.get(key):
                extra[key] = msg[key]
    if raw_id is not None:
        extra["weflow_raw_id"] = str(raw_id)
    if native_lite_export:
        extra["weflow_lite_export"] = True
    if msg_type == 34 and transcript:
        extra["voice_transcript"] = transcript

    return NormalizedWeFlowMessage(
        session_id=session_id,
        session_name=session_name,
        is_chatroom=is_chatroom,
        sender_wxid=sender_wxid,
        sender_name=sender_name,
        is_sender=is_sender,
        content=content,
        msg_type=msg_type,
        timestamp=ts,
        msg_server_id=msg_server_id,
        extra_data=extra or None,
    )


def _decode_bytes(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _extract_member_map(obj: Dict[str, Any]) -> Dict[str, str]:
    mapping: Dict[str, str] = {}
    members = obj.get("members") or obj.get("contacts") or []
    if isinstance(members, list):
        for m in members:
            if not isinstance(m, dict):
                continue
            pid = str(m.get("platformId") or m.get("wxid") or m.get("id") or m.get("username") or "").strip()
            name = str(
                m.get("accountName")
                or m.get("remark")
                or m.get("displayName")
                or m.get("groupNickname")
                or m.get("nickname")
                or pid
            ).strip()
            if pid and name:
                mapping[pid] = name
    return mapping


def _parse_json_object(
    data: Any,
    *,
    filename_stem: str,
    self_identifiers: set[str],
    default_session_id: str = "",
    default_session_name: str = "",
) -> List[NormalizedWeFlowMessage]:
    results: List[NormalizedWeFlowMessage] = []
    base_ts = int(time.time())

    if isinstance(data, dict):
        # 1) ChatLab / WeFlow 单会话结构：{chatlab, meta, members, messages} 或 {session, messages}
        if isinstance(data.get("messages"), list):
            is_chatlab = bool(data.get("chatlab"))
            meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
            session_info = data.get("session") if isinstance(data.get("session"), dict) else {}
            conversation = data.get("conversation") if isinstance(data.get("conversation"), dict) else {}
            member_map = _extract_member_map(data)

            sid = str(
                meta.get("groupId")
                or meta.get("sessionId")
                or meta.get("talker")
                or session_info.get("talker")
                or session_info.get("sessionId")
                or session_info.get("username")
                or conversation.get("id")
                or data.get("sessionId")
                or data.get("talker")
                or default_session_id
                or _slug_session_id(meta.get("name") or session_info.get("displayName") or filename_stem)
            ).strip()
            sname = str(
                meta.get("name")
                or session_info.get("displayName")
                or conversation.get("display_name")
                or data.get("displayName")
                or default_session_name
                or filename_stem
            ).strip()
            is_group = (
                sid.endswith("@chatroom")
                or str(meta.get("type") or session_info.get("sessionType") or "").lower() in ("group", "chatroom")
            )

            for idx, m in enumerate(data["messages"]):
                if not isinstance(m, dict):
                    continue
                norm = _normalize_message_dict(
                    m,
                    default_session_id=sid,
                    default_session_name=sname,
                    default_is_chatroom=is_group,
                    member_map=member_map,
                    self_identifiers=self_identifiers,
                    is_chatlab=is_chatlab,
                    fallback_ts=base_ts + idx,
                )
                if norm:
                    results.append(norm)
            return results

        # 2) 包裹结构：{data: [...]} / {items: [...]} / {sessions: [...]}
        for wrapper_key in ("data", "items", "sessions", "records", "list"):
            if isinstance(data.get(wrapper_key), (list, dict)):
                return _parse_json_object(
                    data[wrapper_key],
                    filename_stem=filename_stem,
                    self_identifiers=self_identifiers,
                    default_session_id=default_session_id,
                    default_session_name=default_session_name,
                )

        # 3) 单条消息对象
        norm = _normalize_message_dict(
            data,
            default_session_id=default_session_id or _slug_session_id(filename_stem),
            default_session_name=default_session_name or filename_stem,
            default_is_chatroom=False,
            member_map={},
            self_identifiers=self_identifiers,
            is_chatlab=False,
            fallback_ts=base_ts,
        )
        if norm:
            results.append(norm)
        return results

    if isinstance(data, list):
        # 可能是多会话数组（每项有 messages）或扁平消息数组
        for idx, item in enumerate(data):
            if not isinstance(item, dict):
                continue
            if isinstance(item.get("messages"), list):
                results.extend(
                    _parse_json_object(
                        item,
                        filename_stem=filename_stem,
                        self_identifiers=self_identifiers,
                    )
                )
            else:
                norm = _normalize_message_dict(
                    item,
                    default_session_id=default_session_id or _slug_session_id(filename_stem),
                    default_session_name=default_session_name or filename_stem,
                    default_is_chatroom=False,
                    member_map={},
                    self_identifiers=self_identifiers,
                    is_chatlab=False,
                    fallback_ts=base_ts + idx,
                )
                if norm:
                    results.append(norm)
        return results

    return results


def parse_weflow_upload(
    raw_bytes: bytes,
    filename: str,
    self_identifiers: Optional[set[str]] = None,
) -> List[NormalizedWeFlowMessage]:
    """解析上传的 WeFlow JSON / JSONL / CSV 文件"""
    self_ids = self_identifiers or set()
    stem = Path(filename or "weflow_import").stem
    ext = Path(filename or "").suffix.lower()
    text = _decode_bytes(raw_bytes).strip()
    if not text:
        return []

    if ext == ".csv":
        reader = csv.DictReader(io.StringIO(text))
        rows = [row for row in reader if isinstance(row, dict)]
        return _parse_json_object(
            rows,
            filename_stem=stem,
            self_identifiers=self_ids,
        )

    # 先尝试完整 JSON 解析（支持 .json）
    try:
        parsed = json.loads(text)
        return _parse_json_object(
            parsed,
            filename_stem=stem,
            self_identifiers=self_ids,
        )
    except json.JSONDecodeError:
        pass

    # 回退为 JSONL / NDJSON（每行一条 JSON，适配 ChatLab JSONL 导出）
    messages: List[NormalizedWeFlowMessage] = []
    meta_sid = _slug_session_id(stem)
    meta_sname = stem
    meta_is_group = False
    member_map: Dict[str, str] = {}
    is_chatlab = False
    base_ts = int(time.time())

    for idx, line in enumerate(text.splitlines()):
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue

        # ChatLab JSONL 首行可能是 meta / header
        if obj.get("chatlab") or (obj.get("meta") and not obj.get("content") and not obj.get("messages")):
            is_chatlab = True
            meta = obj.get("meta") if isinstance(obj.get("meta"), dict) else {}
            meta_sid = str(meta.get("groupId") or meta.get("sessionId") or meta_sid)
            meta_sname = str(meta.get("name") or meta_sname)
            meta_is_group = meta_sid.endswith("@chatroom") or str(meta.get("type") or "").lower() == "group"
            member_map.update(_extract_member_map(obj))
            continue

        if isinstance(obj.get("messages"), list):
            messages.extend(
                _parse_json_object(
                    obj,
                    filename_stem=stem,
                    self_identifiers=self_ids,
                    default_session_id=meta_sid,
                    default_session_name=meta_sname,
                )
            )
            continue

        norm = _normalize_message_dict(
            obj,
            default_session_id=meta_sid,
            default_session_name=meta_sname,
            default_is_chatroom=meta_is_group,
            member_map=member_map,
            self_identifiers=self_ids,
            is_chatlab=is_chatlab,
            fallback_ts=base_ts + idx,
        )
        if norm:
            messages.append(norm)

    return messages


def ingest_weflow_messages(
    db: DBSession,
    messages: Sequence[NormalizedWeFlowMessage],
    *,
    source_db: str = "weflow_file",
    skip_groups: bool = True,
    auto_preprocess: bool = True,
) -> Dict[str, Any]:
    """将归一化后的 WeFlow 消息去重写入 contacts / sessions / raw_chats，并可选自动清洗进暂存区"""
    if not messages:
        return {
            "sessions_imported": 0,
            "messages_inserted": 0,
            "voice_transcripts_imported": 0,
            "messages_skipped_duplicate": 0,
            "messages_skipped_group": 0,
            "staging_created": 0,
            "session_ids": [],
        }

    grouped: Dict[str, List[NormalizedWeFlowMessage]] = {}
    skipped_group = 0
    for msg in messages:
        if skip_groups and (msg.is_chatroom or msg.session_id.endswith("@chatroom")):
            skipped_group += 1
            continue
        grouped.setdefault(msg.session_id, []).append(msg)

    if not grouped:
        return {
            "sessions_imported": 0,
            "messages_inserted": 0,
            "voice_transcripts_imported": 0,
            "messages_skipped_duplicate": 0,
            "messages_skipped_group": skipped_group,
            "staging_created": 0,
            "session_ids": [],
        }

    inserted_total = 0
    dup_total = 0
    transcript_total = 0
    touched_sessions: Dict[str, List[RawChat]] = {}

    for session_id, session_msgs in grouped.items():
        sess = db.query(Session).filter(Session.session_id == session_id).with_for_update().first()
        session_msgs.sort(key=lambda m: (m.timestamp, m.msg_server_id))
        display_name = next(
            (m.session_name for m in session_msgs if m.session_name and m.session_name != session_id),
            session_msgs[0].session_name or session_id,
        )
        is_chatroom = any(m.is_chatroom for m in session_msgs) or session_id.endswith("@chatroom")

        # 1. Upsert Contact
        contact = db.query(Contact).filter(Contact.wxid == session_id).first()
        if not contact:
            contact = Contact(
                wxid=session_id,
                nickname=display_name,
                display_name=display_name,
                is_chatroom=is_chatroom,
            )
            db.add(contact)
        elif not contact.display_name or contact.display_name == session_id:
            contact.display_name = display_name

        # 2. 查询已有 msg_server_id 实现幂等去重
        existing_ids = {
            row[0]
            for row in db.query(RawChat.msg_server_id)
            .filter(
                RawChat.session_id == session_id,
                RawChat.msg_server_id.isnot(None),
            )
            .all()
        }

        transcript_ids = {
            m.msg_server_id for m in session_msgs if (m.extra_data or {}).get("voice_transcript")
        }
        existing_voices = {}
        if transcript_ids & existing_ids:
            existing_voices = {
                row.msg_server_id: row
                for row in db.query(RawChat).filter(
                    RawChat.session_id == session_id, RawChat.msg_type == 34,
                    RawChat.source_db.like("weflow%"),
                )
                if row.msg_server_id in transcript_ids
            }
        named_senders = {
            m.sender_wxid: m.sender_name for m in session_msgs
            if m.sender_name and m.sender_name not in {m.sender_wxid, "我", "客服"}
        }
        if named_senders:
            for raw in db.query(RawChat).filter(
                RawChat.session_id == session_id,
                RawChat.source_db.like("weflow%"),
                RawChat.sender_wxid.in_(named_senders),
            ):
                if raw.sender_name in {None, "", "客服", "我", raw.sender_wxid}:
                    raw.sender_name = named_senders[raw.sender_wxid]
        refreshed_voices: List[RawChat] = []
        inserted_in_session = 0
        for idx, m in enumerate(session_msgs, 1):
            transcript = (m.extra_data or {}).get("voice_transcript")
            if m.msg_server_id in existing_ids:
                existing = existing_voices.get(m.msg_server_id)
                if transcript and existing is not None and not existing.voice_transcript and existing.timestamp == m.timestamp:
                    existing.extra_data = {**(existing.extra_data or {}), "voice_transcript": transcript}
                    refreshed_voices.append(existing)
                    transcript_total += 1
                else:
                    dup_total += 1
                continue
            existing_ids.add(m.msg_server_id)

            raw_chat = RawChat(
                local_id=idx,
                session_id=session_id,
                sender_wxid=m.sender_wxid,
                sender_name=m.sender_name,
                content=m.content,
                msg_type=m.msg_type,
                is_sender=m.is_sender,
                timestamp=m.timestamp,
                extra_data=m.extra_data,
                source_db=source_db,
                msg_server_id=m.msg_server_id,
                status="pending",
            )
            db.add(raw_chat)
            if m.msg_type == 34:
                existing_voices[m.msg_server_id] = raw_chat
            if transcript:
                transcript_total += 1
            inserted_in_session += 1
            inserted_total += 1

        # 3. Upsert Session 汇总信息
        db.flush()
        total_msg_count = db.query(RawChat).filter(RawChat.session_id == session_id).count()
        latest_msg = (
            db.query(RawChat)
            .filter(RawChat.session_id == session_id)
            .order_by(RawChat.timestamp.desc(), RawChat.id.desc())
            .first()
        )
        if not sess:
            sess = Session(
                session_id=session_id,
                display_name=display_name,
                is_chatroom=is_chatroom,
                last_message=(latest_msg.content[:200] if latest_msg and latest_msg.content else ""),
                last_time=(latest_msg.timestamp if latest_msg else session_msgs[-1].timestamp),
                message_count=total_msg_count,
            )
            db.add(sess)
        else:
            if not sess.display_name or sess.display_name == session_id:
                sess.display_name = display_name
            sess.message_count = total_msg_count
            if latest_msg:
                sess.last_message = (latest_msg.content or "")[:200]
                sess.last_time = latest_msg.timestamp

        if inserted_in_session > 0 or refreshed_voices:
            touched_sessions[session_id] = refreshed_voices

    db.commit()

    # 4. 可选：导入后自动清洗进入暂存审核队列（不受历史 2025-10-01 门槛限制）
    staging_created = 0
    if auto_preprocess and touched_sessions:
        admin_service = AdminService()
        for sid, refreshed_voices in touched_sessions.items():
            if sid.endswith("@chatroom"):
                continue
            try:
                session = db.query(Session).filter(Session.session_id == sid).with_for_update().first()
                if session is None:
                    db.rollback()
                    continue
                staging_created += admin_service.preprocess_session(
                    db, sid, min_timestamp=0, refresh_message_ids={row.id for row in refreshed_voices},
                )
            except Exception as exc:
                db.rollback()
                print(f"[WeFlowImport] Auto preprocess failed for {sid}: {exc}")

    return {
        "sessions_imported": len(grouped),
        "messages_inserted": inserted_total,
        "voice_transcripts_imported": transcript_total,
        "messages_skipped_duplicate": dup_total,
        "messages_skipped_group": skipped_group,
        "staging_created": staging_created,
        "session_ids": list(grouped.keys()),
    }


# ==================== WeFlow 本地 HTTP API (5031) 对接 ====================

def _normalize_weflow_base_url(base_url: str) -> str:
    url = (base_url or "").strip().rstrip("/")
    if not url:
        url = "http://127.0.0.1:5031"
    parsed = urlparse(url)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("WeFlow 服务地址格式不正确，应为 http://127.0.0.1:5031")
    return url.removesuffix("/api/v1").removesuffix("/v1")


def _build_weflow_headers(token: Optional[str]) -> Dict[str, str]:
    headers = {"Accept": "application/json"}
    if token and token.strip():
        headers["Authorization"] = f"Bearer {token.strip()}"
    return headers


class _WeFlowAPIError(RuntimeError):
    def __init__(self, response: requests.Response):
        self.status = response.status_code
        try:
            payload = response.json()
            code = payload["error"]["code"]
        except (ValueError, KeyError, TypeError):
            code = None
        self.code = code if isinstance(code, str) and re.fullmatch(r"[A-Z_]{1,64}", code) else None
        messages = {
            "UNAUTHORIZED": "WeFlow API Token 鉴权失败，请检查是否粘贴了完整的 Token",
            "AUTHORIZATION_REVOKED": "WeFlow API Token 已过期或撤销，请在 WeFlow 应用授权中重新生成",
            "SCOPE_DENIED": "WeFlow Token 缺少权限，请在应用授权中允许「会话列表」和「消息分页」",
            "CONVERSATION_DENIED": "当前 WeFlow Token 未授权读取该会话",
            "TIME_RANGE_DENIED": "所选日期超出了 WeFlow 应用的授权范围，请缩小日期范围",
            "LOCAL_CLIENT_REQUIRED": "WeFlow-Lite 仅允许本机直连，请使用 http://127.0.0.1:5031",
            "RATE_LIMITED": "WeFlow 请求过于频繁，请稍后重试或减少一次同步的会话",
            "CAPABILITY_UNAVAILABLE": "WeFlow 当前无法提供此功能，请检查微信账号和应用授权",
            "RESULT_TOO_LARGE": "WeFlow 返回的数据过大，请降低单会话上限条数后重试",
        }
        message = messages.get(self.code)
        if not message and self.status in (401, 403):
            message = "WeFlow API 拒绝访问，请检查 Token 和应用授权"
        super().__init__(message or f"WeFlow 返回 HTTP {self.status}" + (f"（{self.code}）" if self.code else ""))


class _WeFlowTransportError(RuntimeError):
    pass


class _WeFlowAPI:
    def __init__(self, http: requests.Session, base_url: str, token: Optional[str]):
        self.http = http
        self.http.trust_env = False
        self.base_url = _normalize_weflow_base_url(base_url)
        self.headers = _build_weflow_headers(token)
        try:
            catalog = self.request("GET", "/v1/capabilities")
        except _WeFlowAPIError as exc:
            if exc.status not in (404, 405) or exc.code not in (None, "NOT_FOUND", "METHOD_NOT_ALLOWED"):
                raise
            self.is_lite = False
            self.capabilities = set()
        else:
            if not isinstance(catalog, dict) or not isinstance(catalog.get("capabilities"), list):
                raise RuntimeError("WeFlow 返回了无法识别的能力列表，请检查服务地址")
            self.is_lite = True
            self.capabilities = {
                item.get("operation") for item in catalog["capabilities"]
                if isinstance(item, dict) and isinstance(item.get("operation"), str)
                and item.get("available", True)
            }

    def account_display_name(self) -> str:
        if "accounts.list" not in self.capabilities:
            return ""
        try:
            response = self.request("POST", "/v1/query", json={"operation": "accounts.list", "input": {}})
        except RuntimeError:
            return ""  # Nickname lookup is optional for existing grants.
        data = response.get("data") if isinstance(response, dict) else None
        accounts = data.get("items") if isinstance(data, dict) else None
        if not isinstance(accounts, list) or len(accounts) != 1 or not isinstance(accounts[0], dict):
            return ""
        name = accounts[0].get("displayName")
        return name.strip()[:200] if isinstance(name, str) else ""

    def request(self, method: str, path: str, *, expected_status: int = 200, **kwargs: Any) -> Any:
        try:
            resp = self.http.request(
                method, f"{self.base_url}{path}", headers=self.headers,
                timeout=20, allow_redirects=False, **kwargs,
            )
        except requests.Timeout as exc:
            raise _WeFlowTransportError("连接 WeFlow 超时，请检查 WeFlow-Lite 的本地服务，再重试。") from exc
        except requests.RequestException as exc:
            raise _WeFlowTransportError("无法连接到 WeFlow，请检查地址并确认已启用本地 HTTP API") from exc
        if resp.status_code != expected_status:
            raise _WeFlowAPIError(resp)
        try:
            return resp.json()
        except ValueError as exc:
            raise RuntimeError("WeFlow 返回的内容不是 JSON，请检查服务地址") from exc

    def read(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            return self.request(method, path, **kwargs)
        except _WeFlowTransportError:
            time.sleep(0.75)
            return self.request(method, path, **kwargs)

    def lite_pages(
        self, operation: str, limit: int, *, cursor: Optional[str] = None, **filters: Any,
    ) -> Iterator[Tuple[List[Dict[str, Any]], Optional[str]]]:
        query = {"limit": min(limit, 200), **filters}
        seen_cursors = {cursor} if cursor else set()
        while True:
            page_input = {**query, "cursor": cursor} if cursor else query
            request = self.read if operation == "conversations.list" else self.request
            result = request("POST", "/v1/query", json={"operation": operation, "input": page_input})
            data = result.get("data") if isinstance(result, dict) else None
            items = data.get("items") if isinstance(data, dict) else None
            if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
                raise RuntimeError("WeFlow-Lite 返回了无法识别的查询结果")
            cursor = data.get("nextCursor") or None
            if cursor is not None and (not isinstance(cursor, str) or cursor in seen_cursors):
                raise RuntimeError("WeFlow-Lite 返回了无效的分页游标")
            yield items, cursor
            if cursor is None:
                return
            seen_cursors.add(cursor)

    def lite_items(self, operation: str, limit: int, **filters: Any) -> Iterator[Dict[str, Any]]:
        for items, _ in self.lite_pages(operation, limit, **filters):
            yield from items


def fetch_weflow_api_sessions(
    base_url: str,
    token: Optional[str] = None,
    limit: int = 200,
) -> List[Dict[str, Any]]:
    """连接 WeFlow 本地 HTTP API (默认 5031) 拉取可选会话列表"""
    with requests.Session() as http:
        api = _WeFlowAPI(http, base_url, token)
        if api.is_lite:
            return _parse_weflow_api_sessions(list(islice(api.lite_items("conversations.list", limit), limit)))
        payload = api.request("GET", "/api/v1/sessions", params={"limit": limit})
    return _parse_weflow_api_sessions(payload)


def fetch_weflow_api_session_page(
    base_url: str, token: Optional[str], limit: int, cursor: Optional[str],
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    with requests.Session() as http:
        api = _WeFlowAPI(http, base_url, token)
        if not api.is_lite:
            return _parse_weflow_api_sessions(
                api.request("GET", "/api/v1/sessions", params={"limit": limit}),
            ), None
        for items, next_cursor in islice(api.lite_pages("conversations.list", limit, cursor=cursor), 5):
            if items or not next_cursor:
                break
        return _parse_weflow_api_sessions(items), next_cursor


def _parse_weflow_api_sessions(payload: Any) -> List[Dict[str, Any]]:
    raw_list: List[Any] = []
    if isinstance(payload, list):
        raw_list = payload
    elif isinstance(payload, dict):
        for key in ("sessions", "data", "items", "list", "results"):
            val = payload.get(key)
            if isinstance(val, list):
                raw_list = val
                break

    sessions: List[Dict[str, Any]] = []
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        sid = str(
            item.get("talker")
            or item.get("sessionId")
            or item.get("username")
            or item.get("id")
            or ""
        ).strip()
        if not sid:
            continue
        display_name = str(
            item.get("displayName")
            or item.get("remark")
            or item.get("nickName")
            or item.get("nickname")
            or item.get("name")
            or sid
        ).strip()
        stype = str(item.get("sessionType") or item.get("type") or "").lower()
        is_chatroom = sid.endswith("@chatroom") or stype in ("group", "chatroom") or item.get("kind") == 2

        last_msg_raw = item.get("lastMessage") or item.get("last_message") or item.get("summary") or ""
        if isinstance(last_msg_raw, dict):
            last_msg = str(last_msg_raw.get("content") or last_msg_raw.get("text") or "")
            last_ts = _parse_timestamp(last_msg_raw.get("timestamp") or item.get("lastTime"), 0)
        else:
            last_msg = str(last_msg_raw or "")
            last_ts = _parse_timestamp(
                item.get("lastTime") or item.get("lastTimestamp") or item.get("updatedAt"), 0
            )

        sessions.append(
            {
                "session_id": sid,
                "display_name": display_name,
                "is_chatroom": is_chatroom,
                "last_message": last_msg[:120],
                "last_time": last_ts,
                "message_count": int(item.get("messageCount") or item.get("count") or 0),
            }
        )

    sessions.sort(key=lambda s: s["last_time"], reverse=True)
    return sessions


_LITE_SOURCE = "weflow_lite"


def filter_weflow_messages(
    messages: Iterable[NormalizedWeFlowMessage],
    start_time: Optional[int],
    end_time: Optional[int],
    session_ids: Optional[set[str]] = None,
) -> List[NormalizedWeFlowMessage]:
    """时间按 [起始, 截止) 过滤，范围导入不猜测缺失的消息日期。"""
    return [
        m for m in messages
        if (session_ids is None or m.session_id in session_ids)
        and (not (start_time or end_time) or not (m.extra_data or {}).get("weflow_timestamp_missing"))
        and (start_time is None or m.timestamp >= start_time)
        and (end_time is None or m.timestamp < end_time)
    ]


def summarize_weflow_upload(messages: Iterable[NormalizedWeFlowMessage]) -> List[Dict[str, Any]]:
    rows: Dict[str, Dict[str, Any]] = {}
    for message in messages:
        row = rows.setdefault(message.session_id, {
            "session_id": message.session_id, "display_name": message.session_name,
            "is_chatroom": message.is_chatroom, "last_message": "", "last_time": 0, "message_count": 0,
        })
        row["message_count"] += 1
        row["is_chatroom"] |= message.is_chatroom
        if not (message.extra_data or {}).get("weflow_timestamp_missing"):
            row["last_time"] = max(row["last_time"], message.timestamp)
    return sorted(rows.values(), key=lambda row: row["last_time"], reverse=True)


def _lite_session_messages(
    api: _WeFlowAPI, db: DBSession, sid: str, sname: str, limit: int,
    self_ids: set[str], start_time: Optional[int], end_time: Optional[int], is_chatroom: bool,
    account_name: str,
) -> List[NormalizedWeFlowMessage]:
    # Lite 返回最早的消息在前；从上次已导入的边界继续，并重读边界时刻，
    # 这样同一毫秒的多条消息也可以按 ID 去重，不会被时间过滤漏掉。
    history = db.query(RawChat).filter(RawChat.session_id == sid)
    filters: Dict[str, Any] = {"conversationId": sid}
    seen: set[int] = set()
    if start_time is not None or end_time is not None:
        if start_time is not None:
            filters["startTimeUnixMs"] = start_time * 1000
            history = history.filter(RawChat.timestamp >= start_time)
        if end_time is not None:
            filters["endTimeUnixMs"] = end_time * 1000 - 1
            history = history.filter(RawChat.timestamp < end_time)
        seen.update(row[0] for row in history.with_entities(RawChat.msg_server_id))
    else:
        lite_history = history.filter(RawChat.source_db == _LITE_SOURCE)
        latest = lite_history.order_by(RawChat.timestamp.desc()).first()
        if latest is not None:
            boundary = lite_history.filter(RawChat.timestamp == latest.timestamp).all()
            filters["startTimeUnixMs"] = max(row.extra_data["weflow_sent_at_ms"] for row in boundary)
            seen.update(row.msg_server_id for row in boundary)

    messages: List[NormalizedWeFlowMessage] = []
    new_count = 0
    for item in api.lite_items("messages.list", limit, **filters):
        if item.get("conversationId") != sid:
            raise RuntimeError("WeFlow-Lite 返回了不属于所选会话的消息")
        text = item.get("text")
        transcript = item.get("voiceTranscript")
        if (
            not (isinstance(text, str) and text.strip())
            and not (isinstance(transcript, str) and transcript.strip())
            and _normalize_msg_type(item.get("kind")) != 34
        ):
            continue
        try:
            sent_at_ms = int(item.get("sentAtUnixMs") or 0)
        except (TypeError, ValueError) as exc:
            raise RuntimeError("WeFlow-Lite 返回的消息时间格式不正确") from exc
        raw_id = item.get("id")
        if sent_at_ms < 1000 or not isinstance(raw_id, str) or not raw_id:
            raise RuntimeError("WeFlow-Lite 返回的消息缺少有效 ID 或时间")
        if (start_time and sent_at_ms < start_time * 1000) or (end_time and sent_at_ms >= end_time * 1000):
            continue

        direction = item.get("direction")
        sender_name = item.get("senderName")
        if not sender_name and direction == 2:
            sender_name = account_name
        if not sender_name and not is_chatroom and direction == 1 and item.get("senderId") == sid:
            sender_name = sname
        message = _normalize_message_dict(
            {
                "text": text,
                "voiceTranscript": transcript,
                "timestamp": sent_at_ms // 1000,
                "senderId": item.get("senderId"),
                "senderName": sender_name,
                "type": "system" if direction == 3 else item.get("kind"),
                "id": raw_id,
                "isSend": direction == 2 if direction in (1, 2, 3) else None,
            },
            default_session_id=sid,
            default_session_name=sname,
            default_is_chatroom=is_chatroom,
            member_map={},
            self_identifiers=self_ids,
            is_chatlab=False,
            fallback_ts=0,
        )
        if message is None:
            continue
        if not re.fullmatch(r"[0-9]{1,18}", raw_id):
            # Lite 的 ID 可以是复合字符串；必须保留完整身份，不能只取数字。
            digest = hashlib.sha256(f"{sid}|id|{raw_id}".encode("utf-8")).digest()
            message.msg_server_id = int.from_bytes(digest[:8], "big") & ((1 << 60) - 1) or 1
        message.extra_data = {**(message.extra_data or {}), "weflow_sent_at_ms": sent_at_ms}
        messages.append(message)
        if message.msg_server_id not in seen:
            seen.add(message.msg_server_id)
            new_count += 1
            if new_count >= limit:
                break
    return messages


def _legacy_session_payload(api: _WeFlowAPI, sid: str, limit: int) -> Any:
    try:
        return api.request("GET", f"/api/v1/sessions/{quote(sid, safe='')}/messages", params={"limit": limit})
    except _WeFlowAPIError as exc:
        if exc.status in (401, 403, 429):
            raise
    return api.request("GET", "/api/v1/messages", params={"talker": sid, "limit": limit})


def sync_weflow_api_sessions(
    db: DBSession,
    *,
    base_url: str,
    token: Optional[str],
    sessions: Sequence[Dict[str, Any]],
    self_identifiers: Optional[set[str]] = None,
    limit_per_session: int = 500,
    skip_groups: bool = False,
    auto_preprocess: bool = True,
    start_time: Optional[int] = None,
    end_time: Optional[int] = None,
) -> Dict[str, Any]:
    """从 WeFlow 本地 HTTP API 拉取指定会话的消息并增量写入数据库"""
    self_ids = self_identifiers or set()

    all_messages: List[NormalizedWeFlowMessage] = []
    session_errors: List[str] = []
    successful_sessions = 0

    with requests.Session() as http:
        api = _WeFlowAPI(http, base_url, token)
        account_name = api.account_display_name()
        for sess_item in sessions:
            sid = (sess_item.get("session_id") or "").strip()
            sname = (sess_item.get("display_name") or sid).strip()
            if not sid:
                continue
            try:
                if api.is_lite:
                    parsed_msgs = _lite_session_messages(
                        api, db, sid, sname, limit_per_session, self_ids,
                        start_time, end_time, bool(sess_item.get("is_chatroom")) or sid.endswith("@chatroom"),
                        account_name,
                    )
                else:
                    parsed_msgs = _parse_json_object(
                        _legacy_session_payload(api, sid, limit_per_session),
                        filename_stem=sname,
                        self_identifiers=self_ids,
                        default_session_id=sid,
                        default_session_name=sname,
                    )
                    parsed_msgs = filter_weflow_messages(parsed_msgs, start_time, end_time)
            except _WeFlowAPIError as exc:
                if exc.status == 401 or exc.code in ("SCOPE_DENIED", "LOCAL_CLIENT_REQUIRED", "AUTHORIZATION_REVOKED"):
                    raise
                session_errors.append(f"{sname}: {exc}")
                if exc.status == 429:
                    break
                continue
            except (RuntimeError, ValueError) as exc:
                session_errors.append(f"{sname}: {exc}")
                continue
            all_messages.extend(parsed_msgs)
            successful_sessions += 1

    if not successful_sessions and session_errors:
        raise RuntimeError(session_errors[0])

    stats = ingest_weflow_messages(
        db,
        all_messages,
        source_db=_LITE_SOURCE if api.is_lite else "weflow_api",
        skip_groups=skip_groups,
        auto_preprocess=auto_preprocess,
    )
    stats["errors"] = session_errors
    return stats
