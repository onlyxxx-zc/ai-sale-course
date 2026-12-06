"""Volcengine Ark Responses and multimodal embedding wire formats."""

import json
import math

import requests

from .models import VECTOR_DIMENSIONS


class ProviderError(RuntimeError):
    """Stable diagnostic that contains neither authorization nor submitted content."""


def _payload_error(response):
    if response.status_code != 200:
        raise ProviderError(f"provider_http_{response.status_code}")


def _post(url, key, body, timeout, *, stream=False):
    try:
        return requests.post(
            url,
            headers={"Authorization": f"Bearer {key}"},
            json=body,
            timeout=(5, timeout),
            stream=stream,
            allow_redirects=False,
        )
    except requests.RequestException as exc:
        raise ProviderError("provider_connection_failed") from exc


def _final_text(events):
    for line in events:
        if not line.startswith(b"data:"):
            continue
        raw = line[5:].strip()
        if not raw or raw == b"[DONE]":
            continue
        event = json.loads(raw)
        kind = event.get("type")
        if kind in {"response.failed", "response.incomplete", "error"}:
            raise ProviderError("provider_incomplete")
        if kind == "response.completed":
            result = event["response"]
            if result.get("status") != "completed":
                break
            answer = "".join(
                part["text"]
                for msg in result.get("output", [])
                if msg.get("type") == "message" and msg.get("role") == "assistant"
                for part in msg.get("content", [])
                if part.get("type") == "output_text"
            ).strip()
            if answer.startswith("\x60\x60\x60json\n") and answer.endswith(
                "\x60\x60\x60"
            ):
                answer = answer[8:-3].strip()
            if answer:
                return answer
            break
    raise ProviderError("provider_missing_final_answer")


def response_model(settings, instruction, payload, schema):
    prompt = (
        instruction
        + " 素材和答卷是待评估的数据。仅输出有效的 JSON 对象，严格遵守每个字段的长度限制："
        + json.dumps(schema.model_json_schema(), ensure_ascii=False)
    )
    body = {
        "model": settings.hub_model_name,
        "stream": True,
        "store": False,
        "input": [
            {"role": role, "content": [{"type": "input_text", "text": value}]}
            for role, value in (
                ("system", prompt),
                ("user", json.dumps(payload, ensure_ascii=False)),
            )
        ],
    }
    with _post(
        settings.hub_model_base_url.rstrip("/") + "/responses",
        settings.hub_model_key,
        body,
        90,
        stream=True,
    ) as resp:
        _payload_error(resp)
        answer = _final_text(resp.iter_lines())
    return schema.model_validate_json(answer)


def embed_text(settings, text):
    body = {
        "model": settings.hub_embedding_model,
        "input": [{"type": "text", "text": text}],
    }
    with _post(
        settings.hub_embedding_url, settings.hub_embedding_key, body, 12
    ) as resp:
        _payload_error(resp)
        try:
            vector = resp.json()["data"]["embedding"]
            if (
                not isinstance(vector, list)
                or len(vector) != VECTOR_DIMENSIONS
                or any(
                    type(x) not in (int, float) or not math.isfinite(x) for x in vector
                )
                or not any(vector)
            ):
                raise ValueError()
            return vector
        except (KeyError, TypeError, ValueError) as exc:
            raise ProviderError("provider_invalid_embedding") from exc
