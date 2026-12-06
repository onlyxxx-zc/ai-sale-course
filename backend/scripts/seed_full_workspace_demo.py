# -*- coding: utf-8 -*-
"""
为全工作台各业务页面补充高质量电商销售演示数据（幂等可重复运行）：
- 客户管理 (students + student_report_bindings)
- 素材库 (materials: 商品资料 / 活动海报+文件夹 / 聊天素材+已打码+文件夹 + 本地演示矢量海报图)
- 知识提炼 (knowledge_articles)
- AI 考核 (quizzes + quiz_attempts)
- 对话数据 (custom_conversations)
- 后台管理与导出池 (staging_conversations 状态分布 + knowledge_chunks)
"""
from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEMO_MEDIA_DIR = PROJECT_ROOT / "frontend" / "public" / "media" / "demo"


def _iso(days_ago: int, hours_ago: int = 0) -> str:
    return (datetime(2026, 12, 1, 16, 0, 0) - timedelta(days=days_ago, hours=hours_ago)).strftime(
        "%Y-%m-%d %H:%M:%S"
    )


def _date(days_ago: int) -> str:
    return (datetime(2026, 12, 1) - timedelta(days=days_ago)).strftime("%Y-%m-%d")


def generate_demo_svgs() -> None:
    DEMO_MEDIA_DIR.mkdir(parents=True, exist_ok=True)

    poster_specs = [
        ("poster-01.svg", "#1e3a8a", "#2563eb", "#dbeafe", "2026 春季上新", "新疆长绒纯棉重磅 T 恤", "限时立减 ¥40 · 券后 ¥89", "旗舰店热销 TOP 1"),
        ("poster-02.svg", "#065f46", "#059669", "#d1fae5", "会员专享日", "轻量缓震网面运动鞋", "领券满 300 减 100 · 到手 ¥299", "金卡/黑卡享顺丰包邮"),
        ("poster-03.svg", "#1e293b", "#334155", "#e2e8f0", "旗舰声学新品", "主动降噪真无线蓝牙耳机", "直播间直降 ¥60 · 赠保护套", "48 小时超长续航"),
        ("poster-04.svg", "#7c2d12", "#ea580c", "#ffedd5", "品质家居节", "60 支贡缎床品四件套", "换季特惠 ¥329 · 7 天无理由", "A 类母婴级标准"),
        ("poster-05.svg", "#4c1d95", "#7c3aed", "#ede9fe", "护肤礼盒专场", "舒缓修护水乳精华套装", "混合肌定制 · 买套组赠中样", "过敏包退 · 旗舰店直发"),
        ("poster-06.svg", "#0f766e", "#0d9488", "#ccfbf1", "厨房爆款返场", "4L 可视窗无油空气炸锅", "券后 ¥239 · 赠专属食谱", "次日达 · 两年质保"),
        ("poster-07.svg", "#9a3412", "#d97706", "#fef3c7", "办公随行好物", "316 不锈钢保温随行杯", "两件 85 折 · 单杯到手 ¥59", "激光定制刻字服务"),
        ("poster-08.svg", "#1d4ed8", "#3b82f6", "#eff6ff", "成交喜报", "杭州·周雨桐 复购黑卡礼盒", "客单价 ¥688 · 5 分钟极速转化", "4 月高转化成交案例"),
        ("poster-09.svg", "#047857", "#10b981", "#ecfdf5", "成交喜报", "成都·林浩然 团购四件套×3", "实付 ¥957 · 异议化解后一次锁单", "社群转介绍标杆"),
        ("poster-10.svg", "#3730a3", "#4f46e5", "#e0e7ff", "成交喜报", "深圳·陈思远 升级降噪旗舰版", "实付 ¥299 · 当日下单次日签收", "直播间精准承接"),
        ("poster-11.svg", "#be123c", "#e11d48", "#ffe4e6", "满减攻略图", "跨店每满 200 减 30 叠加指南", "店铺券 + 会员 95 折折上折", "客服一键发图专用"),
        ("poster-12.svg", "#0369a1", "#0284c7", "#e0f2fe", "极速售后承诺", "尺码不合适 7 天极速闪换", "原单寄回同时发新码 · 运费险全包", "打消顾虑核心图"),
    ]

    for fname, c1, c2, badge_bg, tag, title, sub, footer in poster_specs:
        svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="{c1}"/>
      <stop offset="100%" stop-color="{c2}"/>
    </linearGradient>
  </defs>
  <rect width="600" height="800" fill="url(#bg)"/>
  <circle cx="520" cy="110" r="190" fill="#ffffff" fill-opacity="0.08"/>
  <circle cx="90" cy="690" r="220" fill="#ffffff" fill-opacity="0.06"/>
  <rect x="44" y="48" width="512" height="704" rx="28" fill="#ffffff" fill-opacity="0.08" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1.5"/>
  <rect x="76" y="96" width="180" height="42" rx="21" fill="{badge_bg}"/>
  <text x="166" y="123" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="18" font-weight="700" fill="{c1}" text-anchor="middle">{tag}</text>
  <text x="76" y="245" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="38" font-weight="700" fill="#ffffff">{title}</text>
  <text x="76" y="302" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" fill="#ffffff" fill-opacity="0.9">{sub}</text>
  <rect x="76" y="360" width="448" height="236" rx="20" fill="#ffffff" fill-opacity="0.95"/>
  <rect x="108" y="396" width="120" height="14" rx="7" fill="{c2}" fill-opacity="0.25"/>
  <rect x="108" y="428" width="384" height="16" rx="8" fill="#0f172a" fill-opacity="0.12"/>
  <rect x="108" y="460" width="320" height="16" rx="8" fill="#0f172a" fill-opacity="0.08"/>
  <rect x="108" y="514" width="176" height="48" rx="12" fill="{c2}"/>
  <text x="196" y="545" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="18" font-weight="600" fill="#ffffff" text-anchor="middle">立即锁单享优惠</text>
  <text x="76" y="690" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="19" fill="#ffffff" fill-opacity="0.82">{footer}</text>
  <text x="524" y="690" font-family="monospace" font-size="16" fill="#ffffff" fill-opacity="0.65" text-anchor="end">AI SALES HUB</text>
