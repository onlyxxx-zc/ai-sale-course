# -*- coding: utf-8 -*-
"""销售聊天预处理：去噪、隐私遮盖、问答配对和审核分流。"""
import re
from dataclasses import dataclass

from app.services.filter import ContentCategory, DataFilter

_ACK = re.compile(
    r"^(亲+|客官|您好|你好|在的?|在吗|嗯+|哦+|恩+|好的?|好吧|是的|对的?|谢谢|感谢|不客气|收到|ok|行|可以|没问题)"
    r"[哦啊呀呢哈~！!？?。.\s]*$", re.IGNORECASE
)
_QUESTION = re.compile(
    r"[?？]|[吗么](?:[。！!\s]|$)|怎么|如何|多少|几个|什么|哪[个里天款种]|能不能|有没有|多久|几天|最晚|可否"
)
_BUSINESS = re.compile(
    r"发货|快递|物流|退货|退款|换货|破损|漏发|发错|价|优惠|折扣|券|满减|尺码|尺寸|"
    r"库存|[有没无缺]货|现货|[换改]码|退吗|换吗|包邮|下单|订单|付款|支付|拍下|赠|"
    r"质量|坏了|色差|材质|面料|颜色|成分|口味|荧光|厘米|cm|毫升|地址|单号|保修|发票"
    r"|(?<![a-z0-9])(?:[smlx]{1,4}|\d{1,3})码", re.IGNORECASE
)
_SHORT_ANSWER = re.compile(
    r"^(有货|没货|缺货|现货|包邮|不包邮|能退|可退|能换|可换|不能退|不能换|支持|不支持|有|没有|能|不能|可以|不可以|行|不行)"
    r"[。！!~\s]*$"
)
_HOLDING_REPLY = re.compile(r"^(?:亲[，,\s]*)?(?:请)?(?:稍等|等一下|我(?:先|去)?(?:查|看)一下|帮您核实)[。！!~\s]*$")
_NOISE = re.compile(r"^(?:[\W_]+|\[[^\]\n]+\]|@[^\s]+|[哈嘿呵嘻]{2,})$")
_ADDRESS = re.compile(
    r"(?P<prefix>(?:请)?(?:寄到|送到|发到|送往|发往|改寄到|退回到)\s*)?"
    r"(?:[\u4e00-\u9fff]{2,}(?:省|自治区|市|区|县|旗|镇|乡|街道)[^\n，,。；;！？!?]{0,80}"
    r"(?:[路街巷弄道号栋幢楼室村]|小区|公寓|单元))"
    r"[^\n，,。；;！？!?]*"
)
_ADDRESS_FIELD = re.compile(
    r"((?:收货地址|送货地址|配送地址|详细地址|收件地址|退货地址|地址)[：:][ \t]*)"
    r"(?![ \t【]|怎么|如何|哪里|可以|能否)[^\n，,。；;！？!?]+"
)
_PRIVATE_PATTERNS = (
    ("身份证号", r"(?<!\d)\d{17}[\dXx](?!\d)"),
    ("手机号", r"(?<!\d)(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)"),
    ("银行卡号", r"(?<!\d)\d(?:[ -]?\d){15,18}(?!\d)"),
    ("邮箱", r"[\w.+-]+@[\w.-]+\.[a-z]{2,}"),
    ("IP地址", r"\b\d{1,3}(?:\.\d{1,3}){3}\b"),
    ("API密钥", r"\b(?:sk-|ak-|api[_-]?key)[a-z0-9_-]{20,}\b"),
)
_PRIVATE_FIELD = re.compile(
    r"(?P<label>收件人|联系人|微信号|微信ID|密码|pwd|password|验证码|订单号|快递单号|物流单号|运单号)"
    r"(?:[：:]\s*|[ \t]+)(?P<value>[^\s，,。；;！？!?【】]+)", re.IGNORECASE
)
_CLARIFICATION = re.compile(r"(?:请问|您|你)?(?:要|想要|需要|选|买|拍|是|方便告知)(?:.{0,20})(?:吗|么|哪.{0,8}|[？?])$")


@dataclass(frozen=True)
class CleanVerdict:
    useful: bool
    reason: str
    category: str
    score: float


def mask_chat_privacy(content: str) -> str:
    """只遮盖规则识别到的字段，保留查询、物流等业务上下文。"""
    content = _ADDRESS_FIELD.sub(r"\1【地址】", content)
    content = _ADDRESS.sub(lambda m: (m["prefix"] or "") + "【地址】", content)
    content = _PRIVATE_FIELD.sub(lambda m: f"{m['label']}：【已隐藏】", content)
    for label, pattern in _PRIVATE_PATTERNS:
        content = re.sub(pattern, f"【{label}】", content, flags=re.IGNORECASE)
    return content


