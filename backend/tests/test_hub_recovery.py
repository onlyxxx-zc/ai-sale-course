from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest
from sqlalchemy import select

from app.hub import models as m
from app.hub.curation import process_one
from app.hub.worker import cycle
from test_ecom_hub import hub as hub, intake, publish


def test_interrupted_worker_reclaims_and_index_swap_is_atomic(hub):
    call, factory, _ = hub
    batch = call(
        "POST",
        "/curation/batches",
        "edit",
        body={
            "text": "商品退货申请需核对政策",
            "source_ref": "recovery-example",
            "allowed_uses": ["knowledge"],
        },
    ).json()
    with pytest.raises(RuntimeError), factory.begin() as db:
        assert process_one(db)
        raise RuntimeError("simulated worker exit before commit")
    with factory() as db:
        assert db.scalar(select(m.Asset.state)) == "queued"
        assert db.scalar(select(m.Revision)) is None
    assert cycle(factory)
    item = call("GET", f"/curation/assets?batch_id={batch['id']}", "edit").json()[0]
    pub = publish(hub, item, "knowledge", {"kind": "sop", "scene": "售后"})
    with patch(
        "app.hub.outputs.tokens", side_effect=RuntimeError("failed index build")
    ):
        with pytest.raises(RuntimeError, match="failed index build"):
            call("POST", "/knowledge/rebuild", "review")
    assert (
        call("GET", "/knowledge/search?q=退货", "one").json()["items"][0][
            "publication_id"
        ]
        == pub
    )


def test_duplicate_group_with_later_holdout_blocks_download(hub):
    call, _, _ = hub
    text = "如果客户咨询活动优惠，请先核对活动页面上的优惠使用条件。"
    _, items = intake(hub, "train-case", text, ["finetune"], split="train")
    turns = [
        {"role": "user", "content": "活动可以叠加吗？"},
        {"role": "assistant", "content": "请核对活动页面的优惠条件。"},
    ]
    publish(hub, items[0], "finetune", {"kind": "dialogue", "turns": turns})
    dataset = call("POST", "/datasets", "review", body={}).json()
    _, dupes = intake(hub, "external-holdout", text, ["assessment"], split="test")
    assert dupes[0]["duplicate_of"] == items[0]["id"]
    call("GET", f"/datasets/{dataset['id']}/download", "review", expected=409)
    assert call("POST", "/datasets/preview", "review", body={}).json()["count"] == 0


def test_parallel_edit_rejects_stale_writer_in_postgres(hub):
    call, factory, _ = hub
    with factory() as db:
        if db.get_bind().dialect.name != "postgresql":
            pytest.skip("row-level concurrency assertion requires PostgreSQL")
    _, items = intake(hub, "race", "原始业务说明", ["staff_learning"])

    def submit(label):
        return call(
            "PUT",
            f"/curation/assets/{items[0]['id']}",
            "edit",
            body={"version": 1, "content": label},
            expected="either",
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(submit, ["运营修订一", "运营修订二"]))
    assert sorted(statuses) == [200, 409]