</svg>"""
        (DEMO_MEDIA_DIR / fname).write_text(svg, encoding="utf-8")

    chat_specs = [
        ("chat-01.svg", "价格异议化解范例", "客户：别的店才卖 69，你们 89 贵了", "客服：咱这款是 260g 新疆长绒棉，领口双针加固洗十次不变形，今天给您叠会员券到手 79 还能 7 天免费换码。", False),
        ("chat-01-masked.svg", "价格异议化解范例（已脱敏）", "客户 [已打码]：别的店才卖 69，你们 89 贵了", "客服：咱这款是 260g 新疆长绒棉，领口双针加固洗十次不变形，今天给您叠会员券到手 79 还能 7 天免费换码。", True),
        ("chat-02.svg", "尺码推荐秒转化", "客户：175cm 140 斤穿 L 还是 XL？", "客服：喜欢合身选 L，偏宽松选 XL。这款肩线微落，您穿 L 刚刚好；我给您带运费险，不合适直接闪换。", False),
        ("chat-02-masked.svg", "尺码推荐秒转化（已脱敏）", "客户 [已打码]：175cm 140 斤穿 L 还是 XL？", "客服：喜欢合身选 L，偏宽松选 XL。这款肩线微落，您穿 L 刚刚好；我给您带运费险，不合适直接闪换。", True),
        ("chat-03.svg", "发货时效促单话术", "客户：今天拍什么时候能到杭州？", "客服：下午 4 点前拍当天发顺丰，明天中午前就能送到杭州，现在拍还能赶上本批发货。", False),
        ("chat-03-masked.svg", "发货时效促单话术（已脱敏）", "客户 [已打码]：今天拍什么时候能到杭州？", "客服：下午 4 点前拍当天发顺丰，明天中午前就能送到杭州，现在拍还能赶上本批发货。", True),
        ("chat-04.svg", "售后缩水安抚转复购", "客户：不小心烘干了有点紧怎么办", "客服：别担心，7 天内我们帮您直接换大一号 XL，新衣服我先给您发出，您把旧件原路寄回就行，不用补差价。", False),
        ("chat-05.svg", "催付临门一脚话术", "客户：我再看看对比一下", "客服：明白的，您的 20 元专属券今晚 24 点失效，而且黑色 L 码只剩最后 7 件了，建议先锁单占库存，不想要随时秒退。", False),
        ("chat-06.svg", "老客复购赠品激励", "客户：之前买过两件还不错，这次有活动吗", "客服：欢迎老朋友回来！系统给您自动激活金卡 95 折，下单备注「老客」再额外送一条同色系纯棉袜。", False),
    ]

    for fname, header, q, a, masked in chat_specs:
        mask_badge = (
            '<rect x="408" y="34" width="144" height="36" rx="18" fill="#059669"/><text x="480" y="57" font-family="PingFang SC, sans-serif" font-size="15" font-weight="600" fill="#ffffff" text-anchor="middle">已马赛克脱敏</text>'
            if masked
            else ""
        )
        mask_bar = (
            '<rect x="74" y="136" width="110" height="22" rx="4" fill="#94a3b8"/>'
            if masked
            else ""
        )
        svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <rect width="600" height="800" fill="#f1f5f9"/>
  <rect width="600" height="104" fill="#0f172a"/>
  <text x="36" y="60" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" font-weight="700" fill="#ffffff">{header}</text>
  {mask_badge}
  <rect x="36" y="140" width="460" height="148" rx="18" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>
  <text x="60" y="176" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="15" font-weight="600" fill="#64748b">客户提问</text>
  {mask_bar}
  <foreignObject x="60" y="190" width="412" height="86">
    <div xmlns="http://www.w3.org/1999/xhtml" style="font-family:'PingFang SC','Microsoft YaHei',sans-serif;font-size:19px;line-height:1.5;color:#0f172a;">{q}</div>
  </foreignObject>
  <rect x="104" y="324" width="460" height="240" rx="18" fill="#2563eb"/>
  <text x="128" y="362" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="15" font-weight="600" fill="#bfdbfe">高转化金牌回复</text>
  <foreignObject x="128" y="378" width="412" height="172">
    <div xmlns="http://www.w3.org/1999/xhtml" style="font-family:'PingFang SC','Microsoft YaHei',sans-serif;font-size:19px;line-height:1.55;color:#ffffff;">{a}</div>
  </foreignObject>
  <rect x="36" y="616" width="528" height="132" rx="18" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>
  <text x="60" y="656" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="16" font-weight="700" fill="#0f172a">话术拆解要点</text>
  <text x="60" y="692" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="15" fill="#475569">1. 先共情确认客户关注点，再给具象卖点数据</text>
  <text x="60" y="724" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="15" fill="#475569">2. 叠加限时权益与售后兜底，降低下单决策门槛</text>
</svg>"""
        (DEMO_MEDIA_DIR / fname).write_text(svg, encoding="utf-8")


