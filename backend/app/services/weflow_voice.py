"""Retrieve audio through the WeFlow-Lite integration and recognize it locally."""
from collections import Counter
from functools import lru_cache
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from urllib.parse import urlsplit
from uuid import uuid4
import json
import os
import re

import requests

from app.config import get_settings
from app.models.chat import RawChat, Session
from app.models.database import get_session_local
from app.services.weflow_import import (
    _LITE_SOURCE, _WeFlowAPI, _WeFlowAPIError, _WeFlowTransportError,
    _normalize_weflow_base_url, _parse_json_object,
)

AUDIO_EXTENSIONS = {".wav", ".mp3", ".ogg", ".opus", ".m4a", ".aac", ".flac", ".amr"}
MANIFEST_FIELDS = {"attachments", "attachment", "media", "path", "relativePath", "localPath",
                   "filePath", "mediaPath", "audioPath", "voicePath", "fileName", "filename", "name", "url", "refs", "uri"}
MAX_ARTIFACT_BYTES = 32 * 1024 * 1024
MAX_AUDIO_SAMPLES = 20 * 60 * 16000
SENSEVOICE_CLIP_SAMPLES = 45 * 16000


def local_base_url(url):
    base = _normalize_weflow_base_url(url)
    parsed = urlsplit(base)
    if parsed.hostname not in {"127.0.0.1", "::1", "localhost"} or parsed.path:
        raise ValueError("语音转写需要连接本机 WeFlow-Lite 服务。")
    return base


def _retry_weflow(action, *, retry_result_pending=False):
    for attempt in range(3):
        try:
            return action()
        except _WeFlowAPIError as exc:
            pending = retry_result_pending and exc.code == "RESULT_NOT_READY"
            if attempt == 2 or not (pending or exc.status in {429, 502, 503, 504}):
                raise
            sleep(5 if exc.status == 429 else 1 + attempt)
        except (_WeFlowTransportError, requests.RequestException):
            if attempt == 2:
                raise
            sleep(1 + attempt)


def _export_files(api, conversation_id, start_ms, end_ms):
    request = {
        "operation": "exports.start", "idempotencyKey": str(uuid4()),
        "input": {"conversationIds": [conversation_id], "format": "json", "media": ["voice"],
                  "voiceTranscripts": True, "startTimeUnixMs": start_ms, "endTimeUnixMs": end_ms},
    }
    job = _retry_weflow(lambda: api.request("POST", "/v1/tasks", expected_status=202, json=request))
    task_id = job.get("id") if isinstance(job, dict) else None
    if not isinstance(task_id, str) or not re.fullmatch(r"[0-9a-f-]{36}", task_id):
        raise RuntimeError("WeFlow-Lite 未返回有效的语音任务编号。")
    path = f"/v1/tasks/{task_id}"
    deadline = monotonic() + 600
    while monotonic() < deadline:
        snapshot = _retry_weflow(lambda: api.request("GET", path))
        state = snapshot.get("state") if isinstance(snapshot, dict) else None
        if state in {"completed", "partial"}:
            result = _retry_weflow(lambda: api.request("GET", f"{path}/result"), retry_result_pending=True)
            files = result.get("files") if isinstance(result, dict) else None
            if not isinstance(files, list):
                raise RuntimeError("WeFlow-Lite 未返回语音文件清单。")
            return path, {
                item["name"]: item for item in files
                if isinstance(item, dict) and isinstance(item.get("name"), str)
                and isinstance(item.get("id"), str) and re.fullmatch(r"[0-9a-f]{64}", item["id"])
                and isinstance(item.get("size"), int) and 0 < item["size"] <= MAX_ARTIFACT_BYTES
            }
        if state not in {"queued", "running"}:
            raise RuntimeError("WeFlow-Lite 取语音失败，请检查微信账号连接后重试。")
        sleep(2)
    try:
        api.request("POST", f"{path}/cancel")
    except RuntimeError:
        pass
    raise RuntimeError("WeFlow-Lite 取语音超时，请稍后重试。")


