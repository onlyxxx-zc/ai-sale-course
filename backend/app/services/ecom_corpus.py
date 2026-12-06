# -*- coding: utf-8 -*-
"""把三份电商客服语料解析成会话记录。

只接受带自然语言客服回复的文件。店铺单轮忽略 system。
customer_json 不在这里解析。
"""
import json
from dataclasses import dataclass
from typing import Iterable, Iterator, Optional


SHOP_SOURCE = "modelscope_mp_677764216/E_commerce_Customer_Service"
QINGSHAN_CS_SOURCE = "QingshanAI/ecom-customer-service-synthetic"
QINGSHAN_AS_SOURCE = "QingshanAI/ecom-after-sale-synthetic"

SHOP_TRAIN_FILE = "train_clean_v2_small.jsonl"
SHOP_DEV_FILE = "dev_clean_v2.jsonl"
SHOP_TEST_FILE = "test_clean_v2.jsonl"
QINGSHAN_CS_FILE = "ecom-customer-service-synthetic/data.jsonl"
QINGSHAN_AS_FILE = "ecom-after-sale-synthetic/data.jsonl"

AGENT_WXID = "ecom-cs-agent"
CUSTOMER_WXID = "ecom-customer"
AGENT_NAME = "客服"
CUSTOMER_NAME = "客户"
CUSTOMER_SURNAMES = list("赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜")
CUSTOMER_GIVEN_NAMES = [
    "子轩", "雨桐", "浩然", "思远", "欣怡", "俊杰", "梦琪", "博文",
    "雅婷", "天宇", "诗涵", "明哲", "嘉怡", "宇轩", "若曦", "俊熙",
]

# 会话列表接口只展示这个时间之后的记录。
VISIBLE_TIMESTAMP_BASE = 1759248000

# 青山售前文件的 58 个原词。筛选名不改写入的 auto_category。
PRESALE_SCENES = (
    "咨询", "产品咨询", "商品咨询", "价格", "价格咨询", "支付", "支付方式",
    "支付问题", "付款", "支付保障", "促销", "活动", "活动咨询", "优惠",
    "优惠活动", "活动优惠", "促销活动", "尺码", "尺码咨询", "库存", "赠品",
    "赠品咨询", "售前咨询", "售前", "商品", "产品", "颜色", "材质", "定制",
    "详情", "产品详情", "使用", "使用方法", "使用问题", "使用体验", "电子产品",
    "激活码",
)
ORDER_AFTERSALE_SCENES = (
    "售后", "物流", "退换", "质量", "订单", "售后咨询", "售后服务", "商品质量",
    "订单状态", "产品问题", "订单查询", "订单咨询", "品质", "售后问题",
    "订单确认", "订单跟踪", "评价", "质保", "质检", "质量反馈", "质量咨询",
)
RETURN_SCENES = ("退换货", "退款", "退货", "换货", "退换货,质量问题")
QUALITY_SCENES = ("质量问题", "质量", "质量投诉", "质量反馈")
COMPLAINT_SCENES = ("维权投诉",)
REVIEW_SCENES = ("差评", "差评处理")
COMPENSATION_SCENES = ("补偿方案", "补偿")

# 分组名 -> (session_id 前缀, 原词)。前缀用来把两份文件里相同的原词分开。
SCENE_GROUPS = {
    "售前": (QINGSHAN_CS_FILE, PRESALE_SCENES),
    "订单与售后": (QINGSHAN_CS_FILE, ORDER_AFTERSALE_SCENES),
    "退换退款": (QINGSHAN_AS_FILE, RETURN_SCENES),
    "质量": (QINGSHAN_AS_FILE, QUALITY_SCENES),
    "维权投诉": (QINGSHAN_AS_FILE, COMPLAINT_SCENES),
    "差评": (QINGSHAN_AS_FILE, REVIEW_SCENES),
    "补偿": (QINGSHAN_AS_FILE, COMPENSATION_SCENES),
}

DEMO_DIALOGUE_PREFIX = "demo-dialogue-"

