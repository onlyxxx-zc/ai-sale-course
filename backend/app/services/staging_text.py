# -*- coding: utf-8 -*-
"""
暂存区文本规范化
"""
import json
import re
from typing import Any, Dict, List

from app.services.ecom_clean import mask_chat_privacy


def _role_name(role: str) -> str:
    if role in ("assistant", "gpt", "model"):
        return "客服"
    return "系统" if role == "system" else "客户"


def _read_turns(value: Any) -> List[Dict[str, Any]]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return []
    return [turn for turn in value if isinstance(turn, dict)] if isinstance(value, list) else []


def clean_staging_turns(value: Any) -> List[Dict[str, Any]]:
    return normalize_conversation_json([
        {"role": turn.get("role", "user"), "sender_name": _role_name(turn.get("role", "user")),
         "content": clean_staging_output(turn.get("content"), [turn]),
         **{key: turn[key] for key in ("msg_id", "timestamp") if key in turn}}
        for turn in _read_turns(value)
    ])


def clean_staging_output(text: str | None, turns: Any = None) -> str:
    """供发布使用：遮盖隐私，并替换历史清洗文本里已知的昵称前缀。"""
    text = str(text or "").strip()
    labels = {"user": "客户", "assistant": "客服", "system": "系统"}
    for turn in _read_turns(turns):
        if turn.get("sender_name"):
            labels[str(turn["sender_name"])] = _role_name(turn.get("role", "user"))
    if text:
        names = "|".join(map(re.escape, labels))
        text = re.sub(rf"(?m)^\s*({names})[：:]\s*", lambda m: f"{labels[m[1]]}: ", text)
    return mask_chat_privacy(text)


def dedupe_consecutive_lines(text: str) -> str:
    """去掉同一段内容里连续重复的文本行。"""
    if not text:
        return text

    result: List[str] = []
    previous_normalized: str | None = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        normalized = line
        if normalized == previous_normalized:
            continue

        result.append(line)
        previous_normalized = normalized

    return "\n".join(result)


def normalize_conversation_json(conversation_json: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """规范化对话 turns，去掉每个 turn 内部的连续重复行。"""
    normalized_turns: List[Dict[str, Any]] = []

    for item in conversation_json:
        normalized_item = dict(item)
        normalized_item["content"] = dedupe_consecutive_lines(str(item.get("content") or ""))
        normalized_turns.append(normalized_item)

    return normalized_turns


def rebuild_cleaned_text(conversation_json: List[Dict[str, Any]]) -> str:
    """根据 conversation_json 重新构建 cleaned_text。"""
    lines: List[str] = []
    for item in conversation_json:
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        speaker = item.get("sender_name") or item.get("role") or "unknown"
        lines.append(f"{speaker}: {content}")
    return "\n".join(lines)