def _download(api, task_path, artifact):
    return _retry_weflow(lambda: _download_once(api, task_path, artifact))


def _download_once(api, task_path, artifact):
    url = f"{api.base_url}{task_path}/files/{artifact['id']}"
    with api.http.get(url, headers=api.headers, timeout=30, allow_redirects=False, stream=True) as response:
        if response.status_code != 200:
            raise _WeFlowAPIError(response)
        chunks = bytearray()
        for chunk in response.iter_content(64 * 1024):
            chunks.extend(chunk)
            if len(chunks) > artifact["size"]:
                raise RuntimeError("WeFlow-Lite 返回的文件大小不一致。")
        if len(chunks) != artifact["size"]:
            raise RuntimeError("WeFlow-Lite 返回的文件不完整。")
        return bytes(chunks)


def _media_references(value):
    if isinstance(value, dict):
        for key, child in value.items():
            if key in MANIFEST_FIELDS:
                yield from _media_references(child)
    elif isinstance(value, list):
        for child in value:
            yield from _media_references(child)
    elif isinstance(value, str):
        path = PurePosixPath(value.replace("\\", "/"))
        if path.suffix.lower() in AUDIO_EXTENSIONS and not path.is_absolute() and ".." not in path.parts:
            yield path


def _audio_artifact(message, document, artifacts):
    directory = PurePosixPath(document).parent
    matches = set()
    for root_key in MANIFEST_FIELDS:
        for relative in _media_references((message.extra_data or {}).get(root_key)):
            resolved = [name for name in {relative.as_posix(), (directory / relative).as_posix()} if name in artifacts]
            if not resolved and len(relative.parts) == 1:
                resolved = [name for name in artifacts if PurePosixPath(name).name == relative.name]
            matches.update(resolved)
    raw_id = (message.extra_data or {}).get("weflow_raw_id")
    if not matches and raw_id:
        matches.update(
            name for name in artifacts if PurePosixPath(name).suffix.lower() in AUDIO_EXTENSIONS
            and PurePosixPath(name).stem == raw_id
        )
    return next(iter(matches)) if len(matches) == 1 else None


def _identity(message):
    return message.timestamp, message.sender_wxid


def _exported_voices(artifacts, read, session_id, session_name):
    exported = []
    for name, artifact in artifacts.items():
        if PurePosixPath(name).suffix.lower() != ".json":
            continue
        document = json.loads(read(artifact).decode("utf-8-sig"))
        messages = _parse_json_object(
            document, filename_stem=PurePosixPath(name).stem, self_identifiers=set(),
            default_session_id=session_id, default_session_name=session_name,
        )
        exported.extend((name, m) for m in messages if m.msg_type == 34 and m.session_id == session_id)
    return exported


def _save_transcript(row, transcript):
    with get_session_local()() as db:
        current = db.query(RawChat).filter_by(
            id=row.id, session_id=row.session_id, source_db=_LITE_SOURCE, msg_server_id=row.msg_server_id,
        ).with_for_update().first()
        if current is None or current.voice_transcript:
            return False
        current.extra_data = {**(current.extra_data or {}), "voice_transcript": transcript}
        db.commit()
        return True


def _match_messages(rows, exported):
    """Use explicit IDs first, then an unambiguous sender and time within this one conversation."""
    row_keys = Counter(_identity(row) for row in rows)
    export_keys = Counter(_identity(message) for _, message in exported)
    for row in rows:
        row_id = (row.extra_data or {}).get("weflow_raw_id")
        exact = [
            (document, message) for document, message in exported
            if row_id and message.timestamp == row.timestamp
            and row_id == (message.extra_data or {}).get("weflow_raw_id")
        ]
        key = _identity(row)
        if not exact and row_keys[key] == export_keys[key] == 1:
            exact = [
                (document, message) for document, message in exported
                if _identity(message) == key and not (row_id and (message.extra_data or {}).get("weflow_lite_export"))
            ]
        if len(exact) == 1:
            yield row, *exact[0]