CORPUS_PREFIXES = {
    "demo": (DEMO_DIALOGUE_PREFIX,),
    "shop": (f"{SHOP_TRAIN_FILE}#", f"{SHOP_DEV_FILE}#", f"{SHOP_TEST_FILE}#"),
    "qingshan-cs": (f"{QINGSHAN_CS_FILE}#",),
    "qingshan-as": (f"{QINGSHAN_AS_FILE}#",),
}


@dataclass(frozen=True)
class DialogueRecord:
    session_id: str
    display_name: str
    last_message: str
    last_time: int
    user_text: str
    agent_text: str
    user_time: int
    agent_time: int
    auto_category: Optional[str]
    extra: dict


def customer_name_for_line(line_no: int) -> str:
    """按行号生成稳定的客户姓名。同一行再次导入仍是这个名字。"""
    surname = CUSTOMER_SURNAMES[(line_no // len(CUSTOMER_GIVEN_NAMES)) % len(CUSTOMER_SURNAMES)]
    given = CUSTOMER_GIVEN_NAMES[line_no % len(CUSTOMER_GIVEN_NAMES)]
    return f"{surname}{given}"


def make_session_id(file_key: str, line_no: int) -> str:
    session_id = f"{file_key}#{line_no}"
    if len(session_id) > 100:
        raise ValueError(f"session_id 超过 100 字符: {session_id}")
    return session_id


def _times(line_no: int) -> tuple[int, int]:
    user_time = VISIBLE_TIMESTAMP_BASE + line_no * 10
    return user_time, user_time + 1


def _record(
    file_key: str,
    line_no: int,
    source: str,
    user_text: str,
    agent_text: str,
    scene: Optional[str] = None,
    tone: Optional[str] = None,
) -> DialogueRecord:
    user_time, agent_time = _times(line_no)
    extra = {"source": source, "file": file_key, "line": line_no}
    if scene is not None:
        extra["scene"] = scene
    if tone is not None:
        extra["tone"] = tone
    return DialogueRecord(
        session_id=make_session_id(file_key, line_no),
        display_name=customer_name_for_line(line_no),
        last_message=agent_text,
        last_time=agent_time,
        user_text=user_text,
        agent_text=agent_text,
        user_time=user_time,
        agent_time=agent_time,
        auto_category=scene,
        extra=extra,
    )


def iter_shop_records(lines: Iterable[str], file_key: str) -> Iterator[tuple[int, Optional[DialogueRecord]]]:
    """空行不编号。解析失败时编号照占，记录为 None。"""
    line_no = 0
    for raw in lines:
        if not raw.strip():
            continue
        line_no += 1
        try:
            payload = json.loads(raw)
            messages = payload["messages"]
            users = [item["content"] for item in messages if item.get("role") == "user"]
            agents = [item["content"] for item in messages if item.get("role") == "assistant"]
            if len(users) != 1 or len(agents) != 1:
                raise ValueError("店铺单轮必须各有一句 user 和 assistant")
            if not isinstance(users[0], str) or not isinstance(agents[0], str):
                raise ValueError("user 和 assistant 必须是字符串")
        except (KeyError, TypeError, ValueError, json.JSONDecodeError):
            yield line_no, None
            continue
        yield line_no, _record(file_key, line_no, SHOP_SOURCE, users[0], agents[0])


def iter_qingshan_records(
    lines: Iterable[str],
    file_key: str,
    source: str,
) -> Iterator[tuple[int, Optional[DialogueRecord]]]:
    line_no = 0
    for raw in lines:
        if not raw.strip():
            continue
        line_no += 1
        try:
            payload = json.loads(raw)
            user_text = payload["user"]
            agent_text = payload["bot"]
            scene = payload["scene"]
            tone = payload.get("tone")
            if not isinstance(user_text, str) or not isinstance(agent_text, str) or not isinstance(scene, str):
                raise ValueError("user、bot、scene 必须是字符串")
            if tone is not None and not isinstance(tone, str):
                raise ValueError("tone 必须是字符串")
        except (KeyError, TypeError, ValueError, json.JSONDecodeError):
            yield line_no, None
            continue
        yield line_no, _record(
            file_key, line_no, source, user_text, agent_text, scene=scene, tone=tone
        )
