import random

import pytest
from fastapi import HTTPException

from app.hub.assessment_rules import choose_formal
from app.hub.worker import cycle
from test_ecom_hub import hub, intake, publish


def test_assessment_from_learning_through_revised_result(hub):
    call, factory, users = hub
    _, assets = intake(hub, "after-sales", "先核对商品、订单和适用条件，再说明售后申请流程。不得承诺退款到账时间。", ["assessment"])
    published = publish(hub, assets[0], "assessment", {"kind": "sop", "scene": "退换货"})
    prefix = "/training/assessment"
    job = "店铺运营"
    defaults = {"job": job, "publication_id": published, "difficulty": "basic",
                "rubric": [{"key": "verify", "label": "核对适用条件", "points": 40},
                           {"key": "action", "label": "给出合适的处理步骤", "points": 60}],
                "answer": "核对订单适用条件并说明正确的售后申请步骤。",
                "redlines": ["随意承诺到账时间"]}

    def bank(pool, skill, prompt, parent=None):
        new = call("POST", prefix + "/bank", "boss", body=defaults | {
            "pool": pool, "skill": skill, "prompt": prompt, "parent_question_id": parent,
        }).json()
        assert not new["approved"]
        call("PUT", prefix + f"/bank/{new['id']}/availability", "boss", body={"enabled": True})
        return new["id"]

    q1 = bank("study", "资格", "玻璃杯开箱发现有裂纹，售后同事应该先核对哪些凭证？")
    q2 = bank("diagnostic", "资格", "套装遗漏一件，买家要求退整套。你怎样查看订单并提供下一步？", q1)
    q3 = bank("diagnostic", "资格", "促销赠品寄回后买家希望恢复订单优惠，请说明怎么确认售后条件。", q1)
    q4 = bank("diagnostic", "资格", "客户只提供商品照片，希望将线上购买的毛衣送到门店退货。请写核对步骤。", q1)
    rule = {"job": job, "required": [{"skill": "资格", "difficulty": "basic", "count": 6},
                                    {"skill": "流程", "difficulty": "basic", "count": 6}],
            "adaptive": [{"difficulty": "basic", "count": 8}], "diagnostic_count": 1}
    call("POST", prefix + "/blueprint", "boss", body=rule | {"adaptive": [{"difficulty": "basic", "count": 7}]}, expected=422)
    call("POST", prefix + "/blueprint", "boss", body=rule)
    assert call("POST", prefix + "/study", "one").json()["id"] == q1
    assert "answer" in call("POST", prefix + "/study", "one").json()
    call("GET", prefix + "/bank", "one", expected=403)
    for scenario in ("退回报修件", "试用装外盒丢失", "礼盒缺少配件", "订单在异地门店", "平台取消失败", "退件寄错仓库",
                     "换码二次发起", "附赠优惠券未退", "仅展示快递截图", "物流签收误报", "合并订单拆分售后", "客服收到他人订单",
                     "顾客不愿提供售后单", "平台退款记录未更新", "原渠道支付账户注销", "团购订单部分取消", "预售定金争议", "代付款双方意见不同",
                     "会员积分用过后退货", "订制商品改地址", "仓库验货结果不明", "客户预约自提未取", "多地址订单出现错发", "柜台收到了空包裹"):
        skill = "资格" if scenario in (
            "退回报修件", "试用装外盒丢失", "礼盒缺少配件", "订单在异地门店", "平台取消失败", "退件寄错仓库",
            "换码二次发起", "附赠优惠券未退", "仅展示快递截图", "物流签收误报", "合并订单拆分售后", "客服收到他人订单",
        ) else "流程"
        bank("formal", skill, scenario)

    def provider(first, second, *, redline=False):
        def evaluate(_, payload, model):
            assert len(payload) <= 4
            return model(scores=[{
                "question_id": item["question_id"], "redline": redline, "feedback": "已说明操作步骤",
                "points": [{"key": "verify", "earned": first, "evidence": "核对条件"},
                           {"key": "action", "earned": second, "evidence": "说明步骤"}],
            } for item in payload])
        return evaluate

    def answer(id):
        paper = call("GET", f"/training/attempts/{id}", "one").json()
        body = {"answers": [{"question_id": q["id"], "text": "核对条款后提交售后申请。"} for q in paper["questions"]]}
        call("POST", f"/training/attempts/{id}/submit", "one", body=body)
        return body

    initial = call("POST", prefix + "/diagnostic", "one", body={}).json()["attempt_id"]
    assert call("POST", prefix + "/diagnostic", "one", body={}).json()["attempt_id"] == initial
    paper = call("GET", f"/training/attempts/{initial}", "one").json()
    assert paper["questions"][0]["id"] in (q2, q3, q4) and "reference" not in paper["questions"][0]
    call("PUT", prefix + f"/attempts/{initial}/draft", "one",
         body={"answers": {str(paper["questions"][0]["id"]): "草稿"}})
    assert list(call("GET", f"/training/attempts/{initial}", "one").json()["draft"].values()) == ["草稿"]
    answer(initial)
    cycle(factory, provider(9, 60))
    weak = call("GET", prefix + "/weaknesses", "one").json()
    assert [(item["point_key"], item["score"], item["mastered"]) for item in weak] == [("verify", 6.9, False)]
    assert "reference" in call("GET", f"/training/attempts/{initial}", "one").json()["questions"][0]

    formal = f"{prefix}/employees/{users['one']}/exam"
    call("POST", formal, "outsider", expected=403)
    attempt = call("POST", formal, "boss").json()["attempt_id"]
    assert call("POST", formal, "boss").json() == {"attempt_id": attempt, "count": 20}
    call("GET", f"/training/attempts/{attempt}", "two", expected=404)
    body = answer(attempt)
    call("POST", f"/training/attempts/{attempt}/submit", "one", body=body)
    call("GET", f"/training/attempts/{attempt}/marking", "boss", expected=409)
    m = f"{prefix}/attempts/{attempt}"
    call("POST", m + "/publish", "boss", body={"reason": "提前发布"}, expected=409)
    cycle(factory, provider(30, 50))
    detail = call("GET", m + "/marking", "boss").json()
    assert detail["ai"] is None and detail["phase"] == "human_pending"
    assert [q["selection"] for q in detail["questions"][:12]] == ["岗位必考"] * 12
    assert any(q["selection"] == "个人弱项" for q in detail["questions"][12:])
    assert len({q["family_id"] for q in detail["questions"]}) == 20
    assert not call("GET", f"/training/attempts/{attempt}", "one").json()["feedback"]
    assert any(row["id"] == attempt for row in call("GET", prefix + "/queue", "boss").json())
    scores = [{"question_id": q["id"], "redline": index == 0, "feedback": "已给出步骤",
               "points": [{"key": "verify", "earned": 40}, {"key": "action", "earned": 50}]}
              for index, q in enumerate(detail["questions"])]
    call("PUT", m + "/grade", "boss", body={"reason": "独立审核", "scores": scores})
    assert call("GET", m + "/marking", "boss").json()["ai"][0]["score"] == 8
    call("POST", m + "/publish", "boss", body={"reason": "尚未确认"}, expected=409)
    result = call("POST", m + "/publish", "boss", body={
        "reason": "核实红线", "reviewed_disagreements": True, "confirmed_redlines": [scores[0]["question_id"]],
    }).json()
    assert result["score"] == 87.0 and result["redline"] and not result["passed"]
    call("POST", m + "/publish", "boss", body={"reason": "二次确认修订", "reviewed_disagreements": True})
    assert [row["version"] for row in call("GET", m + "/history", "boss").json()] == [2, 1]
    assert call("GET", f"/training/attempts/{attempt}", "one").json()["result"]["passed"]

    previous = initial
    for _ in range(2):
        previous = call("POST", prefix + "/diagnostic", "one", body={"after_attempt_id": previous}).json()["attempt_id"]
        answer(previous)
        cycle(factory, provider(40, 30))
    assert call("GET", prefix + "/weaknesses", "one").json()[0]["mastered"]


def test_formal_allocator_keeps_every_required_slot_and_rejects_shortage():
    rule = {"required": [{"skill": "资格", "difficulty": "basic", "count": 12}],
            "adaptive": [{"difficulty": "intermediate", "count": 8}]}
    rows = [{"family_id": i, "id": i, "difficulty": "basic", "skill": "资格"} for i in range(1, 13)]
    rows += [{"family_id": i, "id": i + 100, "difficulty": "intermediate", "skill": "流程"}
             for i in range(1, 21)]
    random.Random(81).shuffle(rows)
    result = choose_formal(rows, rule, {}, 5)
    assert set(q["family_id"] for q in result[12:]) == set(range(13, 21))
    with pytest.raises(HTTPException) as e:
        choose_formal([q for q in rows if q["family_id"] != 13], rule, {}, 5)
    assert e.value.status_code == 409 and "20 道" in e.value.detail