@lru_cache(maxsize=1)
def _model():
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError("销售助手缺少本地语音识别组件。") from exc
    return WhisperModel("base", device="cpu", compute_type="int8", cpu_threads=4)


@lru_cache(maxsize=1)
def _simplified_converter():
    from opencc import OpenCC
    return OpenCC("t2s")


def _sensevoice_dir() -> Path | None:
    configured = get_settings().weflow_asr_model_dir
    if configured:
        path = Path(configured).expanduser()
        if not all((path / name).is_file() for name in ("model.int8.onnx", "tokens.txt")):
            raise RuntimeError("指定的本地语音模型目录缺少模型或词表。")
        return path
    local_data = os.environ.get("LOCALAPPDATA")
    if local_data:
        path = Path(local_data) / "AiWxChat" / "speech-models" / "sensevoice-zh"
        if all((path / name).is_file() for name in ("model.int8.onnx", "tokens.txt")):
            return path
    return None


@lru_cache(maxsize=2)
def _sensevoice(path: Path, language: str):
    try:
        import sherpa_onnx
    except ImportError as exc:
        raise RuntimeError("销售助手缺少 SenseVoice 本地语音识别组件。") from exc
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(path / "model.int8.onnx"), tokens=str(path / "tokens.txt"),
        num_threads=4, provider="cpu", language=language, use_itn=True,
    )


def _read_audio(path):
    import av
    import numpy as np

    # Pass samples directly: recent PyAV versions no longer accept faster-whisper's metadata_errors option.
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    samples = []
    sample_count = 0
    with av.open(str(path)) as container:
        for frame in container.decode(audio=0):
            for output in resampler.resample(frame):
                sample_count += output.samples
                if sample_count > MAX_AUDIO_SAMPLES:
                    raise ValueError("语音超过单条时长上限。")
                samples.append(output.to_ndarray()[0])
        samples.extend(output.to_ndarray()[0] for output in resampler.resample(None))
    return np.concatenate(samples) if samples else np.empty(0, dtype=np.float32)


def _recognize_whisper(samples) -> str:
    segments, _ = _model().transcribe(samples, language="zh", vad_filter=True, condition_on_previous_text=False)
    return "".join(part.text.strip() for part in segments).strip()


def _recognize_sensevoice(samples, model_dir: Path, language: str = "auto") -> str:
    model = _sensevoice(model_dir, language)
    stream = model.create_stream()
    stream.accept_waveform(16000, samples)
    model.decode_stream(stream)
    return stream.result.text.strip()


def _recognize(path):
    samples = _read_audio(path)
    if not samples.size or not samples.any():
        return ""
    model_dir = _sensevoice_dir()
    if model_dir and samples.size <= SENSEVOICE_CLIP_SAMPLES:
        text = _recognize_sensevoice(samples, model_dir)
    else:
        text = _recognize_whisper(samples)
    return _simplified_converter().convert(text) if text else ""


def _rows_for_session(db, session_id, start, end, limit):
    query = db.query(RawChat).filter(
        RawChat.session_id == session_id, RawChat.source_db == _LITE_SOURCE, RawChat.msg_type == 34,
    )
    if start is not None:
        query = query.filter(RawChat.timestamp >= start)
    if end is not None:
        query = query.filter(RawChat.timestamp < end)
    all_rows = query.order_by(RawChat.timestamp.desc(), RawChat.id.desc()).all()
    counts = Counter(_identity(row) for row in all_rows)
    # Keep collisions visible to the matcher even when only one of the rows needs work.
    pending = [row for row in all_rows if not row.voice_transcript][:limit]
    return pending, counts


