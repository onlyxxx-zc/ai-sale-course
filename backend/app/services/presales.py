import re
import unicodedata
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator


Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Long = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
Sku = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")]


class PresalesModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Intent(StrEnum):
    COMPARE = "compare"
    FIT = "fit"
    SPEC = "spec"
    PRICE = "price"
    PROMOTION = "promotion"
    STOCK = "stock"
    DISPATCH = "dispatch"
    DELIVERY = "delivery"
    SHIPPING_FEE = "shipping_fee"
    PAYMENT = "payment"
    PURCHASE_POLICY = "purchase_policy"
    AFTER_SALES = "after_sales"


class FactKind(StrEnum):
    FIT = "fit"
    SPEC = "spec"
    PRICE = "price"
    PROMOTION = "promotion"
    STOCK = "stock"
    DISPATCH = "dispatch"
    DELIVERY = "delivery"
    SHIPPING_FEE = "shipping_fee"
    PAYMENT = "payment"
    AFTER_SALES_POLICY = "after_sales_policy"


class Resolution(StrEnum):
    READY = "ready"
    CLARIFY = "needs_clarification"
    VERIFY = "needs_verification"
    AFTER_SALES = "route_after_sales"
    NO_REPLY = "no_reply_needed"


class OrderContext(StrEnum):
    UNKNOWN = "unknown"
    EXISTING_ORDER = "existing_order"


class Outcome(StrEnum):
    ACCEPTED = "accepted"
    EDITED = "edited"
    SKIPPED = "skipped"
    INCORRECT = "incorrect"


VOLATILE = {FactKind.PRICE, FactKind.PROMOTION, FactKind.STOCK, FactKind.DISPATCH, FactKind.DELIVERY, FactKind.SHIPPING_FEE}
VARIANT_TERMS = re.compile(
    r"(?:加大|特大|[浅深藏粉玫酒淡天墨]?[红蓝黄绿紫粉橙黑白灰棕米金银])色|"
    r"(?:[0-9]{1,3}(?:\.5)?|[x]{0,3}[sml]|加大|大|中|小)\s*(?:码|号)|(?<![a-z])(?:xxxl|xxl|xl|xs)(?![a-z])",
    re.IGNORECASE,
)


def _normalized(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).casefold()


def _variant_key(variant: str | None) -> tuple[str, ...]:
    if variant is None:
        return ()
    text = unicodedata.normalize("NFKC", variant)
    parts = [_normalized(m.group()) for m in VARIANT_TERMS.finditer(text)]
    if not parts or len(parts) != len(set(parts)) or re.sub(r"[\s+/,、]", "", VARIANT_TERMS.sub("", text)):
        raise ValueError("库存 variant 请填写具体颜色或尺码，例如：红色 / 38码")
    return tuple(sorted(parts))


class Fact(PresalesModel):
    kind: FactKind
    label: Short
    value: Long
    source: Short
    conditions: Short | None = None
    variant: Short | None = None
    applies_to_combined_orders: bool = False
    valid_from: AwareDatetime | None = None
    valid_until: AwareDatetime | None = None

    @model_validator(mode="after")
    def check_validity(self) -> Self:
        if self.kind in VOLATILE and self.valid_until is None:
            raise ValueError("价格、活动、库存、运费和物流时效必须有失效时间")
        if self.variant and self.kind != FactKind.STOCK:
            raise ValueError("variant 仅用于库存资料")
        _variant_key(self.variant)
        if self.applies_to_combined_orders and self.kind != FactKind.SHIPPING_FEE:
            raise ValueError("仅运费资料可标为适用合单")
        if self.valid_from and self.valid_until and self.valid_from >= self.valid_until:
            raise ValueError("生效时间必须早于失效时间")
        return self

    def is_current(self, now: datetime) -> bool:
        return (self.valid_from is None or self.valid_from <= now) and (
            self.valid_until is None or now < self.valid_until
        )


def _check_unique_facts(facts: list[Fact]) -> None:
    scopes = [(f.kind, _variant_key(f.variant), f.applies_to_combined_orders) for f in facts]
    pairs = {(scope, _normalized(fact.label)) for scope, fact in zip(scopes, facts)}
    if len(pairs) != len(facts):
        raise ValueError("同一范围内，同类型的资料标签不能重复")
    dynamic = [scope for scope in scopes if scope[0] in VOLATILE]
    if len(set(dynamic)) != len(dynamic):
        raise ValueError("同一类动态资料在同一范围只允许一条，请写明适用条件")