def seed_db(db_path: str) -> None:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 1. Materials (folders + course docs + report posters + brand chat assets)
    if cur.execute("SELECT COUNT(*) FROM materials").fetchone()[0] == 0:
        # Folders
        folders = [
            ("2026春季上新", "report", None, _iso(18)),
            ("大促满减专场", "report", None, _iso(14)),
            ("高转化成交喜报", "report", None, _iso(10)),
            ("高频异议回复", "brand", None, _iso(12)),
            ("售后安抚范例", "brand", None, _iso(9)),
        ]
        folder_ids: dict[tuple[str, str], int] = {}
        for name, cat, parent_id, created in folders:
            cur.execute(
                """INSERT INTO materials
                (filename, stored_name, file_size, file_type, category, title, description, remark, tags, uploaded_by, download_count, oss_key, source_material_id, is_pre_masked, folder_id, created_at)
                VALUES (?, ?, 0, 'folder', ?, ?, '', NULL, '[]', 'admin', 0, NULL, NULL, 0, ?, ?)""",
                (name, f"folder-{cat}-{name}", cat, name, parent_id, created),
            )
            folder_ids[(cat, name)] = cur.lastrowid

        # Course Docs (商品资料)
        course_docs = [
            ("2026春季纯棉T恤卖点与尺码对照表.pdf", "纯棉T恤卖点与尺码对照表", "application/pdf", 1428400, ["尺码", "纯棉T恤", "面料"], "含身高体重推荐矩阵与洗涤指引", 42),
            ("轻量缓震运动鞋鞋楦与尺码说明.pdf", "运动鞋鞋楦与尺码说明", "application/pdf", 984200, ["尺码", "运动鞋"], "脚背高/宽脚选码标准话术", 31),
            ("旗舰蓝牙耳机降噪参数与配对SOP.pdf", "蓝牙耳机参数与配对SOP", "application/pdf", 1852000, ["蓝牙耳机", "使用问答"], "iOS/安卓弹窗与双设备切换", 27),
            ("60支贡缎四件套材质与保养手册.pdf", "四件套材质与洗涤保养手册", "application/pdf", 1126400, ["四件套", "洗涤"], "机洗温度与防缩水提示", 19),
            ("2026大促跨店满减与会员价叠加培训.pptx", "大促满减与会员价叠加培训", "application/vnd.openxmlformats-officedocument.presentationml.presentation", 3245000, ["满减", "活动", "会员"], "直播间与私域通用算价口径", 56),
            ("七天无理由极速闪换与运费险规则.pdf", "极速闪换与运费险售后规则", "application/pdf", 742100, ["退换货", "售后"], "一线客服秒回标准流程", 48),
            ("护肤套装成分表与敏感肌适配指南.pdf", "护肤套装成分与肤质指南", "application/pdf", 1630000, ["护肤", "成分"], "干皮/油皮/混合肌推荐组合", 23),
            ("空气炸锅4L食谱与高频故障排查.pdf", "空气炸锅食谱与常见问题", "application/pdf", 2140000, ["空气炸锅", "使用问答"], "附带温度时间对照表", 15),
        ]
        for idx, (fn, title, ftype, fsize, tags, remark, dl) in enumerate(course_docs):
            cur.execute(
                """INSERT INTO materials
                (filename, stored_name, file_size, file_type, category, title, description, remark, tags, uploaded_by, download_count, oss_key, source_material_id, is_pre_masked, folder_id, created_at)
                VALUES (?, ?, ?, ?, 'course', ?, ?, ?, ?, 'admin', ?, NULL, NULL, 0, NULL, ?)""",
                (fn, f"demo-doc-{idx+1:02d}", fsize, ftype, title, remark, remark, json.dumps(tags, ensure_ascii=False), dl, _iso(16 - idx)),
            )

        # Report Posters (活动海报)
        posters = [
            ("春季长绒纯棉T恤主推海报.svg", "纯棉T恤春季主推海报", "/media/demo/poster-01.svg", ["纯棉T恤", "上新", "满减"], "主推款券后89核心图", None, 28),
            ("会员日运动鞋立减100海报.svg", "会员日运动鞋立减海报", "/media/demo/poster-02.svg", ["运动鞋", "会员日", "满减"], "会员日私域群发主图", None, 34),
            ("蓝牙耳机直播间专享海报.svg", "蓝牙耳机直播福利海报", "/media/demo/poster-03.svg", ["蓝牙耳机", "直播福利"], "引导直播间锁单用", None, 22),
            ("四件套换季特惠海报.svg", "四件套换季特惠海报", "/media/demo/poster-04.svg", ["四件套", "换季"], "强调A类母婴级标准", None, 19),
            ("护肤套装买赠礼盒海报.svg", "护肤套装买赠礼盒海报", "/media/demo/poster-05.svg", ["护肤", "赠品"], "适合混合肌/干皮客户", None, 16),
            ("空气炸锅返场直降海报.svg", "空气炸锅返场特惠海报", "/media/demo/poster-06.svg", ["空气炸锅", "返场"], "附赠食谱促进转化", None, 14),
            ("跨店满减叠加攻略图.svg", "满减叠加攻略长图", "/media/demo/poster-11.svg", ["满减", "活动"], "客户嫌贵时一键发送算账", None, 41),
            ("7天极速闪换承诺图.svg", "极速闪换运费险保障图", "/media/demo/poster-12.svg", ["退换货", "尺码"], "消除尺码顾虑促单图", None, 37),
            ("随行保温杯两件85折海报.svg", "316不锈钢水杯拼单海报", "/media/demo/poster-07.svg", ["水杯", "上新"], "引导凑单满减", folder_ids[("report", "2026春季上新")], 12),
            ("成交喜报-周雨桐复购礼盒.svg", "周雨桐·复购黑卡礼盒喜报", "/media/demo/poster-08.svg", ["成交喜报", "复购"], "5分钟极速锁单案例", folder_ids[("report", "高转化成交喜报")], 18),
            ("成交喜报-林浩然团购四件套.svg", "林浩然·团购四件套喜报", "/media/demo/poster-09.svg", ["成交喜报", "团购"], "化解异议后一次拍3套", folder_ids[("report", "高转化成交喜报")], 21),
            ("成交喜报-陈思远降噪旗舰版.svg", "陈思远·蓝牙耳机成交喜报", "/media/demo/poster-10.svg", ["成交喜报", "直播福利"], "当日拍次日签收好评", folder_ids[("report", "高转化成交喜报")], 15),
        ]
        poster_ids: list[int] = []
        for idx, (fn, title, oss_key, tags, remark, fid, dl) in enumerate(posters):
            cur.execute(
                """INSERT INTO materials
                (filename, stored_name, file_size, file_type, category, title, description, remark, tags, uploaded_by, download_count, oss_key, source_material_id, is_pre_masked, folder_id, created_at)
                VALUES (?, ?, ?, 'image/svg+xml', 'report', ?, ?, ?, ?, 'admin', ?, ?, NULL, 0, ?, ?)""",
                (fn, f"demo-poster-{idx+1:02d}.svg", 168000 + idx * 14500, title, remark, remark, json.dumps(tags, ensure_ascii=False), dl, oss_key, fid, _iso(13 - idx)),
            )
            poster_ids.append(cur.lastrowid)

        # Brand Chat Materials (聊天素材 + 已打码配对)
        brand_items = [
            ("异议化解-对比低价竞品.svg", "价格异议化解范例", "/media/demo/chat-01.svg", "/media/demo/chat-01-masked.svg", ["异议处理", "价格"], "用260g重磅面料化解比价", None),
            ("尺码咨询-秒推荐促单.svg", "尺码推荐秒转化截图", "/media/demo/chat-02.svg", "/media/demo/chat-02-masked.svg", ["尺码", "推荐促成"], "运费险兜底消除选码犹豫", None),
            ("物流时效-顺丰次日达.svg", "发货时效促单话术", "/media/demo/chat-03.svg", "/media/demo/chat-03-masked.svg", ["发货", "催付成交"], "强调4点前拍当天顺丰发", None),
            ("售后安抚-缩水极速换新.svg", "售后缩水安抚转复购", "/media/demo/chat-04.svg", None, ["售后跟进", "退换货"], "先发新码再寄回赢得好评", None),
            ("催付临门一脚-限时券.svg", "催付临门一脚话术", "/media/demo/chat-05.svg", None, ["催付成交", "满减"], "结合库存紧缺+券到期催单", None),
            ("老客复购-金卡赠品激励.svg", "老客复购赠品激励", "/media/demo/chat-06.svg", None, ["会员", "复购"], "金卡95折+备注赠袜子", folder_ids[("brand", "高频异议回复")]),
        ]
        for idx, (fn, title, orig_key, mask_key, tags, remark, fid) in enumerate(brand_items):
            cur.execute(
                """INSERT INTO materials
                (filename, stored_name, file_size, file_type, category, title, description, remark, tags, uploaded_by, download_count, oss_key, source_material_id, is_pre_masked, folder_id, created_at)
                VALUES (?, ?, ?, 'image/svg+xml', 'brand', ?, ?, ?, ?, 'admin', ?, ?, NULL, 0, ?, ?)""",
                (fn, f"demo-brand-{idx+1:02d}.svg", 132000 + idx * 9800, title, remark, remark, json.dumps(tags, ensure_ascii=False), 8 + idx * 3, orig_key, fid, _iso(8 - idx)),
            )
            orig_id = cur.lastrowid
            if mask_key:
                cur.execute(
                    """INSERT INTO materials
                    (filename, stored_name, file_size, file_type, category, title, description, remark, tags, uploaded_by, download_count, oss_key, source_material_id, is_pre_masked, folder_id, created_at)
                    VALUES (?, ?, ?, 'image/svg+xml', 'masked', ?, ?, ?, ?, 'admin', 0, ?, ?, 1, ?, ?)""",
                    (f"masked_{fn}", f"demo-brand-mask-{idx+1:02d}.svg", 136000 + idx * 9800, f"{title}（已打码）", "已脱敏客户昵称", remark, json.dumps(tags, ensure_ascii=False), mask_key, orig_id, fid, _iso(8 - idx)),
                )
    else:
        poster_ids = [
            r[0]
            for r in cur.execute("SELECT id FROM materials WHERE category='report' AND file_type!='folder' ORDER BY id").fetchall()
        ]

    # 2. Students (客户管理)
    if cur.execute("SELECT COUNT(*) FROM students").fetchone()[0] == 0:
        demo_customers = [
            ("周雨桐", "微信", "纯棉T恤", "黑色 / L", "129", "89", "杭州", "旗舰店", "黑卡", "13857120918", "EC20261108001", "graduated", 14, 12),
            ("林浩然", "抖音", "床品四件套", "1.8米 浅灰", "469", "329", "成都", "直播间", "金卡", "13980451277", "EC20261110002", "graduated", 12, 10),
            ("陈思远", "微信", "蓝牙耳机", "象牙白 降噪版", "259", "199", "深圳", "旗舰店", "金卡", "13691823405", "EC20261111003", "graduated", 11, 9),
            ("苏欣怡", "微信", "护肤套装", "混合肌礼盒", "329", "259", "南京", "专营店", "黑卡", "13770549821", "EC20261112004", "graduated", 10, 8),
            ("顾明哲", "抖音", "运动鞋", "42码 冰川白", "399", "299", "武汉", "直播间", "银卡", "13545128903", "EC20261114005", "graduated", 9, 7),
            ("沈嘉怡", "微信", "空气炸锅", "4L 可视窗", "299", "239", "苏州", "旗舰店", "金卡", "13862091145", "EC20261115006", "graduated", 8, 6),
            ("许博文", "微信", "纯棉T恤", "藏青 / XL", "129", "89", "西安", "企业店", "银卡", "13991234078", "EC20261116007", "graduated", 8, 5),
            ("唐若曦", "抖音", "不锈钢水杯", "500ml 雾霾蓝", "79", "59", "厦门", "直播间", "新客", "15860712390", "EC20261118008", "graduated", 7, 4),
            ("陆天宇", "微信", "运动鞋", "43码 炭黑", "399", "299", "青岛", "旗舰店", "金卡", "18653219084", "EC20261119009", "graduated", 6, 3),
            ("叶诗涵", "微信", "床品四件套", "1.5米 奶杏", "429", "309", "长沙", "旗舰店", "黑卡", "13874892156", "EC20261120010", "graduated", 5, 2),
            ("江宇轩", "抖音", "蓝牙耳机", "曜石黑", "259", "199", "杭州", "直播间", "银卡", "13588421093", "EC20261121011", "graduated", 4, 1),
            ("程雅婷", "微信", "护肤套装", "干敏肌套组", "329", "249", "成都", "专营店", "金卡", "13708093412", "EC20261122012", "graduated", 3, 1),
            ("韩子轩", "微信", "纯棉T恤", "白色 / M", "129", None, "上海", "旗舰店", "新客", "13917823466", "EC20261123013", "active", 3, None),
            ("谢梦琪", "抖音", "空气炸锅", "4L 奶油白", "299", None, "深圳", "直播间", "银卡", "15989451120", "EC20261124014", "active", 3, None),
            ("宋俊杰", "微信", "运动鞋", "41码 灰色", "399", None, "南京", "旗舰店", "金卡", "13851439028", "", "active", 2, None),
            ("冯欣然", "微信", "床品四件套", "1.8米 燕麦色", "469", None, "杭州", "旗舰店", "银卡", "13605817742", "", "active", 2, None),
            ("罗致远", "抖音", "蓝牙耳机", "白色", "259", None, "广州", "直播间", "新客", "13826459011", "", "active", 2, None),
            ("高婉清", "微信", "护肤套装", "油皮清爽版", "329", None, "苏州", "专营店", "金卡", "13962158804", "", "active", 2, None),
            ("邓泽宇", "微信", "纯棉T恤", "黑色 / XXL", "129", None, "武汉", "企业店", "新客", "13554210987", "", "active", 1, None),
            ("曹安琪", "抖音", "瑜伽垫", "10mm 樱花粉", "109", None, "重庆", "直播间", "银卡", "15823109452", "", "active", 1, None),
            ("彭景行", "微信", "充电宝", "20000mAh 磁吸", "149", None, "北京", "旗舰店", "金卡", "13810924531", "", "active", 1, None),
            ("何清欢", "微信", "咖啡豆", "454g 中深烘", "89", None, "厦门", "专营店", "黑卡", "13950128734", "", "active", 1, None),
            ("董明远", "抖音", "运动鞋", "44码 黑色", "399", None, "西安", "直播间", "新客", "13772091168", "", "active", 1, None),
            ("范语嫣", "微信", "纯棉T恤", "雾蓝 / S", "129", None, "长沙", "旗舰店", "银卡", "13875810299", "", "active", 0, None),
            ("魏启航", "抖音", "蓝牙耳机", "白色", "259", None, "青岛", "直播间", "新客", "15966821345", "", "dropped", 15, None),
            ("陶乐瑶", "微信", "空气炸锅", "4L 黑色", "299", None, "成都", "旗舰店", "新客", "13688109422", "", "dropped", 11, None),
            ("姜北辰", "微信", "床品四件套", "2.0米 深蓝", "499", None, "杭州", "专营店", "银卡", "13958094417", "", "dropped", 9, None),
            ("秦知夏", "抖音", "护肤套装", "混合肌", "329", None, "深圳", "直播间", "新客", "13510892231", "", "dropped", 6, None),
        ]

        graduated_ids: list[int] = []
        for (
            name, channel, prod, spec, pre, post, city, shop, tier, phone, order_no, status, enroll_d, grad_d
        ) in demo_customers:
            cur.execute(
                """INSERT INTO students
                (name, channel, job_title, pre_salary, post_salary, bday, city, education, graduation_cohort, enroll_date, graduation_date, phone, douyin_order, class_name, main_report_material_id, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)""",
                (
                    name, channel, spec, pre, post, city, shop, tier,
                    _date(enroll_d), _date(grad_d) if grad_d is not None else None,
                    phone, order_no or None, prod, status, _iso(enroll_d), _iso(grad_d or enroll_d),
                ),
            )
            if status == "graduated":
                graduated_ids.append(cur.lastrowid)

        # Bind deal proof posters to graduated customers
        for idx, sid in enumerate(graduated_ids):
            if idx < len(poster_ids):
                mid = poster_ids[idx]
                cur.execute(
                    "INSERT INTO student_report_bindings (student_id, material_id, is_primary, sort_order, created_at) VALUES (?, ?, 1, 0, ?)",
                    (sid, mid, _iso(10 - (idx % 9))),
                )
                cur.execute("UPDATE students SET main_report_material_id = ? WHERE id = ?", (mid, sid))

    # 3. Knowledge Articles (知识提炼)
    if cur.execute("SELECT COUNT(*) FROM knowledge_articles").fetchone()[0] == 0:
        articles = [
            (
                "客户对比低价竞品嫌价格偏贵",
                "objection",
                "我在别家看到差不多的纯棉T恤只要69，你们卖89是不是太贵了？",
                "非常理解您会货比三家！咱们这款用的是 260g 新疆精梳长绒棉，克重比普通 180g 透肉款扎实很多，而且领口做了双针螺纹加固，机洗十次也不容易松垮变形。今天正好有 20 元店铺券，折后 79 元还赠送 7 天运费险，您可以拿到手摸一下质感，不满意免费退。",
                ["先肯定客户比价心理，不直接否定竞品", "用具体克重(260g)和工艺(双针螺纹)建立价值锚点", "顺势抛出限时券与运费险兜底，降低决策门槛"],
                0.95, 1,
            ),
            (
                "客户犹豫尺码选择，担心买大或买小",
                "course",
                "我身高 175 体重 142 斤，平时穿 L 有时候偏紧，这款选 L 还是 XL 合适？",
                "您这个身材穿 L 码是修身利落的效果，如果平时喜欢微宽松或者肩宽一点，建议直接拍 XL 会更舒服。这款版型做了微落肩剪裁不会显拖沓，而且下单自带运费险，收到试穿不合身 7 天内支持极速闪换，您不用担心选错码。",
                ["明确给出两个尺码的上身差异而非含糊回答", "结合版型特征(微落肩)打消显胖担忧", "强调极速闪换和运费险，临门促单"],
                0.93, 1,
            ),
            (
                "客户询问发货时效及急单次日达",
                "sales",
                "我后天就要出差，今天拍下能赶得上送到杭州吗？",
                "完全来得及！咱们杭州仓直发，下午 4 点前付款当天就能发出顺丰，正常明天中午前就能派送到手。我现在帮您备注「加急优先发」，您拍完把订单号发我一声，我盯仓库优先给您打包。",
                ["明确告知截单时间(16:00)与快递承运商", "主动提供「备注加急」专属服务制造紧迫感", "引导客户立刻拍单并回传订单号"],
                0.92, 1,
            ),
            (
                "客户下单前犹豫「我再看看」如何临门促单",
                "closing",
                "看着还行，我先加购物车再对比两家看看吧。",
                "好的您慢慢挑！顺便提醒您一下，您刚才领的 30 元专属新人券今晚 24 点就到期了，而且黑色 L 码目前库存只剩最后 6 件。要不您先拍下锁定优惠价和库存，回头如果改变主意，发货前随时点取消秒退款，这样最稳妥。",
                ["尊重客户节奏，避免强推引起反感", "叠加「优惠券截止时间 + 剩余库存」双重稀缺提示", "用「随时秒退」消除锁单心理负担"],
                0.91, 1,
            ),
            (
                "纯棉 T 恤误烘干缩水后的售后安抚与换新",
                "followup",
                "衣服洗完不小心放烘干机烘了一下，现在穿着明显紧了，还能换吗？",
                "亲别着急，高支纯棉确实怕高温烘干，正常建议 40°C 以下反面轻柔机洗、自然晾干。您还在 7 天售后保障期内，咱们可以直接给您免费换大一号 XL！您不用等退货入库，我先帮您把 XL 发出，您把这件 L 码原地址寄回就行，运费我们来承担。",
                ["第一时间安抚情绪并温和科普正确洗涤方式", "提出「先发新码、后寄旧件」超预期方案", "把客诉转化为品牌信任与二次复购机会"],
                0.96, 1,
            ),
            (
                "蓝牙耳机多设备连接与降噪切换操作说明",
                "qa",
                "这款耳机可以同时连手机和笔记本电脑吗？降噪怎么开？",
                "支持的！在 App 里打开「双设备连接」即可同时挂载手机和电脑，手机来电会自动无缝切换。降噪切换也很简单：长按右耳触控区 2 秒，听到提示音就在「深度降噪 / 通透模式 / 关闭」之间循环切换。",
                ["直接确认支持双设备并发连接", "分步说明操作路径，简洁易懂"],
                0.89, 1,
            ),
            (
                "四件套材质支数与母婴级安全标准介绍",
                "knowledge",
                "60 支贡缎和普通 40 支斜纹睡起来差别大吗？家里有宝宝能用吗？",
                "差别很明显，60 支长绒棉纱线更细密，贴肤触感像丝绸一样顺滑且透气不闷汗，光泽感也更高级。整套通过了国家 A 类母婴级安全认证，无荧光剂无甲醛，家里有小宝宝裸睡也完全放心。",
                ["将专业参数(60支贡缎)翻译为体感体验(顺滑不闷汗)", "突出 A 类母婴级认证强化安全背书"],
                0.90, 1,
            ),
            (
                "护肤套装敏感肌试用担忧与过敏包退承诺",
                "objection",
                "我是混干偏敏感肌，换季容易泛红，怕买了你们这套用着刺激。",
                "咱们这套主打的就是「0 酒精、0 香精、0 传统防腐剂」，核心成分是积雪草苷 + 神经酰胺，专门针对换季干痒泛红做修护。建议您拍礼盒装，里面额外附赠 3 天体验中样，您可以先拆中样耳后和局部试用，有任何不适正装未拆封直接全额退，完全零风险。",
                ["针对肤质痛点给出「三无」和修护成分说明", "推出「先试中样、正装未拆全额退」的零风险策略"],
                0.94, 1,
            ),
            (
                "老客户复购询价与会员权益激活",
                "sales",
                "上次买的四件套很好用，想再给爸妈买两套，老客户能便宜点吗？",
                "太感谢您的认可和信任啦！我看您已经是咱店里的金卡会员了，系统自动享 95 折，拍两套还能叠加满 600 减 80 的大额券，算下来每套比上次还划算 35 元。下单备注「老客回馈」我再申请给您多送一对同材质枕套！",
                ["真诚感谢复购并点出金卡身份尊享感", "帮客户直接算出折上折净省金额", "附赠高感知低成本赠品(枕套)加速成交"],
                0.88, 0,
            ),
            (
                "直播间与店铺价差质疑的解释话术",
                "objection",
                "刚才刷到你们直播间好像便宜 10 块钱，为什么直接进店贵了？",
                "您眼真尖！直播间那 10 元是平台限时发放的直播专享补贴券。没关系，我这边给您发一张同等力度的「专属老客隐藏券」，领完后价格和直播间一模一样，而且这里直接拍还能享受优先发货通道，不用在直播间抢库存。",
                ["坦诚说明补贴来源避免信任受损", "发放同力度专属券拉齐价格并给出「免抢货」优势"],
                0.86, 0,
            ),
            (
                "大促跨店满减凑单推荐话术",
                "closing",
                "我现在车里 178 元，还差 22 元满 200 减 30，有什么实用小件推荐吗？",
                "差 22 元凑满减最划算了！刚好您减 30 元相当于白拿一件小商品还倒省 8 块。推荐加购咱们家的 29 元新疆棉中筒袜（3双装）或者 25 元加厚洗衣袋，都是日常刚需高频回购款，凑完单整单只需付 173 元！",
                ["帮客户算清「凑单反而更省钱」的账", "精准推荐 25-30 元区间的高实用刚需凑单品"],
                0.87, 0,
            ),
            (
                "空气炸锅首次使用异味排查指引",
                "qa",
                "刚收到的空气炸锅第一次通电烤有点塑料味，是不是质量问题？",
                "您别担心，这是全新发热管表面出厂防氧化保护膜首次受热挥发的正常现象，不是塑料融化哦。建议空锅放几片柠檬皮或橘子皮，180°C 预热空烤 8 分钟，再用温水清洗炸篮，异味就会彻底消失，之后烤食物非常香。",
                ["先打消「塑料融化/质量问题」恐慌", "提供「柠檬皮 180°C 空烤 8 分钟」可操作除味方案"],
                0.85, 0,
            ),
        ]
        for idx, (scene, cat, says, resp, pts, conf, verified) in enumerate(articles):
            cur.execute(
                """INSERT INTO knowledge_articles
                (scene, scene_category, customer_says, recommended_response, key_points, embedding, source_chunk_id, source_session_id, source_type, confidence, is_verified, created_at)
                VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 'staging', ?, ?, ?)""",
                (scene, cat, says, resp, json.dumps(pts, ensure_ascii=False), f"demo-dialogue-{idx+1:03d}", conf, verified, _iso(10 - (idx % 9))),
            )

    # 4. Quizzes & Attempts (AI 考核)
    if cur.execute("SELECT COUNT(*) FROM quizzes").fetchone()[0] == 0:
        quizzes_data = [
            (
                "2026 春季高频价格异议实战考核",
                "objection",
                [
                    {"id": 1, "question": "客户发来竞品截图说「别家同款纯棉T恤才 69，你们 89 太贵了」，你会怎么回复？", "reference_answer": "先认同客户比价习惯，再用 260g 新疆长绒棉克重和双针防变形领口解释品质差异，最后提供 20 元优惠券与 7 天运费险消除顾虑。", "category": "objection", "difficulty": "medium"},
                    {"id": 2, "question": "客户表示「我是敏感肌怕用了你们护肤套装过敏」，如何打消顾虑并促成首单？", "reference_answer": "说明产品 0 酒精 0 香精及积雪草修护成分，推荐附带 3 天体验中样的礼盒，承诺先试中样、正装未拆封过敏全额退。", "category": "objection", "difficulty": "hard"},
                    {"id": 3, "question": "客户质疑「为什么直播间比店铺便宜 10 块」，怎么妥善承接？", "reference_answer": "解释 10 元为平台直播补贴券，同时直接发放同等力度的私域专属券拉齐价格，并强调当前下单无需抢库存、优先发货。", "category": "objection", "difficulty": "easy"},
                    {"id": 4, "question": "客户说「你们这四件套三百多太贵了，网上很多一百多的」，怎么体现高客单价值？", "reference_answer": "对比 60 支长绒棉贡缎与普通化纤/低支面料的透气度、耐洗度与 A 类母婴级认证，按每天使用成本折算高性价比。", "category": "objection", "difficulty": "medium"},
                ],
            ),
            (
                "临门一脚催付转化与凑单技巧测试",
                "closing",
                [
                    {"id": 1, "question": "客户选好商品后说「我先放购物车再想想」，如何自然推进下单？", "reference_answer": "尊重客户节奏，同时提醒专属券今晚 24 点失效与目标尺码库存告急，引导先锁单占库存并承诺发货前随时秒退。", "category": "closing", "difficulty": "medium"},
                    {"id": 2, "question": "客户购物车差 22 元满 200 减 30，怎么引导凑单提升连带率？", "reference_answer": "帮客户算清凑单后反而更省 8 元的账，精准推荐 25-29 元高频刚需单品（如纯棉袜或洗衣袋）直接给链接加购。", "category": "closing", "difficulty": "easy"},
                    {"id": 3, "question": "客户急着后天出差问「今天拍能不能明天到杭州」，如何顺势逼单？", "reference_answer": "确认杭州仓 16:00 前拍当天顺丰直发次日达，主动提供「加急优先打包」服务并引导立刻拍单回传单号。", "category": "closing", "difficulty": "medium"},
                ],
            ),
            (
                "商品咨询与精准选码推荐考核",
                "course",
                [
                    {"id": 1, "question": "客户 175cm / 142 斤纠结纯棉 T 恤买 L 还是 XL，给出你的推荐话术。", "reference_answer": "明确区分 L（修身利落）和 XL（微宽松舒适），结合微落肩版型说明不会显臃肿，再用运费险和极速闪换打消顾虑。", "category": "course", "difficulty": "easy"},
                    {"id": 2, "question": "客户问「蓝牙耳机能不能同时连 iPhone 和 Windows 电脑，怎么切降噪」？", "reference_answer": "确认支持 App 开启双设备并发连接与来电自动切换，说明长按右耳 2 秒循环切换降噪/通透/关闭模式。", "category": "course", "difficulty": "medium"},
                    {"id": 3, "question": "宽脚背客户想买运动鞋担心磨脚挤脚，如何专业建议？", "reference_answer": "建议拍大半码或优先选网面弹力鞋楦款，告知前掌加宽设计并附带室内试穿无磨损 7 天免费换码承诺。", "category": "course", "difficulty": "medium"},
                ],
            ),
            (
                "高难度售后安抚与老客复购运营",
                "followup",
                [
                    {"id": 1, "question": "客户把纯棉 T 恤误放烘干机导致缩水紧身，情绪不满要求处理，怎么回复？", "reference_answer": "第一时间安抚并温和提醒 40°C 以下洗晾建议，主动提出 7 天内免差价闪换 XL 且先发新件、包邮寄回。", "category": "followup", "difficulty": "hard"},
                    {"id": 2, "question": "空气炸锅首次通电客户反馈有塑料焦味怀疑残次品，怎么化解？", "reference_answer": "说明是新机发热管保护膜首次受热的正常现象，提供柠檬皮 180°C 空烤 8 分钟除味法并承诺若仍有异味包退换。", "category": "followup", "difficulty": "medium"},
                    {"id": 3, "question": "老客户夸产品好用想给家人复购并问折扣，如何最大化转化？", "reference_answer": "感谢认可并激活金卡 95 折+满减券叠加，算出净省金额，额外赠送同色小配件强化 VIP 专属感。", "category": "followup", "difficulty": "easy"},
                ],
            ),
        ]

        quiz_ids: list[int] = []
        for idx, (title, cat, qs) in enumerate(quizzes_data):
            cur.execute(
                """INSERT INTO quizzes (title, category, questions_json, question_count, status, created_at)
                VALUES (?, ?, ?, ?, 'generated', ?)""",
                (title, cat, json.dumps(qs, ensure_ascii=False), len(qs), _iso(9 - idx * 2)),
            )
            quiz_ids.append(cur.lastrowid)

        # Attempts (作答记录)
        attempts_data = [
            (
                quiz_ids[0],
                [
                    {"question_id": 1, "answer": "理解您对比价格！这款用的是 260g 新疆精梳长绒棉，双针领口洗十次也不变形。今天有 20 元专属券，折后 79 还送运费险，您先拍回去摸质感不满意免费退。"},
                    {"question_id": 2, "answer": "咱们这套 0 酒精 0 香精，含积雪草修护成分很适合敏感肌。礼盒里自带 3 天中样，您先试中样，正装没拆封过敏直接全额退。"},
                    {"question_id": 3, "answer": "直播间那 10 块是平台补贴券，我直接给您发一张 10 元隐藏券价格拉齐，现在拍还能优先发货不用抢。"},
                    {"question_id": 4, "answer": "60 支贡缎比 40 支细腻透气得多，而且是 A 类母婴级标准，天天贴身睡能用好几年，算下来每天不到几毛钱。"},
                ],
                [
                    {"question_id": 1, "score": 9.5, "feedback": "结构完整，先共情再摆面料克重数据，最后用券+运费险收口非常自然。", "is_reasonable": True},
                    {"question_id": 2, "score": 9.0, "feedback": "精准击中敏感肌顾虑，「先试中样再决定正装」方案转化力强。", "is_reasonable": True},
                    {"question_id": 3, "score": 9.0, "feedback": "化解价差质疑干脆利落，并补充了免抢货体验优势。", "is_reasonable": True},
                    {"question_id": 4, "score": 8.5, "feedback": "价值对比清晰，如能顺带引导拍两套叠大额券效果会更好。", "is_reasonable": True},
                ],
                90.0, 92.0, "整体话术非常扎实，异议化解节奏稳健，建议在收尾处多加一句明确引导拍单的动作指令。", "human_reviewed", 5,
            ),
            (
                quiz_ids[1],
                [
                    {"question_id": 1, "answer": "好的您慢慢看，不过新人 30 元券今晚 24 点过期，黑色 L 只剩 6 件了，建议先锁单，发货前随时能秒退。"},
                    {"question_id": 2, "answer": "差 22 块满 200 减 30 特别划算，加一双 29 元纯棉袜减完反而更便宜，我把链接发您。"},
                    {"question_id": 3, "answer": "下午 4 点前拍当天顺丰发货，明天中午前能到杭州，您拍完发我订单号我帮您备注加急。"},
                ],
                [
                    {"question_id": 1, "score": 8.5, "feedback": "稀缺性与零风险保障到位，措辞自然不生硬。", "is_reasonable": True},
                    {"question_id": 2, "score": 8.5, "feedback": "明确算出凑单省钱逻辑，推荐品价格贴合缺口。", "is_reasonable": True},
                    {"question_id": 3, "score": 8.5, "feedback": "时效承诺清楚，加急备注能明显提升即时付款率。", "is_reasonable": True},
                ],
                85.0, None, None, "ai_graded", 2,
            ),
            (
                quiz_ids[3],
                [
                    {"question_id": 1, "answer": "纯棉衣服不能烘干哦，不过 7 天内可以帮您换大一号 XL，我先给您把新码发出，旧的您寄回就行。"},
                    {"question_id": 2, "answer": "那是新机器加热管保护膜的味道，不是质量问题，您可以用柠檬皮 180 度烤 8 分钟去味。"},
                    {"question_id": 3, "answer": "欢迎老客户回来，您有金卡 95 折，下单备注老客我再送您一对枕套。"},
                ],
                [
                    {"question_id": 1, "score": 8.0, "feedback": "解决方案很给力，但开头第一句语气稍显生硬，建议先安抚情绪再科普洗涤方式。", "is_reasonable": True},
                    {"question_id": 2, "score": 8.0, "feedback": "原因解释与操作方法清晰，可补充「若仍不满意支持退换」做兜底。", "is_reasonable": True},
                    {"question_id": 3, "score": 7.5, "feedback": "提到了 95 折和赠品，但漏掉了帮客户算叠加满减券后的具体优惠金额。", "is_reasonable": True},
                ],
                78.3, 80.0, "核心方案都答对了，售后开场共情和算账细节还可以再细腻一点。", "human_reviewed", 1,
            ),
        ]
        for qid, u_ans, ai_eval, ai_s, h_s, h_fb, st, d_ago in attempts_data:
            cur.execute(
                """INSERT INTO quiz_attempts
                (quiz_id, user_answers_json, ai_evaluation_json, ai_total_score, human_score, human_feedback, status, created_at, submitted_at, graded_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    qid,
                    json.dumps(u_ans, ensure_ascii=False),
                    json.dumps(ai_eval, ensure_ascii=False),
                    ai_s, h_s, h_fb, st, _iso(d_ago, 2), _iso(d_ago, 1), _iso(d_ago),
                ),
            )

    # 5. Custom Conversations (对话数据)
    if cur.execute("SELECT COUNT(*) FROM custom_conversations").fetchone()[0] == 0:
        custom_convs = [
            (
                "纯棉T恤比价异议转高客单两件装",
                "展示如何用克重、领口工艺与两件叠加券将比价客户转化为连带成交。",
                "objection", "high", 1,
                "你是一位专业、真诚的服饰旗舰店金牌销售顾问，擅长用产品细节和权益算账化解比价异议。",
                [
                    {"role": "user", "content": "这件纯棉T恤怎么要 89 呀，别家看着一样的才 59"},
                    {"role": "assistant", "content": "理解您会货比三家！这款是 260g 新疆长绒精梳棉，比市面上 180g 薄款厚实很多、白T也不透，而且领口做了双针加密螺纹，机洗十次不容易松垮。今天领 20 元券单件 79，如果拍两件叠加满减算下来每件只要 69，性价比特别高。"},
                    {"role": "user", "content": "两件 69 一件的话还行，黑色和白色哪个更耐穿？"},
                    {"role": "assistant", "content": "黑色百搭显瘦，白色夏天配牛仔裤最清爽，90% 的老客都是黑白各入一件换着穿！您告诉我身高体重，我帮您把尺码一步配准，今天拍下还能顺丰优先发。"},
                ],
            ),
            (
                "运动鞋宽脚背选码与运费险促单",
                "针对宽脚背客户担心磨脚的痛点，精准推荐半码并用极速闪换打消顾虑。",
                "course", "high", 1,
                "你是一位熟悉鞋履版型的专业售前顾问，回答简洁贴心。",
                [
                    {"role": "user", "content": "我平时穿 42，但脚背比较高脚掌偏宽，这款运动鞋会不会挤脚？"},
                    {"role": "assistant", "content": "脚背高偏宽的话建议选 42.5 码更舒服！咱们这款前掌特意做了加宽微翘鞋楦，加上一体飞织透气网面不会勒脚背。下单自带运费险，在家地毯上试穿不合适 7 天内免费极速换码。"},
                    {"role": "user", "content": "那我拍 42.5 冰川白，什么时候发货？"},
                    {"role": "assistant", "content": "下午 4 点前付款今天就能发顺丰，预计明天下午送达，您拍好后我马上给您备注优先出库！"},
                ],
            ),
            (
                "敏感肌护肤礼盒中样试用零风险成交",
                "通过「三无成分 + 先试中样 + 过敏包退」化解高客单护肤品顾虑。",
                "sales", "high", 1,
                None,
                [
                    {"role": "user", "content": "换季脸颊容易发红脱皮，这套水乳我敏感肌能用吗？"},
                    {"role": "assistant", "content": "非常适合！这套专门针对换季屏障脆弱研发，0 酒精 0 香精，主打积雪草苷加三重神经酰胺修护。礼盒里额外配了 3 天量体验中样，您可以先拆中样试用，只要正装没拆封，有任何不适直接全额退，完全无风险。"},
                    {"role": "user", "content": "有中样试那我放心多了，现在拍有赠品吗？"},
                    {"role": "assistant", "content": "有的！今天拍礼盒除了 3 天中样，还加赠 2 片同系列修护面膜和便携化妆包，领券立减 70 到手 259 元，我现在把领券链接发给您。"},
                ],
            ),
            (
                "购物车未付款客户限时稀缺温和催付",
                "避免生硬催单，结合优惠券倒计时与库存提醒推动临门一脚。",
                "closing", "high", 1,
                None,
                [
                    {"role": "user", "content": "四件套浅灰色挺好看的，我先放购物车晚上再说吧"},
                    {"role": "assistant", "content": "好的您不急！友情提示一下，您刚才领的 60 元会员专享券今晚 24 点失效，而且 1.8 米浅灰这批现货只剩 5 套了。您也可以先锁单把优惠价占住，发货前不想要随时点取消秒退，这样最稳妥。"},
                    {"role": "user", "content": "行，那我先拍下来占着吧，明天能发吗？"},
                    {"role": "assistant", "content": "可以的！现在拍下明天一早第一批顺丰发出，收到后如果有任何问题随时找我。"},
                ],
            ),
            (
                "衣服误烘干缩水后的超预期售后处理",
                "高分售后示范：先安抚、后科普、再先发新码，成功挽回满意度。",
                "followup", "high", 1,
                None,
                [
                    {"role": "user", "content": "昨天刚洗完烘干，T恤缩水变紧了穿不了了怎么办"},
                    {"role": "assistant", "content": "亲别着急，高支纯棉碰到烘干机高温确实容易回缩，以后建议 40°C 以下轻柔机洗自然晾干。您还在 7 天保障期内，我直接帮您免费换大一号 XL！新衣服今天先发您，旧的您方便时原地址寄回就行，运费我们来出。"},
                    {"role": "user", "content": "你们售后这么好啊，那麻烦帮我发 XL 黑色吧"},
                    {"role": "assistant", "content": "已经为您登记极速闪换单啦，稍后单号会同步到聊天窗口，祝您穿着舒心！"},
                ],
            ),
            (
                "跨店满减凑单推荐提升客单价",
                "精准帮客户计算凑单收益并推荐高实用刚需小件。",
                "closing", "high", 1,
                None,
                [
                    {"role": "user", "content": "加购了一个 178 的耳机，还差 22 块满 200 减 30，怎么凑划算？"},
                    {"role": "assistant", "content": "差 22 元凑满减特别值！推荐加一份 25 元的耳机硅胶保护壳或 29 元三双装精梳棉袜，满减后整单实付只要 173～177 元，相当于白拿一件小商品还比单买耳机更便宜。"},
                    {"role": "user", "content": "太会算了哈哈，发我保护壳链接一起拍"},
                    {"role": "assistant", "content": "已发您链接，两个一起勾选中结算会自动扣减 30 元，有任何问题随时喊我！"},
                ],
            ),
            (
                "蓝牙耳机双设备连接与降噪模式解答",
                "标准售后技术答疑模板，清晰分步易理解。",
                "qa", "high", 1,
                None,
                [
                    {"role": "user", "content": "耳机怎么同时连笔记本和手机呀？开会时候老得重连"},
                    {"role": "assistant", "content": "很简单：1. 下载配套 App 并连上耳机；2. 在设备设置里打开「双设备连接」；3. 再用电脑蓝牙搜索配对即可。设置一次后以后自动双连，手机来电会自动切换过去，挂断自动回电脑。"},
                ],
            ),
            (
                "60支贡缎四件套面料支数科普",
                "将专业家纺术语转化为日常睡眠体感描述。",
                "knowledge", "medium", 1,
                None,
                [
                    {"role": "user", "content": "60支贡缎和40支纯棉有什么区别，夏天盖热不热？"},
                    {"role": "assistant", "content": "支数越高纱线越细密柔软，60 支贡缎摸起来有丝绸般的微凉顺滑感，透气排湿比普通 40 支更好，夏天在空调房盖非常清爽不粘身，而且机洗不易起球。"},
                ],
            ),
            (
                "常规发货快递查询回复（已归档旧模板）",
                "旧版通用物流模板，留作禁用状态对照样本。",
                "followup", "medium", 0,
                None,
                [
                    {"role": "user", "content": "请问发什么快递？"},
                    {"role": "assistant", "content": "默认发中通或顺丰，江浙沪一般次日达，其他地区 2-3 天左右送达。"},
                ],
            ),
        ]
        for idx, (title, desc, cat, qual, active, sys_p, turns) in enumerate(custom_convs):
            cur.execute(
                """INSERT INTO custom_conversations
                (conversation_json, category, quality, system_prompt, title, description, tags, source, created_by, created_at, updated_at, is_active)
                VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 'admin', ?, ?, ?)""",
                (
                    json.dumps(turns, ensure_ascii=False),
                    cat, qual, sys_p, title, desc,
                    "manual" if idx % 2 == 0 else "ai_generated",
                    _iso(12 - idx), _iso(10 - idx), active,
                ),
            )

    # 6. Staging Conversations status distribution (for AdminView + ExportView)
    staging_rows = cur.execute(
        "SELECT id, auto_category, auto_flags, cleaned_text, auto_question, auto_answer, status FROM staging_conversations ORDER BY id"
    ).fetchall()
    approved_count = sum(1 for r in staging_rows if r["status"] == "approved")
    if staging_rows and approved_count < 8:
        cats = ["sales", "course", "objection", "closing", "followup", "qa", "knowledge"]
        for idx, row in enumerate(staging_rows):
            sid = row["id"]
            cat = row["auto_category"] or cats[idx % len(cats)]
            flags = {}
            if row["auto_flags"]:
                try:
                    flags = json.loads(row["auto_flags"]) if isinstance(row["auto_flags"], str) else dict(row["auto_flags"])
                except Exception:
                    flags = {}
            if idx < 10:
                if idx < 3:
                    flags["human_edited"] = True
                cur.execute(
                    """UPDATE staging_conversations
                    SET status = 'approved',
                        human_category = COALESCE(human_category, ?),
                        human_notes = CASE WHEN ? < 3 THEN '已人工精修话术口径，符合知识库与微调标准' ELSE human_notes END,
                        auto_flags = ?,
                        reviewed_by = 'admin',
                        reviewed_at = ?
                    WHERE id = ?""",
                    (cat, idx, json.dumps(flags, ensure_ascii=False), _iso(2, idx), sid),
                )
            elif idx >= len(staging_rows) - 3:
                cur.execute(
                    """UPDATE staging_conversations
                    SET status = 'rejected',
                        human_notes = '对话过短或属于无效寒暄，不入库',
                        reviewed_by = 'admin',
                        reviewed_at = ?
                    WHERE id = ?""",
                    (_iso(1, idx), sid),
                )

    # 7. Knowledge Chunks (RAG indexed slices)
    if cur.execute("SELECT COUNT(*) FROM knowledge_chunks").fetchone()[0] == 0:
        approved_stagings = cur.execute(
            "SELECT id, session_id, cleaned_text, auto_question, human_question, human_category, auto_category, start_time, end_time FROM staging_conversations WHERE status = 'approved' LIMIT 10"
        ).fetchall()
        for idx, st in enumerate(approved_stagings):
            topic = st["human_question"] or st["auto_question"] or f"高质量销售示范片段 #{idx + 1}"
            cat = st["human_category"] or st["auto_category"] or "sales"
            cur.execute(
                """INSERT INTO knowledge_chunks
                (topic_summary, content_block, embedding, source_ids, session_id, start_time, end_time, keywords, entities, chunk_type, created_at)
                VALUES (?, ?, NULL, ?, ?, ?, ?, ?, '[]', ?, ?)""",
                (
                    topic[:200],
                    st["cleaned_text"] or "",
                    json.dumps([st["id"]]),
                    st["session_id"],
                    st["start_time"],
                    st["end_time"],
                    json.dumps([cat, "高转化话术"], ensure_ascii=False),
                    cat,
                    _iso(1, idx),
                ),
            )

    conn.commit()
    summary = {
        t: cur.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
        for t in [
            "students",
            "student_report_bindings",
            "materials",
            "knowledge_articles",
            "quizzes",
            "quiz_attempts",
            "custom_conversations",
            "staging_conversations",
            "knowledge_chunks",
        ]
    }
    staging_dist = dict(
        cur.execute("SELECT status, COUNT(*) FROM staging_conversations GROUP BY status").fetchall()
    )
    conn.close()
    print("[SEED COMPLETE]", json.dumps({"counts": summary, "staging_by_status": staging_dist}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--db",
        default=str(PROJECT_ROOT / "backend" / "workspace-demo.sqlite"),
        help="Path to SQLite database to populate",
    )
    args = parser.parse_args()
    generate_demo_svgs()
    seed_db(args.db)


if __name__ == "__main__":
    main()
