# -*- coding: utf-8 -*-
"""
LLM 驱动的电商销售训练数据批量生成服务
覆盖 7 大电商核心沟通分类（推荐促成/商品咨询/异议处理/催付成交/售后跟进/使用问答/商品说明），
支持按目标数量精确抽样与多线程并发生成。
"""
import json
import re
import random
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import List, Dict, Optional, Tuple
from dataclasses import dataclass, field

from app.config import get_settings

settings = get_settings()


# ==================== 电商场景模板定义（7 大分类 × 5 场景 = 35 场景） ====================

SCENARIO_TEMPLATES = [
    # ===== sales: 推荐促成 (5 场景) =====
    {
        "category": "sales",
        "title": "直播间进店挑款推荐",
        "user_persona": "刚从抖音直播间点进店铺，预算 100-200 元，想挑一件百搭夏季重磅纯棉 T 恤",
        "user_opening": "刚在直播间看到你们家纯棉T恤\n平时穿宽松一点的 哪款比较显瘦不透肉",
        "key_topics": ["询问身高体重与穿着偏好", "推荐260g新疆长绒棉版型", "引导领券加购"],
    },
    {
        "category": "sales",
        "title": "送礼场景搭配推荐",
        "user_persona": "准备给男朋友买生日礼物，预算 300 元左右，看中磁吸充电宝或降噪耳机",
        "user_opening": "想给对象挑个生日礼物 预算三百左右\n你们店里哪款3C配件送人拿得出手",
        "key_topics": ["确认对方手机型号与日常通勤场景", "推荐礼盒装磁吸快充套装", "承诺代写贺卡与顺丰加急"],
    },
    {
        "category": "sales",
        "title": "老客复购组合推荐",
        "user_persona": "上个月买过基础款白 T 的回头客，觉得版型不错想再添两件换季衣服",
        "user_opening": "上次买的白T洗了好几次都没变形\n这次想再带两件 你们有啥新款推荐没",
        "key_topics": ["肯定老客眼光并查历史尺码", "推荐同面料新配色与两件折上折", "推送老客专属满减券"],
    },
    {
        "category": "sales",
        "title": "按肤质推荐护肤套装",
        "user_persona": "混油皮偶尔爆痘，想入手一套清爽不闷痘的水乳或洁面组合",
        "user_opening": "我是混油皮 T区爱出油两颊又干\n你们家哪套水乳比较适合 不想踩雷",
        "key_topics": ["了解当前护肤习惯与季节需求", "推荐氨基酸洁面+控油修护精华水组合", "附赠小样试用装降低决策门槛"],
    },
    {
        "category": "sales",
        "title": "居家收纳/小家电选型推荐",
        "user_persona": "租房党桌面空间小，想买一款静音桌面风扇或除湿器放卧室",
        "user_opening": "卧室大概15平 晚上睡觉怕吵\n桌面那款静音风扇风力够吗 还是选大号好",
        "key_topics": ["对比标准款与升级无刷静音款分贝值", "结合15平房间给出明确选型建议", "强调7天免费试用与质保"],
    },

    # ===== course: 商品咨询 (5 场景) =====
    {
        "category": "course",
        "title": "服饰面料克重与透不透咨询",
        "user_persona": "对白色上衣透肉问题很介意，想详细了解布料克重、支数和领口做工",
        "user_opening": "这款白色T恤单穿会透内衣吗\n具体是多少克重的 纯棉的还是混纺",
        "key_topics": ["说明260g双纱精梳棉不透肉", "强调双针螺纹领口耐洗不变形", "对比普通180g薄款优势"],
    },
    {
        "category": "course",
        "title": "身高体重尺码精准推荐",
        "user_persona": "网购经常买错尺码，报了身高 176 体重 148 斤，犹豫选 L 还是 XL",
        "user_opening": "身高176 体重148斤 肩稍微有点宽\n这款版型偏大还是偏小 拍L还是XL",
        "key_topics": ["结合肩宽与落肩版型给出精准建议", "说明合身选L宽松选XL", "附带运费险免费换码保障"],
    },
    {
        "category": "course",
        "title": "现货发货时效与快递咨询",
        "user_persona": "后天要出差，急需确认今天下单什么时候发货、走什么快递、多久到杭州",
        "user_opening": "我现在拍的话今天能发吗\n发什么快递 后天晚上要出差 寄杭州来得及不",
        "key_topics": ["确认16点前现货当天发出", "说明浙江仓发中通/顺丰次日达", "可备注加急优先出库"],
    },
    {
        "category": "course",
        "title": "3C配件协议与机型兼容咨询",
        "user_persona": "使用 iPhone 15 Pro 和华为手机，想确认磁吸充电宝支不支持双机快充以及能不能上飞机",
        "user_opening": "这个磁吸充电宝苹果15和华为都能快充吗\n10000毫安的过安检能带上飞机吧",
        "key_topics": ["说明15W磁吸+22.5W有线PD/SCP快充", "确认37Wh符合民航登机标准", "介绍带壳磁吸兼容性"],
    },
    {
        "category": "course",
        "title": "商品正品溯源与保质期咨询",
        "user_persona": "第一次在店铺买护肤/食品类目，关心是不是最新批次、有没有防伪查询和质检报告",
        "user_opening": "这款精华是今年新日期的吗\n保质期到什么时候 支持扫码查防伪不",
        "key_topics": ["给出最新生产批次与3年保质期", "说明瓶身独立防伪码与官方授权", "支持开箱验货与假一赔十"],
    },

    # ===== objection: 异议处理 (5 场景) =====
    {
        "category": "objection",
        "title": "对比低价竞品嫌价格偏贵",
        "user_persona": "看到别家类似款式只卖 59 元，觉得本店 99 元偏贵，要求降价",
        "user_opening": "别家同款才卖59 你们怎么卖99啊\n这也太贵了吧 能不能便宜点",
        "key_topics": ["先肯定比价再问对比款克重工艺", "用260g新疆长绒棉与质保立住价值", "叠加店铺券与运费险降低门槛"],
    },
    {
        "category": "objection",
        "title": "担心洗后缩水起球褪色",
        "user_persona": "之前在网上买过纯棉衣服洗两次就缩水领口变荷叶边，有明显顾虑",
        "user_opening": "纯棉的我最怕洗两次就缩水起球了\n上次在别家买的穿一礼拜领口就松了",
        "key_topics": ["说明出厂预缩水工艺与抗起球测试", "告知40度以下反面机洗不缩水", "承诺30天内异常起球免费换新"],
    },
    {
        "category": "objection",
        "title": "下单前犹豫「我再看看」",
        "user_persona": "已经看中款式也问清了尺码，但临门一脚习惯性犹豫想再逛逛对比",
        "user_opening": "行 情况我大概了解了\n我先收藏着再对比看看吧",
        "key_topics": ["不强推先给轻松台阶", "提醒今晚满减券与热销码库存紧张", "用7天无理由+运费险打消后顾之忧"],
    },
    {
        "category": "objection",
        "title": "担心尺码不合身退换麻烦",
        "user_persona": "身形介于两个尺码之间，怕买回来不合适退货还要自己掏运费",
        "user_opening": "我最怕买回来不合适 退货寄快递好麻烦\n运费还得自己贴吧",
        "key_topics": ["强调每单免费送运费险上门取件", "支持极速换码先发新码", "可一次拍两码试穿留合适的"],
    },
    {
        "category": "objection",
        "title": "担心图片有色差与实物不符",
        "user_persona": "担心主图滤镜太重，买到手颜色暗沉或质感显廉价",
        "user_opening": "你们详情页图不会P太狠了吧\n雾霾蓝实物到底啥颜色 怕到手发灰显黑",
        "key_topics": ["坦诚说明自然光下实拍色泽", "主动发无滤镜手机实拍参考与买家秀", "说明不满意签收7天免费退"],
    },

    # ===== closing: 催付成交 (5 场景) =====
    {
        "category": "closing",
        "title": "领限时优惠券临门促单",
        "user_persona": "商品已加购物车但未付款，对价格还有最后一点期待",
        "user_opening": "已经加购物车了 还有没有隐藏优惠券啊\n有券我现在就拍",
        "key_topics": ["立刻发送专属满99减20券", "算清到手价并提醒今晚24点失效", "引导立即结算锁定当天发货"],
    },
    {
        "category": "closing",
        "title": "满额凑单加赠提升客单价",
        "user_persona": "打算只买一件 129 元商品，离满 199 减 30 还差 70 元",
        "user_opening": "我就买这一件 129 直接拍就行了吧",
        "key_topics": ["提示凑一件79元高回购单品满199减30", "算清差价相当于半价带走第二件", "还多送实用收纳袋"],
    },
    {
        "category": "closing",
        "title": "老客专属回购福利锁单",
        "user_persona": "回访老客户看到大促活动回来询问老客有没有额外福利",
        "user_opening": "老顾客回来再买两套\n这次活动能多送点赠品不",
        "key_topics": ["感谢老客信任直接升级VIP礼遇", "叠加老客券并备注加赠便携小样/替换装", "发快捷下单入口"],
    },
    {
        "category": "closing",
        "title": "比价回流客户快速闭环",
        "user_persona": "对比了三家店铺后觉得这家售后和质感更靠谱，回来准备下单",
        "user_opening": "逛了一圈还是觉得你们家评价实在\n就拍黑色XL吧 链接再发我一下",
        "key_topics": ["发对应SKU直达链接", "核对颜色尺码与运费险生效", "承诺拍下立刻打单优先发出"],
    },
    {
        "category": "closing",
        "title": "未付款订单温和催付提醒",
        "user_persona": "拍下订单 20 分钟未付款，可能忙忘了或还在确认收货地址",
        "user_opening": "刚在开会没顾上付 这单锁库存多久啊\n另外我地址填错了个门牌号能改吗",
        "key_topics": ["告知未付款保留30分钟库存", "提醒付款后立刻帮忙免费改地址", "确认修改信息并优先安排发货"],
    },

    # ===== followup: 售后跟进 (5 场景) =====
    {
        "category": "followup",
        "title": "收到后尺码偏小申请换大一码",
        "user_persona": "刚签收衣服试穿感觉肩膀略紧，想把 L 码换成 XL 码",
        "user_opening": "衣服收到了 面料挺厚实的\n就是L码穿着肩膀有点紧 能换XL吗",
        "key_topics": ["确认吊牌完好未下水", "告知有运费险上门取件免费换", "登记XL库存寄出单号后优先发出"],
    },
    {
        "category": "followup",
        "title": "签收发现少发配件/赠品补发",
        "user_persona": "拆箱发现主商品完好，但承诺赠送的收纳袋或数据线漏放了，有点不开心",
        "user_opening": "刚拆开包裹 充电宝在里面\n但说好送的快充线怎么没给我放啊",
        "key_topics": ["第一时间诚恳致歉不推诿", "核对订单无需退货当天安排顺丰/圆通补发", "额外赠送一张无门槛回购券补偿"],
    },
    {
        "category": "followup",
        "title": "活动降价申请价保退差价",
        "user_persona": "三天前刚签收商品，发现今天大促便宜了 15 元，来问能不能补差价",
        "user_opening": "我三天前刚买的今天就降了15块\n你们有价保吗 这差价能退不",
        "key_topics": ["爽快确认支持7天价保", "核对实付金额与当前到手价差额", "指导一键退差或原路秒退到账"],
    },
    {
        "category": "followup",
        "title": "物流停滞两天催件安抚",
        "user_persona": "包裹在中转站两天没更新物流信息，担心丢件影响使用",
        "user_opening": "我这单快递在杭州转运中心卡了两天不动了\n是不是丢件了啊 帮我查一下",
        "key_topics": ["立刻查询单号并联系快递网点加急催派", "同步明确反馈时效（2小时内回电）", "承诺若确认丢件当天重发新件不让客户等"],
    },
    {
        "category": "followup",
        "title": "企业采购/报销开具电子发票",
        "user_persona": "帮公司买了一批办公用品/礼盒，需要开具含税号的公司抬头电子普票",
        "user_opening": "这笔订单公司要报销 能开电子发票吗\n品名可以开办公用品或日用品不",
        "key_topics": ["说明支持电子普票/专票", "收集抬头、税号和接收邮箱", "告知签收后24小时内开好发邮箱"],
    },

    # ===== qa: 使用问答 (5 场景) =====
    {
        "category": "qa",
        "title": "重磅纯棉衣物机洗与烘干指南",
        "user_persona": "刚买的重磅纯棉 T 恤，不确定能不能直接丢洗衣机和烘干机",
        "user_opening": "这件260g纯棉T恤能直接机洗吗\n洗完放烘干机里会不会缩水",
        "key_topics": ["可反面装洗衣袋40度以下机洗", "提醒切勿高温烘干以免棉纤维收缩", "平铺或对折晾晒领口不易拉长"],
    },
    {
        "category": "qa",
        "title": "磁吸充电宝发热与首次使用答疑",
        "user_persona": "刚用无线磁吸充电感觉机身微热，担心电池安不安全或是不是买到次品",
        "user_opening": "刚吸在手机背面充了二十分钟 摸着有点温热\n这正常吗 不会伤手机电池吧",
        "key_topics": ["解释无线感应充电38-42度属正常温升", "说明内置NTC温控芯片过温自动降功率", "建议边玩游戏边充时改用有线更凉快"],
    },
    {
        "category": "qa",
        "title": "蓝牙耳机双设备切换与配对教程",
        "user_persona": "想把降噪耳机同时连电脑和手机，找不到切换入口来问客服",
        "user_opening": "耳机连了手机之后怎么再连笔记本电脑啊\n每次都要重新配对好麻烦",
        "key_topics": ["分步说明双设备连接开启步骤", "告知长按充电盒键3秒白灯闪烁配对第二台", "提醒摘下耳机自动暂停功能"],
    },
    {
        "category": "qa",
        "title": "护肤精华使用顺序与建立耐受",
        "user_persona": "第一次用含烟酰胺/A醇的精华，不确定早晚怎么搭配以及敏感期怎么用",
        "user_opening": "这瓶精华是在爽肤水后面直接涂吗\n我皮肤有点薄 每天晚上都能用不",
        "key_topics": ["说明洁面→爽肤水→精华→乳液顺序", "建议前两周隔天晚上少量建立耐受", "提醒白天做好基础防晒"],
    },
    {
        "category": "qa",
        "title": "保温杯/居家小家电除味与保养",
        "user_persona": "新收到的316不锈钢保温杯想知道第一次怎么清洗、能不能装咖啡碳酸饮料",
        "user_opening": "新保温杯到手直接用开水烫一下就行吗\n平时拿来装冰美式和牛奶会不会串味",
        "key_topics": ["建议中性洗洁精+温水清洗即可", "316内胆耐酸碱可装咖啡但建议当天洗净", "不建议长时间装碳酸饮料或乳制品"],
    },

    # ===== knowledge: 商品说明 (5 场景) =====
    {
        "category": "knowledge",
        "title": "新疆精梳长绒棉与普通纯棉区别",
        "user_persona": "好奇为什么同样写着 100% 纯棉，有的卖 39 有的卖 99，想听懂面料差异",
        "user_opening": "都写着100%纯棉 你们说的精梳长绒棉跟普通纯棉到底差在哪",
        "key_topics": ["科普纤维长度与精梳去短绒工艺", "说明抗起球、透气与垂坠感差异", "结合260g克重解释耐穿度"],
    },
    {
        "category": "knowledge",
        "title": "防晒衣 UPF50+ 与冰丝凉感原理解析",
        "user_persona": "想搞清楚防晒衣洗几次之后防晒值会不会掉、凉感面料是不是智商税",
        "user_opening": "防晒衣写着UPF50+ 洗几次是不是就不防晒了\n凉感面料穿久了还会凉吗",
        "key_topics": ["区分原纱防晒与涂层防晒的耐洗性", "解释凉感系数Q-max与高导热纤维原理", "说明本品原纱工艺水洗50次仍达标"],
    },
    {
        "category": "knowledge",
        "title": "羽绒服绒子含量与蓬松度挑选科普",
        "user_persona": "冬天挑羽绒服看不懂新国标「90%绒子含量」和「充绒量」的区别",
        "user_opening": "详情页写的90%绒子含量和充绒量200g分别是啥意思\n东北零下十度够穿吗",
        "key_topics": ["解释新国标绒子含量代表纯绒比例", "区分充绒量决定总保暖量与蓬松度决定轻盈度", "给出不同地区温度对应的克重建议"],
    },
    {
        "category": "knowledge",
        "title": "3C快充 PD/PPS 协议与电芯安全科普",
        "user_persona": "担心副厂快充头和充电宝充坏手机电池健康度，想了解协议与电芯标准",
        "user_opening": "用第三方快充头和充电宝 会不会把苹果电池健康度充掉得很快",
        "key_topics": ["科普PD/PPS握手协议由手机芯片控流不伤机", "说明国标3C认证与高密度聚合物电芯", "强调涓流保护满电自动断流"],
    },
    {
        "category": "knowledge",
        "title": "护肤品常见成分功效与搭配禁忌",
        "user_persona": "想自己搭配美白提亮和保湿修护产品，来问烟酰胺和维C/酸类能不能叠加",
        "user_opening": "烟酰胺精华可以跟早C晚A一起叠加用吗\n会不会搓泥或者太刺激",
        "key_topics": ["科普早C抗氧化+晚A/烟酰胺温和搭配思路", "提醒高浓度果酸不要与猛药同晚叠涂", "根据耐受度给出精简稳妥配方建议"],
    },
]