class Product(PresalesModel):
    sku: Sku
    name: Short
    facts: list[Fact] = Field(min_length=1, max_length=32)

    @model_validator(mode="after")
    def check_facts(self) -> Self:
        _check_unique_facts(self.facts)
        return self


class Catalog(PresalesModel):
    shop_name: Short
    products: list[Product] = Field(min_length=1, max_length=100)
    policies: list[Fact] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def check_catalog(self) -> Self:
        if len({p.sku for p in self.products}) != len(self.products):
            raise ValueError("SKU 不能重复")
        if any(f.kind not in {FactKind.AFTER_SALES_POLICY, FactKind.PAYMENT, FactKind.SHIPPING_FEE} for f in self.policies):
            raise ValueError("店铺 policies 仅接受售后、支付和运费资料")
        _check_unique_facts(self.policies)
        return self


class ProductSelection(PresalesModel):
    skus: list[Sku] = Field(default_factory=list, max_length=2)

    @field_validator("skus")
    @classmethod
    def check_skus(cls, skus: list[str]) -> list[str]:
        if len(set(skus)) != len(skus):
            raise ValueError("同款商品不应重复选择")
        return skus


class DraftRequest(ProductSelection):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
    target_sku: Sku | None = None
    intents: list[Intent] = Field(default_factory=list, max_length=len(Intent))
    order_context: OrderContext = OrderContext.UNKNOWN

    @model_validator(mode="after")
    def check_target(self) -> Self:
        if self.target_sku is not None and self.target_sku not in self.skus:
            raise ValueError("target_sku 必须是所选商品之一")
        return self


class Evidence(Fact):
    sku: Sku | None = None


class Suggestion(PresalesModel):
    intents: list[Intent]
    resolution: Resolution
    reply: str
    next_actions: list[str]
    evidence: list[Evidence]
    missing: list[str]


class UnknownSku(ValueError):
    pass


INTENT_TERMS = {
    Intent.COMPARE: r"区别|差别|差异|差在哪|差多少|相差|对比|哪个好|哪款好|有啥不同|(?<!图片)(?<!照片)(?<!实物)一样吗",
    Intent.FIT: r"适合|推荐|怎么选|哪款好|通勤|出差|送礼|用途|怎么挑",
    Intent.SPEC: r"规格|容量|尺寸|大小|重量|多重|材质|颜色|功能|兼容|参数|配置|多大",
    Intent.PRICE: r"多少钱|多少元|几块钱|价格|售价|贵不贵|太贵|便宜|到手价|报价|预算",
    Intent.PROMOTION: r"优惠|折扣|打折|活动|满减|券|赠品|(?:送|赠).{0,5}(?:礼品|礼物)|第二件.{0,5}(?:减|折)",
    Intent.STOCK: r"库存|有货|现货|缺货|还有[^。？?，,]{0,12}(?:吗|么)|补货|还有没有",
    Intent.DISPATCH: r"发货|能发|几天发|什么时候发|多久发|出库|发出",
    Intent.DELIVERY: r"几天到|能到|到货|哪天到|什么时候到|送到|多久到|物流时效|签收",
    Intent.SHIPPING_FEE: r"运费|邮费|包邮|邮资",
    Intent.PAYMENT: r"支付|付款方式|支付宝|银行卡|花呗|分期|货到付款",
}

FACT_GUIDANCE = {
    Intent.PRICE: (FactKind.PRICE, "当前售价"),
    Intent.PROMOTION: (FactKind.PROMOTION, "优惠及适用条件"),
    Intent.STOCK: (FactKind.STOCK, "当前库存"),
    Intent.DISPATCH: (FactKind.DISPATCH, "发货时间"),
    Intent.DELIVERY: (FactKind.DELIVERY, "到货时间"),
    Intent.SHIPPING_FEE: (FactKind.SHIPPING_FEE, "运费和适用条件"),
    Intent.PAYMENT: (FactKind.PAYMENT, "可用的支付方式"),
    Intent.PURCHASE_POLICY: (FactKind.AFTER_SALES_POLICY, "适用的售后政策"),
    Intent.SPEC: (FactKind.SPEC, "商品规格"),
    Intent.FIT: (FactKind.FIT, "适用场景"),
}