def is_acknowledgement(content: str) -> bool:
    return bool(_ACK.fullmatch(content.strip()))


def _bare_text(content: str) -> str:
    return re.sub(r"【[^】]+】", "", content).strip(" \t\n，,。；;：:！？!?")


def has_business_intent(content: str) -> bool:
    text = _bare_text(content)
    return bool(text and not is_acknowledgement(text) and (_BUSINESS.search(text) or _QUESTION.search(content)))


def prepare_chat_message(content: str, msg_type: int) -> tuple[str, ContentCategory]:
    """保留业务短句和候选应答，后者由整段对话决定去留。"""
    content = content.strip()
    if msg_type == 10000 or content.startswith(("<?xml", "<msg>")):
        return "", ContentCategory.SYSTEM
    if msg_type != 1:
        return "", ContentCategory.MEDIA
    if not content or _NOISE.fullmatch(content):
        return "", ContentCategory.SHORT
    clean = mask_chat_privacy(content)
    if any(kw in clean for kw in DataFilter.SPAM_KEYWORDS) and not _BUSINESS.search(clean):
        return "", ContentCategory.SPAM
    if is_acknowledgement(clean) or _SHORT_ANSWER.fullmatch(clean):
        return clean, ContentCategory.CHITCHAT
    if not _bare_text(clean):
        return "", ContentCategory.SENSITIVE
    # 不再单凭字数丢掉短句，短句是否有意义由对话上下文判断。
    return clean, ContentCategory.VALUABLE


def extract_ordered_qa(turns: list) -> tuple[str | None, str | None]:
    question = None
    for turn in turns:
        lines = [line.strip() for line in str(turn.get("content") or "").splitlines() if line.strip()]
        if turn.get("role") == "user":
            text = "\n".join(line for line in lines if not is_acknowledgement(line))
            if has_business_intent(text):
                question = text
            elif text:
                question = None
        elif turn.get("role") == "assistant" and question:
            answer = "\n".join(
                line for line in lines if _SHORT_ANSWER.fullmatch(line) or (
                    not is_acknowledgement(line) and not _HOLDING_REPLY.fullmatch(line)
                    and not _CLARIFICATION.fullmatch(line)
                    and not line.endswith(("?", "？")) and bool(_bare_text(line))
                )
            )
            if answer:
                return question, answer
    return None, None


def _text_of(turns: list, role: str) -> str:
    return "\n".join(
        line for turn in turns if turn.get("role") == role
        for line in str(turn.get("content") or "").splitlines()
        if _bare_text(line)
    )


def _scene(user: str, agent: str) -> str:
    text = f"{user}\n{agent}"
    if re.search(r"太贵|便宜点|再看看|考虑一下|别家|不放心", text):
        return "objection"
    if re.search(r"拍下|下单|改价|付款|链接|购物车", user):
        return "closing"
    if re.search(r"退货|退款|换货|破损|质量|漏发|发错|坏了|差评|投诉", text):
        return "followup"
    if re.search(r"快递|物流|发货|到货|运费|包邮|地址|单号", text):
        return "followup"
    if re.search(r"优惠|折扣|券|满减|赠品|活动", text):
        return "sales"
    if re.search(r"尺码|尺寸|多大|多长|材质|成分|口味|有货|颜色|荧光|克|厘米|cm|毫升|均匀|个头", text):
        return "course"
    return "qa"


def assess_turns(turns: list) -> CleanVerdict:
    user = _text_of(turns, "user")
    agent = _text_of(turns, "assistant")
    if not user or not agent:
        return CleanVerdict(False, "incomplete", "junk", 1.0)
    if all(is_acknowledgement(line) for line in user.splitlines()):
        return CleanVerdict(False, "acknowledgement", "junk", 1.0)
    question, answer = extract_ordered_qa(turns)
    if not (question and answer):
        if has_business_intent(user):
            return CleanVerdict(True, "needs_review", _scene(user, agent), 5.0)
        return CleanVerdict(False, "no_intent", "junk", 1.0)
    score = 7.0
    if _QUESTION.search(question):
        score += 1.0
    if re.search(r"\d", answer):
        score += 1.0
    return CleanVerdict(True, "ok", _scene(user, agent), min(score, 9.0))
