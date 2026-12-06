# -*- coding: utf-8 -*-
"""写入面试演示用的客户档案和素材记录。重复执行不会再插同一批订单号。"""
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))
load_dotenv(BACKEND_ROOT / ".env")

from app.models.chat import Material
from app.models.database import get_session_local
from app.models.student import Student
from app.models.student_report_binding import StudentReportBinding

ORDER_PREFIX = "EC-DEMO-"
MATERIAL_PREFIX = "demo-ecom-"

SURNAMES = list("赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜")
GIVEN = ["子轩", "雨桐", "浩然", "思远", "欣怡", "俊杰", "梦琪", "博文", "雅婷", "天宇", "诗涵", "明哲", "嘉怡", "宇轩", "若曦", "俊熙"]
PRODUCTS = [
    ("纯棉T恤", "黑色 / L", "129", "89"),
    ("运动鞋", "42码", "399", "299"),
    ("蓝牙耳机", "白色", "259", "199"),
    ("不锈钢水杯", "500ml", "79", "59"),
    ("床品四件套", "1.8米", "469", "329"),
    ("护肤套装", "混合肌", "329", "259"),
    ("空气炸锅", "4升", "299", "239"),
    ("儿童绘本", "全8册", "128", "99"),
    ("咖啡豆", "454克", "89", "69"),
    ("瑜伽垫", "10毫米", "109", "79"),
    ("充电宝", "20000毫安", "149", "119"),
    ("帆布包", "米白色", "69", "49"),
]
SHOPS = ["旗舰店", "专营店", "企业店", "直播间"]
LEVELS = ["新客", "银卡", "金卡", "黑卡"]
CITIES = ["杭州", "成都", "深圳", "武汉", "西安", "南京", "青岛", "长沙", "苏州", "厦门"]
SPECS_EXTRA = ["默认", "加购礼盒", "顺丰到付"]

PRODUCT_DOCS = [
    ("纯棉T恤尺码表", ["尺码", "T恤"]),
    ("运动鞋尺码对照", ["尺码", "鞋"]),
    ("蓝牙耳机使用说明", ["耳机", "说明"]),
    ("不锈钢水杯保养", ["水杯", "保养"]),
    ("四件套洗涤说明", ["四件套", "洗涤"]),
    ("护肤套装成分表", ["护肤", "成分"]),
    ("空气炸锅食谱", ["空气炸锅"]),
    ("儿童绘本目录", ["绘本"]),
    ("咖啡豆烘焙日期说明", ["咖啡"]),
    ("瑜伽垫材质说明", ["瑜伽垫"]),
    ("充电宝安全须知", ["充电宝"]),
    ("帆布包容量说明", ["帆布包"]),
    ("满减活动规则", ["满减", "活动"]),
    ("七天无理由退货说明", ["退货"]),
    ("发货时效说明", ["发货", "物流"]),
    ("会员价说明", ["会员", "价格"]),
]
POSTER_THEMES = ["满减", "会员日", "新品", "限时价", "直播福利", "清仓", "赠品", "包邮", "换季", "返场"]
POSTERS = [
    (f"{PRODUCTS[index % len(PRODUCTS)][0]}{POSTER_THEMES[index % len(POSTER_THEMES)]}海报", [POSTER_THEMES[index % len(POSTER_THEMES)]])
    for index in range(40)
]


def build_customers(count: int = 120) -> list[Student]:
    rows = []
    for index in range(count):
        product, spec, list_price, deal_price = PRODUCTS[index % len(PRODUCTS)]
        status_slot = index % 10
        if status_slot < 5:
            status = "active"
            sold_price = None
            sold_date = None
        elif status_slot < 8:
            status = "graduated"
            sold_price = deal_price
            sold_date = f"2026-{(index % 9) + 1:02d}-{(index % 27) + 1:02d}"
        else:
            status = "dropped"
            sold_price = None
            sold_date = None
        rows.append(Student(
            name=f"{SURNAMES[(index // len(GIVEN)) % len(SURNAMES)]}{GIVEN[index % len(GIVEN)]}",
            channel="抖音" if index % 3 == 0 else "微信",
            job_title=spec if index % 4 else SPECS_EXTRA[index % len(SPECS_EXTRA)],
            pre_salary=list_price,
            post_salary=sold_price,
            city=CITIES[index % len(CITIES)],
            education=SHOPS[index % len(SHOPS)],
            graduation_cohort=LEVELS[index % len(LEVELS)],
            enroll_date=f"2026-{(index % 6) + 1:02d}-{(index % 27) + 1:02d}",
            graduation_date=sold_date,
            phone=f"138{index:08d}"[:11],
            douyin_order=f"{ORDER_PREFIX}{index + 1:04d}",
            class_name=product,
            status=status,
        ))
    return rows


def build_materials() -> list[Material]:
    rows = []
    for index, (title, tags) in enumerate(PRODUCT_DOCS):
        rows.append(Material(
            filename=f"{title}.pdf",
            stored_name=f"{MATERIAL_PREFIX}doc-{index + 1:02d}.pdf",
            file_size=180000 + index * 1000,
            file_type="application/pdf",
            category="course",
            title=title,
            description="面试演示用商品资料",
            remark=title,
            tags=tags,
            uploaded_by="demo",
        ))
    for index, (title, tags) in enumerate(POSTERS):
        rows.append(Material(
            filename=f"{title}.png",
            stored_name=f"{MATERIAL_PREFIX}poster-{index + 1:02d}.png",
            file_size=240000 + index * 1000,
            file_type="image/png",
            category="report",
            title=title,
            description="面试演示用活动海报，没有云端原图",
            remark=title,
            tags=tags,
            uploaded_by="demo",
        ))
    return rows


def main() -> None:
    db = get_session_local()()
    try:
        existing_orders = {
            row[0]
            for row in db.query(Student.douyin_order).filter(Student.douyin_order.like(f"{ORDER_PREFIX}%"))
        }
        customers = [row for row in build_customers() if row.douyin_order not in existing_orders]
        if customers:
            db.add_all(customers)
            db.commit()
        existing_files = {
            row[0]
            for row in db.query(Material.stored_name).filter(Material.stored_name.like(f"{MATERIAL_PREFIX}%"))
        }
        materials = [row for row in build_materials() if row.stored_name not in existing_files]
        if materials:
            db.add_all(materials)
            db.commit()

        posters = db.query(Material).filter(
            Material.stored_name.like(f"{MATERIAL_PREFIX}poster-%"),
            Material.category == "report",
        ).order_by(Material.id).all()
        sold = db.query(Student).filter(
            Student.douyin_order.like(f"{ORDER_PREFIX}%"),
            Student.status == "graduated",
        ).order_by(Student.id).all()
        bound = 0
        for index, student in enumerate(sold):
            if not posters:
                break
            poster = posters[index % len(posters)]
            already = db.query(StudentReportBinding).filter(
                StudentReportBinding.student_id == student.id,
                StudentReportBinding.material_id == poster.id,
            ).first()
            taken = db.query(StudentReportBinding).filter(
                StudentReportBinding.material_id == poster.id,
            ).first()
            if already or (taken and taken.student_id != student.id):
                continue
            db.add(StudentReportBinding(
                student_id=student.id,
                material_id=poster.id,
                is_primary=True,
            ))
            student.main_report_material_id = poster.id
            bound += 1
        db.commit()
        print(
            f"[DONE] 新客户 {len(customers)}，新素材 {len(materials)}，"
            f"新绑定成交凭证 {bound}"
        )
    finally:
        db.close()


if __name__ == "__main__":
    main()