RETURN_TERMS = r"退货|退换|换货|能退吗|怎么退|[七7]天无理由"
WARRANTY_TERMS = r"保修|质保|维修"
ORDER_TERMS = (
    r"已(?:经)?(?:下单|付款|拍了|收到|发货)|我(?:的|这个|这笔)订单|订单(?:号|进度|状态|怎么|什么时候)|"
    r"我(?:刚|昨天|前天)(?:已经)?(?:买|拍|付|下单|申请)|查物流|物流到哪|物流状态|催单|催发|"
    r"(?:货|快递|包裹|商品)怎么还没(?:到|发)|取消订单|退款|支付失败|付款失败|投诉|坏了|破损|瑕疵|裂痕|收到(?:的|货|了)"
)
PACKAGE_TERMS = r"盒装|袋装|瓶装|罐装|礼盒|包装"
FEATURE_TERMS = r"支持|具备|有没有.{0,7}功能"
ACK_TERMS = r"(?:好(?:的|滴|哒|吧)?|嗯+|行|可以|收到|知道了|谢谢|感谢|我再看看|了解了|明白了)+[哦啊哈呢呀吧]*"


def _policy_matches(fact: Fact, question: str) -> bool:
    label = _normalized(fact.label)
    if re.search(WARRANTY_TERMS, question):
        return bool(re.search(WARRANTY_TERMS, label))
    if "换货" in question and not re.search(r"退货|能退吗|[七7]天无理由", question):
        return bool(re.search(r"换货|退换", label))
    if re.search(RETURN_TERMS, question):
        return bool(re.search(RETURN_TERMS, label))
    return bool(re.search(r"售后|退换|保修|质保", label))


def _classify(request: DraftRequest) -> tuple[list[Intent], set[str], set[str], bool]:
    text = unicodedata.normalize("NFKC", request.question)
    variants = {_normalized(match.group()) for match in VARIANT_TERMS.finditer(text)}
    specs: set[str] = set()
    intents = set(request.intents)
    if request.order_context == OrderContext.EXISTING_ORDER or Intent.AFTER_SALES in intents or re.search(ORDER_TERMS, text):
        return [Intent.AFTER_SALES], specs, variants, False
    for clause in re.split(r"[，,。！？!?；;]+", text):
        purchase_policy = re.search(rf"{RETURN_TERMS}|{WARRANTY_TERMS}|售后", clause)
        promotion = re.search(INTENT_TERMS[Intent.PROMOTION], clause)
        stock = re.search(INTENT_TERMS[Intent.STOCK], clause)
        for intent, terms in INTENT_TERMS.items():
            if not re.search(terms, clause):
                continue
            if intent == Intent.PRICE and (promotion and not re.search(r"原价|标价|售价", clause)
                                          or re.search(r"(?:运费|邮费|邮资).{0,5}(?:多少|几块)", clause)):
                continue
            if intent == Intent.STOCK and promotion and not re.search(r"库存|有货|现货|缺货|补货", clause):
                continue
            if intent == Intent.PAYMENT and re.search(r"付款.{0,8}(?:发货|发出|到账后)", clause):
                continue
            intents.add(intent)
        clause_variants = [_normalized(m.group()) for m in VARIANT_TERMS.finditer(clause)]
        clause_specs = {label for label, terms in SPEC_TERMS.items() if re.search(terms, clause)}
        if clause_variants and not stock:
            clause_specs.update("颜色" if variant.endswith("色") else "尺码" for variant in clause_variants)
        if re.search(PACKAGE_TERMS, clause):
            clause_specs.add("包装")
        if not purchase_policy and not clause_specs and re.search(FEATURE_TERMS, clause):
            if not re.search(r"支付|付款|分期|发货|包邮|现货", clause):
                clause_specs.add("功能")
        if purchase_policy:
            intents.add(Intent.PURCHASE_POLICY)
        specs.update(clause_specs)
    if specs:
        intents.add(Intent.SPEC)
    acknowledgement = not intents and bool(re.fullmatch(ACK_TERMS, re.sub(r"[\s，,。！!；;]+", "", text)))
    return [intent for intent in Intent if intent in intents], specs, variants, acknowledgement

SPEC_TERMS = {
    "容量": r"容量|毫升|多少升",
    "重量": r"重量|多重|多少克|多少斤",
    "尺寸": r"尺寸|大小|多大|长宽",
    "材质": r"材质|材料|什么做的",
    "颜色": r"颜色|色号",
    "兼容": r"兼容|适配",
}