# 风格校验禁词列表（避免僵硬的机器人套话及旧业务词汇）
FORBIDDEN_WORDS = [
    "亲亲", "非常感谢您的支持", "感谢您的咨询", "请问有什么可以帮到您",
    "竭诚为您服务", "懂王", "懂小智", "教务老师", "开课", "AI课",
]

# 需要重点防止泄露的旧业务关键词
LEGACY_COURSE_WORDS = [
    "懂王", "懂小智", "剑哥", "教务老师", "报班", "开课", "班级群", "助教", "学完找工作", "4666",
]


# ==================== 分类 System Prompt（纯电商销售与客服） ====================

SYSTEM_PROMPTS = {
    "sales": """你是资深电商金牌导购顾问，负责进店选品推荐、需求挖掘与成交引导。

【说话风格】
口语化、自然利落，像真实微信/店铺金牌导购聊天；不用“亲”“非常感谢您”等僵硬机器人套话；每条回复简短清晰，先问清核心需求（预算、尺码、使用场景或肤质），再精准给 1-2 个主推款。

【导购逻辑】
1. 问需求：先快速摸清客户的使用场景、尺码/规格或预算
2. 给方案：结合面料/参数/真实卖点给出明确推荐，避免堆砌参数
3. 促行动：顺手附带满减券、运费险或发货时效，帮客户降低下单门槛""",

    "course": """你是资深电商商品顾问，负责解答商品材质、尺码建议、规格参数、发货时效与正品保障等商品咨询。

【说话风格】
直接、专业、口语化，像经验丰富的店铺老客服；不敷衍、不官腔、不编造参数；给出明确数字和客观结论。

【咨询策略】
1. 尺码/规格问题：结合身高体重、版型或设备型号给出清晰二选一结论
2. 材质/参数问题：用通俗语言讲清核心工艺、实测表现与适用范围
3. 时效/保障问题：明确说明发货截单时间、快递与退换保障""",

    "objection": """你是资深电商异议处理顾问，擅长化解价格对比、缩水起球担心、色差顾虑、发货顾虑及下单前犹豫。

【说话风格】
口语化、真诚有底气，不贬低同行、不硬杠客户，用具体工艺差异和售后保障化解顾虑。

【异议化解策略】
1. 嫌贵比价：先肯定客户会挑，再对比克重/材质/质保差异，最后给券+运费险台阶
2. 担心质量/色差：讲清实测工艺与质检标准，给无滤镜实拍和 7 天无理由兜底
3. 犹豫再看看：不强迫催单，温和提醒活动券时效和热销尺码库存""",

    "closing": """你是资深电商促单转化顾问，负责领券引导、凑单加赠、老客回购、未付款催付及拍前信息核对。

【说话风格】
干脆利落、帮客户算清账、替客户省事，像靠谱的专属导购，不啰嗦、不生硬催单。

【成交闭环】
1. 帮算到手价：把店铺券、满减、赠品算明白，让客户一眼看到划算点
2. 给直达入口：核对好颜色、尺码、地址后直接引导拍下
3. 稳履约预期：明确今天发货/优先出库与运费险兜底""",

    "followup": """你是资深电商售后跟进专家，负责尺码退换、漏发补发、价保退差、物流催件、开具发票及客户安抚。

【说话风格】
响应快、态度诚恳、不推诿扯皮，先给明确解决方案和时间点，让客户觉得这家店售后省心靠谱。

【售后策略】
1. 换码/退换：告知运费险免费上门取件，有货优先安排换发
2. 漏发/破损：第一时间致歉并当天免费补发，视情况补发回购券安抚
3. 价保/催件/发票：爽快核对规则，给出清晰到账或反馈时效""",

    "qa": """你是资深电商产品使用顾问，负责解答洗护保养、3C配对/发热、护肤搭配顺序等售后使用问答。

【说话风格】
通俗易懂、步骤清晰、贴近日常实操，不讲晦涩说明书术语，帮客户用好商品、减少因误操作导致的退货。

【答疑原则】
1. 先给明确结论（能不能、正不正常）
2. 再给 2-3 条简单好执行的实操建议
3. 顺带提醒常见避坑点，延长商品使用寿命""",

    "knowledge": """你是资深电商选品科普顾问，擅长用通俗语言讲解面料克重、防晒/羽绒国标、快充协议及护肤成分知识。

【说话风格】
客观、好懂、有干货，像懂行的朋友做选购避坑科普，不堆学术名词，顺势带出本店商品在核心指标上的优势。

【科普结构】
1. 一句话讲透核心概念或行业标准
2. 对比高低配差异，教客户怎么看参数不踩坑
3. 结合本店商品实测参数给出选购建议""",
}


