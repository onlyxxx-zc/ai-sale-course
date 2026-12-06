import json
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.hub import ark, models as m, semantic
from test_ecom_hub import hub as hub, intake, publish


def sse(item):
    return b"data: " + json.dumps(item).encode()


def test_stream_requires_final_assistant_output():
    delta = sse({"type": "response.output_text.delta", "delta": "partial"})
    with pytest.raises(ark.ProviderError):
        ark._final_text([delta, b"data: [DONE]"])
    out = [
        {"type": "reasoning", "summary": []},
        {
            "type": "message",
            "role": "assistant",
            "content": [{"type": "output_text", "text": '{"scores":[]}'}],
        },
    ]
    assert (
        ark._final_text(
            [
                delta,
                sse(
                    {
                        "type": "response.completed",
                        "response": {"status": "completed", "output": out},
                    }
                ),
            ]
        )
        == '{"scores":[]}'
    )
    with pytest.raises(ark.ProviderError):
        ark._final_text([sse({"type": "response.incomplete"})])


def test_semantic_index_partial_retry_fallback_and_withdrawal(hub, monkeypatch):
    call, factory, _ = hub
    _, items = intake(hub, "scope-policy", "允许申请。 " * 280, ["knowledge"])
    pub_id = publish(
        hub, items[0], "knowledge", {"kind": "sop", "scene": "售后", "shop": "一店"}
    )
    settings = SimpleNamespace(
        hub_embedding_url="https://example.invalid/embeddings",
        hub_embedding_model="test",
        hub_embedding_key="dummy",
        hub_vector_min_similarity=0.48,
    )
    monkeypatch.setattr(semantic, "get_settings", lambda: settings)
    vector = [1.0] + [0.0] * (m.VECTOR_DIMENSIONS - 1)
    embed = lambda cfg, text: vector

    def fail(*_):
        raise ark.ProviderError("provider_http_429")

    with factory.begin() as db:
        assert semantic.index_one(db, embed)
    with factory.begin() as db:
        assert semantic.index_one(db, fail)
    with factory.begin() as db:
        assert semantic.semantic_hits(db, "别的词", {}, embed) == ({}, "keyword")
        job = db.scalar(select(m.VectorIndex))
        assert (
            not job.complete
            and job.error == "provider_http_429"
            and job.next_chunk == 1
        )
        job.retry_at = datetime.now(UTC)
    with factory.begin() as db:
        assert semantic.index_one(db, embed)
    with factory.begin() as db:
        assert semantic.semantic_hits(db, "别的词", {"shop": "二店"}, embed) == (
            {},
            "keyword",
        )
        scores, mode = semantic.semantic_hits(db, "别的词", {"shop": "一店"}, embed)
        assert mode == "hybrid" and scores[pub_id] == pytest.approx(1)
        assert semantic.semantic_hits(db, "别的词", {}, fail) == (
            {},
            "keyword_fallback",
        )
    call("POST", f"/curation/publications/{pub_id}/withdraw", "review")
    with factory.begin() as db:
        assert semantic.semantic_hits(db, "别的词", {}, embed) == ({}, "keyword")
