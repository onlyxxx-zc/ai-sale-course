import csv
import hashlib
import io
import json
import re
import unicodedata
from dataclasses import dataclass
from typing import Literal


SourceFormat = Literal["txt", "csv", "jsonl"]
MAX_BYTES = 1024 * 1024
MAX_RECORDS = 500
MAX_CHARS = 30_000


class InvalidMaterial(ValueError):
    pass


@dataclass(frozen=True)
class InputRecord:
    line: int
    original: str
    text: str


@dataclass(frozen=True)
class CleaningResult:
    text: str
    issues: list[str]


def _field_text(value: object) -> str:
    if isinstance(value, str):
        return value
    if value is None:
        return ""
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def _read_csv(text: str):
    lines = io.StringIO(text, newline="").readlines()
    reader = csv.reader(lines, strict=True)
    headers = None
    while True:
        start = reader.line_num
        cells = next(reader, None)
        if cells is None:
            break
        if not any(cell.strip() for cell in cells):
            continue
        if headers is None:
            headers = [cell.strip() for cell in cells]
            if any(not h or re.search(r"[\r\n:=：]", h) for h in headers) or len(set(headers)) != len(headers):
                raise InvalidMaterial("CSV 表头不能留空、重复或包含换行与分隔符")
            continue
        if len(cells) != len(headers):
            raise InvalidMaterial(f"CSV 第 {start + 1} 行的字段数与表头不一致")
        # Indent continuation lines so sensitive columns can be masked in full.
        fields = [f"{key}: {value.replace(chr(13), '').replace(chr(10), chr(10) + chr(9))}"
                  for key, value in zip(headers, cells) if value.strip()]
        yield InputRecord(start + 1, "".join(lines[start:reader.line_num]), "\n".join(fields))


def _unique_keys(pairs):
    item = dict(pairs)
    if len(item) != len(pairs):
        raise InvalidMaterial("JSON 包含重复字段")
    return item


def _json_fields(value: object, path: str = ""):
    if isinstance(value, dict):
        for key, member in value.items():
            part = re.sub(r"[\r\n:=：]", " ", key).strip().lstrip("\ufeff") or "字段"
            next_path = f"{path}.{part}" if path else part
            if _FIELD.fullmatch(f"{part}: value") and isinstance(member, (dict, list)):
                yield f"{next_path}: [已脱敏]"
            else:
                yield from _json_fields(member, next_path)
    elif isinstance(value, list):
        for member in value:
            yield from _json_fields(member, path)
    else:
        field = _field_text(value)
        if field.strip():
            field = field.replace("\r\n", "\n").replace("\r", "\n").replace("\n", "\n\t")
            yield f"{path}: {field}" if path else field


def _read_jsonl(text: str):
    for line, raw in enumerate(io.StringIO(text, newline=""), 1):
        if not raw.strip():
            continue
        try:
            value = json.loads(raw, object_pairs_hook=_unique_keys)
            if not isinstance(value, (str, dict)):
                raise InvalidMaterial("只接受文本或对象")
            content = value if isinstance(value, str) else "\n".join(_json_fields(value))
        except (ValueError, RecursionError):
            raise InvalidMaterial(f"JSONL 第 {line} 行格式无效：每行须为一个 JSON 对象或字符串") from None
        yield InputRecord(line, raw, content)


def parse_material(raw: bytes, source_format: SourceFormat) -> list[InputRecord]:
    if not raw or len(raw) > MAX_BYTES:
        raise InvalidMaterial("文件不能为空，且不能超过 1 MiB")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise InvalidMaterial("请使用 UTF-8 文本文件") from None
    if "\x00" in text:
        raise InvalidMaterial("文件含有非文本内容")
    if source_format == "txt":
        records = iter([InputRecord(1, text, text)]) if text.strip() else iter(())
    else:
        records = _read_csv(text) if source_format == "csv" else _read_jsonl(text)
    result = []
    try:
        for record in records:
            if "\x00" in record.text or any(0xD800 <= ord(char) <= 0xDFFF for char in record.text):
                raise InvalidMaterial(f"第 {record.line} 行含有无效字符")
            if max(len(record.original), len(record.text)) > MAX_CHARS:
                raise InvalidMaterial(f"第 {record.line} 行对应的素材超过 {MAX_CHARS} 字符，请拆分")
            result.append(record)
            if len(result) > MAX_RECORDS:
                raise InvalidMaterial(f"每批最多导入 {MAX_RECORDS} 条素材")
    except csv.Error:
        raise InvalidMaterial("CSV 格式无效，请检查引号和字段分隔符") from None
    if not result:
        raise InvalidMaterial("没有可导入的记录")
    return result