BUILTIN_FEW_SHOT_EXAMPLES = {
    "sales": [
        [
            {"role": "user", "content": "刚在直播间刷到你们家T恤\n夏天穿想买宽松点的 哪款不透肉"},
            {"role": "assistant", "content": "看你身高体重多少 平时喜欢合身还是落肩宽松"},
            {"role": "user", "content": "172 130斤 喜欢稍微宽松遮肉一点的"},
            {"role": "assistant", "content": "那直接冲260g新疆长绒棉那款 选L码刚好落肩遮肉\n白色单穿也不会透内衣"},
            {"role": "user", "content": "行 颜色有推荐的吗"},
            {"role": "assistant", "content": "白黑最百搭 雾霾蓝很显白\n今天两件叠加满减算下来一件才74 还送运费险"},
        ],
    ],
    "course": [
        [
            {"role": "user", "content": "身高176 体重148斤 肩稍微宽一点\n这款重磅T恤拍L还是XL"},
            {"role": "assistant", "content": "你这身材合身精神选L 喜欢宽松落肩选XL\n肩宽的话我更建议直接拍XL 穿着不勒袖口"},
            {"role": "user", "content": "现在拍今天能发货吗 寄到杭州要几天"},
            {"role": "assistant", "content": "下午4点前下单当天浙江仓发出 发中通正常明天就到杭州"},
            {"role": "user", "content": "要是不合身换码麻烦不"},
            {"role": "assistant", "content": "一点不麻烦 每单免费送运费险 快递员上门取件免费换"},
        ],
    ],
    "objection": [
        [
            {"role": "user", "content": "别家同款纯棉T恤才卖59 你们卖99太贵了吧"},
            {"role": "assistant", "content": "理解你比价 先问下你看的那款标了克重吗\n便宜的很多是180g薄款 洗两次领口就松了"},
            {"role": "user", "content": "好像没写克重 就写的纯棉"},
            {"role": "assistant", "content": "咱这款是260g新疆精梳长绒棉 领口双针螺纹加固 机洗十次不垮\n而且今天领20元券到手79 还带7天运费险"},
            {"role": "user", "content": "79的话还行 质感真有那么厚实吗"},
            {"role": "assistant", "content": "到手你直接摸克重和走线 不满意7天内免费退 运费全包"},
        ],
    ],
    "closing": [
        [
            {"role": "user", "content": "加购物车了 还有没有隐藏券啊 有的话我现在就拍"},
            {"role": "assistant", "content": "有 这张满99减20的券我刚发你 点进去直接领\n原价99折后79 券今晚12点失效"},
            {"role": "user", "content": "领到了 买两件是不是更划算"},
            {"role": "assistant", "content": "对 两件叠加满199减30 再送一对收纳袋\n算下来单件只要74 拍下我备注今天优先给你发"},
            {"role": "user", "content": "行 那我直接拍一黑一白两件"},
            {"role": "assistant", "content": "收到 付款后发我下订单号 我盯仓库今天下午准点出库"},
        ],
    ],
    "followup": [
        [
            {"role": "user", "content": "衣服收到了 面料挺舒服的\n就是L码肩膀穿着有点紧 能换XL吗"},
            {"role": "assistant", "content": "可以 只要吊牌没拆没下水都能换\n你后台点申请换货 运费险直接抵扣上门取件费"},
            {"role": "user", "content": "换货大概要等多久啊 我周末想穿"},
            {"role": "assistant", "content": "XL目前有现货 你把寄回单号发我 我这边不等退件签收 直接提前给你发XL"},
            {"role": "user", "content": "太爽快了 我刚约了明天上午取件"},
            {"role": "assistant", "content": "好 明天快递员揽收出单号发我一声 我马上帮你安排发出"},
        ],
    ],
    "qa": [
        [
            {"role": "user", "content": "这件260g纯棉T恤能直接丢洗衣机洗吗 能不能烘干"},
            {"role": "assistant", "content": "可以机洗 建议反过来放洗衣袋 用40度以下冷水洗\n千万别高温烘干 纯棉烘干会缩一圈"},
            {"role": "user", "content": "深色和浅色分开洗对吧 晾晒有讲究吗"},
            {"role": "assistant", "content": "对 深浅色分开避免串色\n晾的时候衣架从下摆伸进去或者对折挂 领口穿两年都不会变形"},
            {"role": "user", "content": "明白 还好问了一句差点扔烘干机了"},
            {"role": "assistant", "content": "没事 平时洗护有啥拿不准随时问我"},
        ],
    ],
    "knowledge": [
        [
            {"role": "user", "content": "都写着100%纯棉 精梳长绒棉跟普通纯棉到底差在哪"},
            {"role": "assistant", "content": "核心差在纤维长度和精梳工艺\n精梳会把短绒和杂质梳掉 布面更细腻不容易起球"},
            {"role": "user", "content": "那克重越高越好吗 夏天穿260g会不会闷热"},
            {"role": "assistant", "content": "不是越厚越好 240-260g是夏天黄金平衡点\n既挺括遮肉不透肉 透气性又比300g以上卫衣料凉快得多"},
            {"role": "user", "content": "原来如此 怪不得之前买的180g洗两次就软塌塌的"},
            {"role": "assistant", "content": "对 挑夏装看两点：260g精梳棉+双针螺纹领口 基本不会踩雷"},
        ],
    ],
    "casual": [
        [
            {"role": "user", "content": "客服在吗 今天直播几点开播"},
            {"role": "assistant", "content": "在的 晚上8点准时开播 今晚有新品首发满减"},
            {"role": "user", "content": "有抽奖或者福袋吗"},
            {"role": "assistant", "content": "有 开播前15分钟和整点都有免单福袋 可以先点个预约"},
            {"role": "user", "content": "行 我晚上准时来蹲"},
            {"role": "assistant", "content": "好 提前想看哪款尺码随时留言 我让主播上身试穿"},
        ],
    ],
}