def transcribe_sessions(request, progress):
    base = local_base_url(request.base_url)
    stats = {"total": 0, "transcribed": 0, "unavailable": 0, "failed": 0, "issues": {}}

    def issue(code, count, *, failed=False):
        if count:
            stats["issues"][code] = stats["issues"].get(code, 0) + count
            stats["failed" if failed else "unavailable"] += count
    sessions = {item.session_id: item for item in request.sessions}
    with get_session_local()() as db:
        backlog = {sid: _rows_for_session(
            db, sid, request.start_time, request.end_time, request.limit_per_session,
        ) for sid in sessions}
        db.expunge_all()
    stats["total"] = sum(len(rows) for rows, _ in backlog.values())
    progress(stats)
    if not stats["total"]:
        return stats

    with requests.Session() as http, TemporaryDirectory(prefix="weflow-voice-") as workdir:
        api = _retry_weflow(lambda: _WeFlowAPI(http, base, request.token))
        if not api.is_lite:
            raise RuntimeError("批量语音识别需要支持后台聊天导出的 WeFlow-Lite。")
        for sid, (rows, source_counts) in backlog.items():
            if not rows:
                continue
            try:
                stamps = [int((row.extra_data or {}).get("weflow_sent_at_ms") or row.timestamp * 1000) for row in rows]
                task_path, artifacts = _export_files(api, sid, min(stamps), max(stamps))
                exported = _exported_voices(artifacts, lambda artifact: _download(api, task_path, artifact),
                                            sid, sessions[sid].display_name or sid)
            except _WeFlowAPIError as exc:
                if exc.code == "SCOPE_DENIED":
                    raise RuntimeError("此 Token 无法读取语音附件，请检查 WeFlow-Lite 的后台聊天导出权限。") from exc
                if exc.status == 401:
                    raise
                issue("upstream", len(rows), failed=True)
                progress(stats)
                continue
            except (ValueError, RuntimeError, requests.RequestException):
                issue("upstream", len(rows), failed=True)
                progress(stats)
                continue

            matched_count = 0
            refreshed_ids = set()
            for row, name, message in _match_messages(rows, exported):
                row_raw_id = (row.extra_data or {}).get("weflow_raw_id")
                same_id = row_raw_id and row_raw_id == (message.extra_data or {}).get("weflow_raw_id")
                if not same_id and source_counts[_identity(row)] > 1:
                    continue
                matched_count += 1
                try:
                    transcript = (message.extra_data or {}).get("voice_transcript")
                    audio = _audio_artifact(message, name, artifacts)
                    if not transcript and not audio:
                        issue("no_audio", 1)
                    elif not transcript and audio:
                        path = PurePosixPath(audio)
                        local = Path(workdir) / f"voice{path.suffix}"
                        try:
                            try:
                                data = _download(api, task_path, artifacts[audio])
                            except (requests.RequestException, RuntimeError):
                                issue("upstream", 1, failed=True)
                                progress(stats)
                                continue
                            local.write_bytes(data)
                            transcript = _recognize(local)
                        finally:
                            local.unlink(missing_ok=True)
                        if not transcript:
                            issue("no_speech", 1)
                    if transcript and _save_transcript(row, transcript):
                        stats["transcribed"] += 1
                        refreshed_ids.add(row.id)
                    elif transcript:
                        issue("record_changed", 1)
                except (requests.RequestException, OSError, ValueError, RuntimeError):
                    issue("recognition", 1, failed=True)
                progress(stats)
            issue("unmatched", len(rows) - matched_count)
            if request.auto_preprocess and refreshed_ids and not sessions[sid].is_chatroom and not sid.endswith("@chatroom"):
                from app.services.admin import AdminService
                with get_session_local()() as db:
                    session = db.query(Session).filter_by(session_id=sid).with_for_update().first()
                    if session is not None:
                        AdminService().preprocess_session(db, sid, min_timestamp=0, refresh_message_ids=refreshed_ids)
            progress(stats)
    return stats
