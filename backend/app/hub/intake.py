"""Bounded, local parsing. No model receives a raw intake record."""

import csv
import io
import json
from dataclasses import dataclass

from app.services.curation import (
    MAX_BYTES,
    MAX_CHARS,
    MAX_RECORDS,
    InvalidMaterial,
    _json_fields,
    _unique_keys,
    clean_material,
    content_digest,
)


@dataclass
class Record:
    line: int
    raw: str
    text: str = ""
    error: str | None = None


def formatted(obj):
    if isinstance(obj, str):
        return obj
    if not isinstance(obj, dict):
        raise ValueError()
    turns = obj.get("messages")
    if isinstance(turns, list):
        tags = {"user": "客户", "assistant": "店铺", "system": "系统"}
        lines = []
        for turn in turns:
            if not isinstance(turn, dict) or not isinstance(turn.get("content"), str):
                raise ValueError()
            role = tags.get(turn.get("role"), "角色待确认")
            lines.append(role + ": " + turn["content"])
        return "\n".join(lines)
    return "\n".join(_json_fields(obj))


def parse(raw: bytes, fmt: str, mapping: dict[str, str]):
    if not 0 < len(raw) <= MAX_BYTES:
        raise InvalidMaterial("文件为空或大于 1 MiB")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise InvalidMaterial("仅接受 UTF-8 文本") from None
    if "\x00" in text:
        raise InvalidMaterial("输入不是有效文本")
    headers = []
    records = []
    if fmt == "txt":
        records.append(Record(1, text, text))
    elif fmt == "jsonl":
        for n, line in enumerate(io.StringIO(text, newline=""), 1):
            if not line.strip():
                continue
            try:
                value = formatted(json.loads(line, object_pairs_hook=_unique_keys))
                if "\x00" in value:
                    raise ValueError()
                value.encode("utf-8")
                records.append(Record(n, line, value))
            except (ValueError, TypeError, RecursionError):
                records.append(Record(n, line, error="invalid_json_record"))
            if len(records) > MAX_RECORDS:
                raise InvalidMaterial("每批最多 500 条")
    elif fmt == "csv":
        lines = io.StringIO(text, newline="").readlines()
        reader = csv.reader(lines, strict=True)
        try:
            for cells in reader:
                if any(c.strip() for c in cells):
                    headers = [c.strip() for c in cells]
                    break
            if (
                not headers
                or any(not k for k in headers)
                or len(set(headers)) != len(headers)
            ):
                raise InvalidMaterial("缺少表头或表头重复")
            if mapping.keys() - set(headers):
                raise InvalidMaterial("字段映射不在表头中")
            selected = mapping or {k: k for k in headers}
            if len(set(selected.values())) != len(selected):
                raise InvalidMaterial("映射后的字段名必须唯一")
            start = reader.line_num
            for cells in reader:
                original = "".join(lines[start : reader.line_num])
                n, start = start + 1, reader.line_num
                if not any(x.strip() for x in cells):
                    continue
                if len(cells) != len(headers):
                    records.append(Record(n, original, error="wrong_column_count"))
                else:
                    obj = {
                        selected[k]: v for k, v in zip(headers, cells) if k in selected
                    }
                    records.append(Record(n, original, formatted(obj)))
                if len(records) > MAX_RECORDS:
                    raise InvalidMaterial("每批最多 500 条")
        except csv.Error:
            raise InvalidMaterial("CSV 引号或记录边界无效，请修复文件") from None
    else:
        raise InvalidMaterial("不支持的格式")
    if not records:
        raise InvalidMaterial("没有记录")
    for r in records:
        if max(len(r.raw), len(r.text)) > MAX_CHARS:
            r.error, r.text = "record_too_long", ""
    return headers, records


def cleaned(text):
    result = clean_material(text)
    flags = list(result.issues)
    lines = result.text.splitlines()
    if any(line.startswith("角色待确认:") for line in lines):
        flags.append("speaker_unknown")
    if any(line.startswith(("客户:", "店铺:")) for line in lines):
        roles = {line.split(":", 1)[0] for line in lines}
        if not {"客户", "店铺"}.issubset(roles):
            flags.append("missing_context")
    if len(result.text.strip()) <= 4 and "insufficient_content" not in flags:
        flags.append("short_needs_context")
    return result.text, flags, content_digest(result.text)