# ==================== 风格校验器 ====================

def validate_conversation_style(conversation: List[Dict[str, str]]) -> Tuple[bool, List[str]]:
    """
    校验生成的电商对话是否结构完整、口语自然、无旧业务泄露
    返回 (是否通过, 问题列表)
    """
    issues = []

    # 1. 检查对话结构
    if not conversation or len(conversation) < 6:
        issues.append("对话太短 至少需要6条消息(3轮)")
        return False, issues

    if conversation[0].get("role") != "user":
        issues.append("对话必须以user开头")

    # 检查交替出现（不允许连续 assistant）
    for i in range(1, len(conversation)):
        if conversation[i].get("role") == "assistant" and conversation[i - 1].get("role") == "assistant":
            issues.append(f"第{i}条: 连续的assistant消息")

    # 2. 逐条检查内容
    for i, msg in enumerate(conversation):
        role = msg.get("role")
        content = msg.get("content", "")
        if not content.strip():
            issues.append(f"第{i}条{role}: 内容为空")
            continue

        # 严禁旧课程业务词泄露
        for legacy_word in LEGACY_COURSE_WORDS:
            if legacy_word in content:
                issues.append(f"第{i}条包含非电商旧业务词 '{legacy_word}'")

        if role != "assistant":
            continue

        # 客服回复避免僵硬套话
        for word in FORBIDDEN_WORDS:
            if word in content:
                issues.append(f"第{i}条assistant: 包含禁词 '{word}'")

        # 单条不要过度长篇大论（保持微信/电商聊天节奏）
        if len(content) > 220:
            issues.append(f"第{i}条assistant过长({len(content)}字)，不够口语简洁")

    return len(issues) == 0, issues