_FIELD = re.compile(
    r"^(?:[^:：=\n]+\.)?(?:手机号|手机|电话|联系方式|联系号码|收件人(?:姓名)?|收货人|姓名|客户姓名|"
    r"收货地址|邮寄地址|地址|身份证(?:号|号码)?|银行卡(?:号)?|微信(?:号|id)|订单(?:号|编号)|运单号|"
    r"邮箱|密码|密钥|access[_ -]?token|api[_ -]?key|phone(?:[_ -]?number)?|mobile|email|password|"
    r"recipient|name|full[_ -]?name|customer[_ -]?name|shipping[_ -]?address|address|order[_ -]?id)[ \t]*[:：=][ \t]*[^\n]*(?:\n\t[^\n]*)*",
    re.IGNORECASE | re.MULTILINE,
)
_PII = (
    re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
    re.compile(r"(?<!\d)(?:(?:\+?86)[ -]?)?1[3-9]\d(?:[ -]?\d){8}(?!\d)"),
    re.compile(r"(?<!\d)\d{17}[\dXx](?!\w)|(?<!\d)\d{16,19}(?!\d)"),
    re.compile(r"(?:https?://|www\.)[^\s<>“”。，；！]+", re.IGNORECASE),
    re.compile(r"(?:密码|验证码|password|api[_ -]?key|token|订单号|微信号)\s*[:：=]\s*[^\s，。；,;]+", re.IGNORECASE),
)
_MESSAGE_NOISE = re.compile(r"^(?:\[(?:图片|视频|语音|表情|撤回消息|系统消息)\]|[-=*_—]{3,}|你撤回了一条消息)$")
_ONLY_ACK = re.compile(r"^(?:好的?|嗯+|收到|谢谢|感谢|在吗|ok)[。！!？?]*$", re.IGNORECASE)


def clean_material(text: str) -> CleaningResult:
    normalized = unicodedata.normalize("NFKC", text.replace("\r\n", "\n").replace("\r", "\n"))
    normalized = re.sub(r"[^\S\n\t ]", " ", normalized)
    normalized = re.sub(r"[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060\ufeff]", "", normalized)
    normalized = "\n".join(line.rstrip().lstrip(" ") for line in normalized.split("\n"))
    masked, count = _FIELD.subn("[已脱敏]", normalized)
    for pattern in _PII:
        masked, hits = pattern.subn("[已脱敏]", masked)
        count += hits
    issues = ["sensitive_masked"] if count else []
    lines: list[str] = []
    removed = repeated = False
    for raw_line in masked.split("\n"):
        line = raw_line.strip()
        if _MESSAGE_NOISE.fullmatch(line):
            removed = True
        elif line and lines and line == lines[-1]:
            repeated = True
        elif line or (lines and lines[-1]):
            lines.append(line)
    cleaned = "\n".join(lines).strip()
    if removed:
        issues.append("noise_removed")
    if repeated:
        issues.append("duplicate_lines_removed")
    remaining = re.sub(r"\[已脱敏\]|[\W_]", "", cleaned)
    if not remaining or _ONLY_ACK.fullmatch(cleaned):
        issues.append("insufficient_content")
    return CleaningResult(cleaned, issues)


def content_digest(text: str) -> str:
    return hashlib.sha256(re.sub(r"\s+", " ", text).strip().encode()).hexdigest()