def _compares_specs(question: str, intents: list[Intent]) -> bool:
    if Intent.COMPARE not in intents:
        return False
    if Intent.SPEC in intents or Intent.PRICE not in intents:
        return True
    return any(re.search(INTENT_TERMS[Intent.COMPARE], clause) and not re.search(INTENT_TERMS[Intent.PRICE], clause)
               for clause in re.split(r"[，,。！？!?；;]+", question))


def _fact_text(fact: Fact) -> str:
    return fact.value if fact.conditions is None else f"{fact.value}（适用条件：{fact.conditions}）"


def _matches_spec(fact: Fact, spec: str, question: str) -> bool:
    fields = fact.label + fact.value
    if spec == "包装":
        forms = set(re.findall(PACKAGE_TERMS, question)) - {"包装"}
        return any(form in fields for form in forms) if forms else "包装" in fact.label
    if spec == "功能":
        target = re.search(r"(?:支持|具备)\s*([^?？。！!，,;；]{1,18}?)(?:吗|么|$)", question)
        if target:
            return _normalized(target[1]) in _normalized(fields)
    return spec in fact.label


def suggest(catalog: Catalog, request: DraftRequest, now: datetime) -> Suggestion:
    products = {product.sku: product for product in catalog.products}
    unknown = [sku for sku in request.skus if sku not in products]
    if unknown:
        raise UnknownSku(", ".join(unknown))
    selected = [products[sku] for sku in request.skus]
    intents, requested_specs, variants, acknowledgement = _classify(request)
    question = unicodedata.normalize("NFKC", request.question)

    if acknowledgement:
        return Suggestion(intents=[], resolution=Resolution.NO_REPLY, reply="",
                          next_actions=["客户已确认或表示再考虑，按需跟进。"], evidence=[], missing=[])

    if Intent.AFTER_SALES in intents:
        policies = [Evidence(**f.model_dump()) for f in catalog.policies if f.is_current(now)
                    and f.kind == FactKind.AFTER_SALES_POLICY and re.search(rf"{RETURN_TERMS}|{WARRANTY_TERMS}", question)
                    and _policy_matches(f, question)]
        return Suggestion(
            intents=intents, resolution=Resolution.AFTER_SALES,
            reply="我先确认一下具体情况，再帮您核对适用的售后规则和处理方式。",
            next_actions=["已有订单时，在订单系统核实订单状态和适用政策，再转售后处理。购买前询问政策时，先确认商品和适用范围。"],
            evidence=policies, missing=[],
        )

    lines: list[str] = []
    actions: list[str] = []
    evidence: list[Evidence] = []
    missing: list[str] = []
    states: set[Resolution] = set()

    def current(product: Product, kind: FactKind) -> list[Fact]:
        return [f for f in product.facts if f.kind == kind and f.is_current(now)]

    def cite(product: Product | None, fact: Fact) -> None:
        entry = Evidence(**fact.model_dump(), sku=product.sku if product else None)
        if entry not in evidence:
            evidence.append(entry)

    def require(state: Resolution, reason: str, action: str) -> None:
        states.add(state)
        missing.append(reason)
        if action not in actions:
            actions.append(action)

    compare_specs = _compares_specs(question, intents)
    if Intent.COMPARE in intents:
        if len(selected) != 2:
            require(Resolution.CLARIFY, "对比需要两款商品", "请确认客户想比较的两款商品。")
            lines.append("您想对比哪两款？可以发一下商品名称或链接。")
        elif compare_specs:
            left, right = selected
            right_specs = {_normalized(fact.label): fact for fact in current(right, FactKind.SPEC)}
            comparisons = [(f, right_specs[_normalized(f.label)]) for f in current(left, FactKind.SPEC)
                           if _normalized(f.label) in right_specs
                           and (not requested_specs or any(spec in f.label for spec in requested_specs))]
            comparisons.sort(key=lambda pair: _fact_text(pair[0]) == _fact_text(pair[1]))
            for a, b in comparisons[:3]:
                lines.append(f"{a.label}：{left.name}是{_fact_text(a)}，{right.name}是{_fact_text(b)}。")
                cite(left, a)
                cite(right, b)
            if not comparisons:
                require(Resolution.VERIFY, "两款商品缺少可直接对照的规格资料", "核对两款商品的同项规格后再比较。")

    for intent, (kind, label) in FACT_GUIDANCE.items():
        if intent not in intents:
            continue
        if (kind == FactKind.SPEC and compare_specs) or (kind == FactKind.PRICE and Intent.COMPARE in intents):
            targets = selected
        else:
            targets = [products[request.target_sku]] if request.target_sku else selected
        if kind in {FactKind.PAYMENT, FactKind.SHIPPING_FEE, FactKind.AFTER_SALES_POLICY}:
            scoped = [(p, f) for p in targets for f in current(p, kind)]
            general = [(None, f) for f in catalog.policies if f.kind == kind and f.is_current(now)]
            if kind == FactKind.AFTER_SALES_POLICY:
                scoped = [(p, f) for p, f in scoped if _policy_matches(f, question)]
                general = [(p, f) for p, f in general if _policy_matches(f, question)]
            if kind == FactKind.SHIPPING_FEE:
                combined = len(targets) > 1 or bool(re.search(r"一起|合单|混买|凑单", question))
                scoped = [] if combined else [(p, f) for p, f in scoped if not f.applies_to_combined_orders]
                general = [(p, f) for p, f in general if f.applies_to_combined_orders == combined]
            if not (scoped or general):
                require(Resolution.VERIFY, f"缺少有效的{label}资料", f"核实{label}后再回复。")
            for product, fact in (scoped or general)[:3]:
                lines.append(f"{product.name + '的' if product else ''}{fact.label}：{_fact_text(fact)}。")
                cite(product, fact)
            continue
        if not targets or (kind in {FactKind.DISPATCH, FactKind.DELIVERY, FactKind.STOCK} and len(targets) > 1):
            require(Resolution.CLARIFY, f"{label}需要明确商品", "请确认客户具体问的是哪款商品。")
            continue
        for product in targets:
            facts = current(product, kind)
            if kind == FactKind.STOCK:
                facts = [fact for fact in facts if set(_variant_key(fact.variant)) == variants
                         and not (len(variants) > 1 and re.search(r"或|还是|分别|各有", question))]
            if kind == FactKind.SPEC and requested_specs:
                for spec in sorted(requested_specs):
                    matches = [fact for fact in facts if _matches_spec(fact, spec, question)]
                    if not matches:
                        require(Resolution.VERIFY, f"{product.name}缺少{spec}资料", f"核实{product.name}的{spec}后再回复。")
                    for fact in matches[:2]:
                        if not any(e.sku == product.sku and e.kind == kind and e.label == fact.label for e in evidence):
                            lines.append(f"{product.name}的{fact.label}：{_fact_text(fact)}。")
                            cite(product, fact)
                continue
            if kind == FactKind.SPEC and Intent.COMPARE in intents and any(e.sku == product.sku and e.kind == kind for e in evidence):
                continue
            if not facts:
                require(Resolution.VERIFY, f"{product.name}缺少有效的{label}资料", f"核实{product.name}的{label}后再回复。")
                continue
            for fact in facts[:3]:
                scope = f"（{fact.variant}）" if fact.variant else ""
                lines.append(f"{product.name}{scope}的{fact.label}：{_fact_text(fact)}。")
                cite(product, fact)

    if not intents:
        require(Resolution.CLARIFY, "需要明确客户关注点", "结合会话确认客户是想选款、问价格，还是关注发货。")
        lines.append("您主要想了解哪方面？我可以帮您具体看一下。")
    elif Resolution.CLARIFY in states and not any(line.endswith("？") or "名称或链接" in line for line in lines):
        lines.append("您问的是哪一款呢？我确认下具体商品再帮您看。")
    if Resolution.VERIFY in states:
        lines.append("还没确认的信息，我先核实一下再回复您。")
    if not actions:
        if Intent.COMPARE in intents or Intent.FIT in intents:
            actions.append("确认客户的用途和最在意的差异，再帮客户选款。")
        elif Intent.PRICE in intents or Intent.PROMOTION in intents:
            actions.append("确认客户所选规格及活动适用条件，再给购买建议。")
        else:
            actions.append("确认这是否解决客户的顾虑，再决定是否继续推荐。")
    resolution = next((s for s in (Resolution.VERIFY, Resolution.CLARIFY) if s in states), Resolution.READY)
    return Suggestion(intents=intents, resolution=resolution, reply="\n".join(lines),
                      next_actions=actions, evidence=evidence, missing=missing)