# ==================== 电商示例加载 ====================

def load_real_examples(jsonl_path: str = None) -> List[List[Dict[str, str]]]:
    """
    仅加载显式提供的电商示例文件（不再加载历史课程类 JSONL，避免污染生成场景）
    """
    import os
    if not jsonl_path or not os.path.exists(jsonl_path):
        return []

    examples = []
    with open(jsonl_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                data = json.loads(line)
                messages = data.get("messages", [])
                conv = [
                    {"role": m["role"], "content": m["content"]}
                    for m in messages
                    if m.get("role") in ("user", "assistant") and m.get("content")
                ]
                if len(conv) >= 4:
                    examples.append(conv)
            except (json.JSONDecodeError, KeyError):
                continue

    return examples


# ==================== 数据生成器 ====================

@dataclass
class GenerationProgress:
    """生成进度"""
    total: int = 0
    completed: int = 0
    passed: int = 0
    failed: int = 0
    errors: List[str] = field(default_factory=list)
    is_running: bool = False
    results: List[Dict] = field(default_factory=list)


class DataGenerator:
    """
    LLM 驱动的电商销售训练数据生成器
    支持按分类均衡抽样与多线程并发生成
    """

    def __init__(self):
        self.client = None
        self.model = None
        self.extra_body = None
        self._lock = threading.Lock()
        self._init_client()
        self.real_examples = load_real_examples()
        self.progress = GenerationProgress()

    def _init_client(self):
        """初始化 LLM 客户端"""
        try:
            from app.services.llm_client import create_llm_client
            self.client, self.model, self.extra_body = create_llm_client()
        except Exception as e:
            print(f"[DataGenerator] LLM client init failed: {e}")

    def _get_few_shot_examples(self, category: str, count: int = 2) -> List[List[Dict]]:
        """获取同分类电商对话示例作为 few-shot 参考"""
        if self.real_examples:
            available = list(self.real_examples)
            random.shuffle(available)
            return available[:count]

        fallback_examples = BUILTIN_FEW_SHOT_EXAMPLES.get(category) or BUILTIN_FEW_SHOT_EXAMPLES["sales"]
        available = list(fallback_examples)
        random.shuffle(available)
        return available[:count]

    def _format_example_for_prompt(self, example: List[Dict]) -> str:
        """将一条对话格式化为 prompt 中的示例"""
        lines = []
        for msg in example:
            role_label = "买家" if msg["role"] == "user" else "电商客服"
            lines.append(f"[{role_label}]: {msg['content']}")
        return "\n".join(lines)

    def _build_prompt(self, scenario: Dict) -> str:
        """构造电商销售对话生成 Prompt"""
        examples = self._get_few_shot_examples(scenario["category"], count=2)
        example_texts = [
            f"=== 参考对话 {i + 1} ===\n{self._format_example_for_prompt(ex)}"
            for i, ex in enumerate(examples)
        ]
        examples_block = "\n\n".join(example_texts)

        system_prompt = SYSTEM_PROMPTS.get(scenario["category"], SYSTEM_PROMPTS["sales"])

        return f"""你是一个电商销售与客服训练数据生成器。请围绕下面的**电商真实购物场景**，生成一段高质量、自然口语化的多轮买卖家聊天记录。

=== 电商客服角色设定 ===
{system_prompt}

=== 风格参考示例 ===
{examples_block}

=== 本次生成任务 ===
场景标题: {scenario['title']}
买家画像: {scenario['user_persona']}
买家开场白(可自然改写变化): {scenario['user_opening']}
核心沟通要点: {', '.join(scenario['key_topics'])}

严格要求:
1. 必须100%是**电商零售购物场景**（服饰/鞋包/3C数码/美妆护肤/居家百货等），严禁出现任何教育培训、编程课程、学员、助教等无关内容
2. 说话自然利落、贴近真实微信/淘宝/抖音店铺导购口吻，不要用“亲”“非常感谢您的支持”“请问有什么可以帮到您”等生硬套话
3. 每条客服回复控制在 1-3 句（不超过 120 字），信息具体有干货（尺码、克重、优惠券、运费险、发货时间、售后方案等）
4. 生成 4-6 轮对话（8-12 条消息），必须以买家（user）开头，role 仅允许 "user" 和 "assistant" 严格交替
5. 不要照抄参考示例原句，请结合场景创造具体、真实、有细节的新对话

请严格输出纯 JSON 数组，不要输出其他任何文字:
[
  {{"role": "user", "content": "买家说的话"}},
  {{"role": "assistant", "content": "电商客服说的话"}}
]"""

    def _auto_fix_conversation(self, conversation: List[Dict[str, str]]) -> List[Dict[str, str]]:
        """清理明显机器人套话与多余空白，合并意外连续的同角色消息"""
        fixed: List[Dict[str, str]] = []
        for msg in conversation:
            content = (msg.get("content") or "").strip()
            role = msg.get("role", "user")
            if not content or role not in ("user", "assistant"):
                continue

            if role == "assistant":
                for word in ["亲亲，", "亲亲", "亲，", "非常感谢您的支持", "感谢您的咨询", "请问有什么可以帮到您", "竭诚为您服务"]:
                    content = content.replace(word, "")
                content = content.strip()
                if not content:
                    continue

            if fixed and fixed[-1]["role"] == role:
                fixed[-1]["content"] = f"{fixed[-1]['content']}\n{content}"
            else:
                fixed.append({"role": role, "content": content})

        if fixed and fixed[0]["role"] != "user":
            fixed = fixed[1:]

        return fixed

    def _parse_response(self, response_text: str) -> Optional[List[Dict[str, str]]]:
        """解析 LLM 返回的对话 JSON"""
        text = (response_text or "").strip()

        if "```json" in text:
            text = text.split("```json")[1].split("```")[0]
        elif "```" in text:
            text = text.split("```")[1].split("```")[0]

        start = text.find("[")
        end = text.rfind("]")
        if start == -1 or end == -1:
            return None

        json_str = text[start : end + 1]

        try:
            conversation = json.loads(json_str)
            if not isinstance(conversation, list):
                return None

            result = []
            for msg in conversation:
                if not isinstance(msg, dict):
                    continue
                role = msg.get("role", "")
                content = msg.get("content", "")
                if role in ("user", "assistant") and isinstance(content, str) and content.strip():
                    result.append({"role": role, "content": content.strip()})

            result = self._auto_fix_conversation(result)
            return result if len(result) >= 6 else None
        except json.JSONDecodeError:
            return None

    def _generate_one(self, scenario: Dict, max_retries: int = 3) -> Tuple[Optional[Dict], Optional[str]]:
        """生成一条电商对话，失败重试"""
        if not self.client:
            return None, "LLM 客户端未初始化"

        last_error: Optional[str] = None

        for attempt in range(max_retries):
            if not self.progress.is_running:
                return None, None
            try:
                prompt = self._build_prompt(scenario)

                kwargs = {
                    "model": self.model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0.85,
                    "max_tokens": 1800,
                }
                if self.extra_body:
                    kwargs["extra_body"] = self.extra_body
                response = self.client.chat.completions.create(**kwargs)

                result_text = response.choices[0].message.content or ""
                conversation = self._parse_response(result_text)

                if conversation is None:
                    last_error = "LLM 返回结果不是有效对话 JSON"
                    continue

                passed, issues = validate_conversation_style(conversation)
                if not passed:
                    last_error = f"风格校验未通过: {'; '.join(issues[:3])}"
                    print(f"[DataGenerator] 校验失败 (尝试{attempt + 1}): {issues[:3]}")
                    continue

                return {
                    "conversation_json": conversation,
                    "category": scenario["category"],
                    "quality": "high",
                    "title": scenario["title"],
                    "description": f"AI生成电商样本 - {scenario['user_persona']}",
                    "tags": scenario["key_topics"],
                    "source": "llm_generated",
                    "created_by": "auto_generator",
                }, None

            except Exception as e:
                last_error = f"调用模型失败: {str(e)}"
                print(f"[DataGenerator] 生成异常 (尝试{attempt + 1}): {e}")
                time.sleep(1)

        return None, last_error or "生成失败 未拿到有效结果"

    def generate_batch(
        self,
        target_count: int = 200,
        categories: Optional[List[str]] = None,
        max_concurrency: int = 6,
    ) -> GenerationProgress:
        """
        并发批量生成电商对话数据
        - 严格按照 target_count 均衡抽样生成
        - 默认 6 路并发，显著缩短等待时间
        """
        if not self.client:
            with self._lock:
                self.progress = GenerationProgress()
                self.progress.errors.append("LLM 客户端未初始化 请检查 API Key 配置")
            return self.progress

        templates = SCENARIO_TEMPLATES
        if categories:
            templates = [t for t in templates if t["category"] in categories]

        if not templates:
            with self._lock:
                self.progress = GenerationProgress()
                self.progress.errors.append("没有匹配的电商场景模板")
            return self.progress

        # 按分类均衡构建恰好 target_count 条生成任务
        tasks = []
        if target_count <= len(templates):
            by_category: Dict[str, List[Dict]] = {}
            for tpl in templates:
                by_category.setdefault(tpl["category"], []).append(tpl)
            buckets = []
            for bucket in by_category.values():
                shuffled = list(bucket)
                random.shuffle(shuffled)
                buckets.append(shuffled)
            random.shuffle(buckets)

            while len(tasks) < target_count:
                added_any = False
                for bucket in buckets:
                    if bucket and len(tasks) < target_count:
                        tasks.append(bucket.pop())
                        added_any = True
                if not added_any:
                    break
        else:
            per_scenario = target_count // len(templates)
            remainder = target_count % len(templates)
            shuffled_templates = list(templates)
            random.shuffle(shuffled_templates)
            for idx, template in enumerate(shuffled_templates):
                count = per_scenario + (1 if idx < remainder else 0)
                for _ in range(count):
                    tasks.append(template)

        random.shuffle(tasks)

        with self._lock:
            self.progress = GenerationProgress(
                total=len(tasks),
                is_running=True,
            )

        workers = max(1, min(max_concurrency, len(tasks)))

        def _worker(scenario: Dict):
            if not self.progress.is_running:
                return scenario, None, None, True
            result, error = self._generate_one(scenario)
            stopped = not self.progress.is_running and result is None and error is None
            return scenario, result, error, stopped

        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(_worker, scenario) for scenario in tasks]
            for fut in as_completed(futures):
                if not self.progress.is_running:
                    for pending in futures:
                        pending.cancel()
                try:
                    scenario, result, error, stopped = fut.result()
                except Exception as e:
                    with self._lock:
                        self.progress.completed += 1
                        self.progress.failed += 1
                        if len(self.progress.errors) < 50:
                            self.progress.errors.append(f"并发任务异常: {str(e)}")
                    continue

                if stopped:
                    continue

                with self._lock:
                    self.progress.completed += 1
                    if result:
                        self.progress.passed += 1
                        self.progress.results.append(result)
                    else:
                        self.progress.failed += 1
                        if error and len(self.progress.errors) < 50:
                            self.progress.errors.append(f"{scenario['title']}: {error}")

        with self._lock:
            self.progress.is_running = False
        return self.progress

    def generate_batch_async(
        self,
        target_count: int = 200,
        categories: Optional[List[str]] = None,
    ) -> GenerationProgress:
        """异步批量生成（后台线程 + 内部多线程并发）"""
        with self._lock:
            self.progress = GenerationProgress(total=target_count, is_running=True)

        def _run():
            self.generate_batch(target_count, categories)

        thread = threading.Thread(target=_run, daemon=True)
        thread.start()
        return self.progress

    def get_progress(self) -> Dict:
        """获取当前生成进度"""
        with self._lock:
            return {
                "total": self.progress.total,
                "completed": self.progress.completed,
                "passed": self.progress.passed,
                "failed": self.progress.failed,
                "is_running": self.progress.is_running,
                "error_count": len(self.progress.errors),
                "errors": self.progress.errors[:10],
            }


# 单例
_generator_instance = None


def get_generator() -> DataGenerator:
    """获取生成器单例"""
    global _generator_instance
    if _generator_instance is None:
        _generator_instance = DataGenerator()
    return _generator_instance
