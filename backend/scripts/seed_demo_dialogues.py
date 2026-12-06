# -*- coding: utf-8 -*-
"""用各不相同的完整会话替换演示列表。重复执行会先删掉旧的 demo-dialogue。"""
import sys
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))
load_dotenv(BACKEND_ROOT / ".env")

from app.models.chat import RawChat, Session
from app.models.database import get_session_local
from app.services.ecom_corpus import AGENT_NAME, AGENT_WXID, DEMO_DIALOGUE_PREFIX

BASE_TS = 1762100000

# False 是客户，True 是客服。每条自己开口、自己收尾，不套同一句式。
SCRIPTS = [
    ("周敏", "商品咨询", [
        (False, "在吗 黑色那件短袖还有L吗"),
        (True, "在的，L还剩3件"),
        (False, "我身高168 体重130 会不会紧"),
        (True, "这个版偏宽松，168穿L刚好，肩不会顶"),
        (False, "面料会透吗 我里面不想穿打底"),
        (True, "黑色不透。浅色那件才会透，您要黑色就不用打底"),
        (False, "行 我先拍一件试试"),
        (True, "拍下我给您备注优先发。不合适吊牌别剪，七天能换"),
        (False, "拍了 地址是杭州滨江"),
        (True, "看到了，今天下午发出，顺丰"),
    ]),
    ("陈磊", "价格", [
        (False, "耳机那个白色的，直播间说199，链接怎么是259"),
        (True, "链接标价是259，直播价要进直播间购物袋才会变成199"),
        (False, "我都退出去了 还能改吗"),
        (True, "您把订单提交别付款，我这边改成199"),
        (False, "提交了 订单尾号8821"),
        (True, "改好了，您刷新看看"),
        (False, "对了 是199。赠品还有吗"),
        (True, "耳帽还在，跟耳机一个包裹"),
        (False, "付了"),
        (True, "收到钱了，今天出库"),
    ]),
    ("林晓", "物流", [
        (False, "我单号SF1022开头那个，显示到成都三天了没人送"),
        (True, "我联系网点看一下，您电话是订单上这个吗"),
        (False, "是，138尾号6621，白天在医院值班接不到"),
        (True, "网点说昨天打过两次没人接。我让他们改放驿站"),
        (False, "放哪个驿站"),
        (True, "科华路菜鸟，取件码出来会短信给您"),
        (False, "行吧 别再送上门了"),
        (True, "已经备注了，今晚前入站。入站我再跟您说一声"),
        (False, "好 谢谢"),
        (True, "应该的。拿到要是外箱破了您拍照，我帮您看"),
    ]),
    ("赵婷", "退换货", [
        (False, "鞋子到了 42码顶脚"),
        (True, "这双鞋头偏窄。您脚背高的话，换43会好走一点"),
        (False, "我平时就42，43会不会大"),
        (True, "这款大半码刚刚好。鞋盒别扔，吊牌留着"),
        (False, "那换43。来回运费谁出"),
        (True, "质量问题我们出。您寄中通到付就行，地址我发您"),
        (False, "寄了 单号ZT665544"),
        (True, "记下了。仓库一签收就发43，不用再付钱"),
        (False, "大概几天"),
        (True, "您在南京，来回加起来四五天。新单号我补在这儿"),
    ]),
    ("孙浩", "退款", [
        (False, "炸锅盖子裂了 我拍了照"),
        (True, "看到了，盖子沿上那道缝。这单给您退，不用寄回锅"),
        (False, "锅我留下？盖子呢"),
        (True, "锅您留着用。盖子我们补发一个，退您30块补偿"),
        (False, "我想整单退了 懒得等盖子"),
        (True, "也行。实付239原路退，锅您找个纸箱寄回，运费我们承担"),
        (False, "寄回太麻烦 就补盖子吧"),
        (True, "好，盖子单独发顺丰，30块补偿今天退"),
        (False, "退到支付宝？"),
        (True, "对，原支付账户。盖子单号出来我发您"),
    ]),
    ("吴倩", "赠品", [
        (False, "四件套那个，页面写送枕套，我购物车里没看见"),
        (True, "枕套是拍下后仓库塞的，购物车不显示"),
        (False, "会不会漏"),
        (True, "我给这单备注了。1.8米那款送一对枕套"),
        (False, "我要的是灰色不是图片上的蓝灰"),
        (True, "灰色有货。您别拍主图那个蓝色"),
        (False, "拍灰色了"),
        (True, "看到了，备注已经写上枕套。今天发出"),
        (False, "地址南京江宁"),
        (True, "地址对的。发出后单号在订单里"),
    ]),
    ("郑凯", "商品咨询", [
        (False, "咖啡豆是深烘还是浅烘"),
        (True, "这袋454克是中深烘，偏巧克力，不酸"),
        (False, "我磨espresso 细度大概多少"),
        (True, "意式的话磨到细砂糖那样。手冲别用这袋，会苦"),
        (False, "保质期到几月"),
        (True, "这批烘的是3月12日，建议两个月内喝完"),
        (False, "行 我先来一袋"),
        (True, "拍下备注别跟茶叶放一起，仓库会单独包"),
        (False, "拍了"),
        (True, "好，厦门的话一般三天。豆子怕潮，收到别放冰箱"),
    ]),
    ("何琳", "价格", [
        (False, "水杯两个颜色，白色和绿色差十块？"),
        (True, "白色是旧款在清，59。绿色是新盖，79"),
        (False, "盖子能通用吗 我想要白的杯绿的盖"),
        (True, "不通用，卡口不一样，硬换会漏"),
        (False, "那我要白色。能再便宜点不"),
        (True, "59已经是清仓价了，再低库存系统不让改"),
        (False, "算了 就白色"),
        (True, "好。这个没有礼盒，就是杯子加一个杯刷"),
        (False, "杯刷我不用可以不带吗"),
        (True, "可以，我备注不放杯刷。武汉地址今晚能发出"),
    ]),
    ("冯雪", "物流", [
        (False, "快递电话说我地址不详，退回了"),
        (True, "订单上是西安雁塔，门牌只写了小区名，确实会退"),
        (False, "3号楼2单元1402 我补上"),
        (True, "收到。货还在西安网点，我让他们别退回杭州"),
        (False, "今天还能送吗"),
        (True, "网点说重新派要明天。今天车已经出去了"),
        (False, "明天上午我在家"),
        (True, "我备注了明天上午联系您再送，电话用这个"),
        (False, "别放驿站 有易碎"),
        (True, "写上了当面签收，不放驿站"),
    ]),
    ("蒋涛", "退换货", [
        (False, "耳机右耳没声音"),
        (True, "先充电十分钟再试。还是没有的话我给您换，不用您查那么多"),
        (False, "充了 还是只有左耳"),
        (True, "那就是机子问题。您不用寄回，拍照订单页我直接补发一只新的"),
        (False, "发了"),
        (True, "看到了。新的明天发出，坏的您留着，快递员上门时一起拿走"),
        (False, "上门我可能不在"),
        (True, "那您放到前台，备注取件。新耳机照常寄到家"),
        (False, "行"),
        (True, "单号明天这个点前我发您。这段时间先用左耳将就一下"),
    ]),
    ("沈月", "退款", [
        (False, "护肤套装跟我脸上过敏了 想退"),
        (True, "先别用了。是擦完发红还是起小疹子"),
        (False, "起疹子，下巴这里"),
        (True, "照片我看到了。这套不适合您，整单退，剩下的乳液也别用"),
        (False, "拆开了还能退吗"),
        (True, "过敏给退。您把没用完的寄回就行，运费我们出"),
        (False, "钱退多少"),
        (True, "实付259全退，签收后原路回去"),
        (False, "我让同事明天帮我寄"),
        (True, "可以。单号发我即可，我跟到账再回复您"),
    ]),
    ("韩冰", "商品咨询", [
        (False, "瑜伽垫10毫米和8毫米差在哪"),
        (True, "10毫米跪着不顶膝盖，卷起来更重。8毫米好带，保护差一点"),
        (False, "我膝盖不好 就10的吧 家里地板是瓷砖"),
        (True, "瓷砖用10毫米合适。这款背面有纹路，不会滑"),
        (False, "有味道吗 我孩子在家"),
        (True, "开箱有一点橡胶味，阳台晾一晚会淡。不是刺鼻那种"),
        (False, "那我拍灰色10毫米"),
        (True, "好。垫子不能折，快递是长纸箱，您门口放得下吗"),
        (False, "放得下"),
        (True, "那按这个地址发。到了先铺开晾，别直接卷着放柜里"),
    ]),
    ("杨帆", "价格", [
        (False, "充电宝我看测评说虚标"),
        (True, "这款标的20000，实际能充满手机三次左右，做不到实验室那种满充"),
        (False, "那你们页面别写20000啊"),
        (True, "电芯容量是20000，输出会有损耗。这个我跟您说清楚，您再决定拍不拍"),
        (False, "我出差用 飞机能带吗"),
        (True, "能带。额定没超过100瓦时，登机没问题"),
        (False, "我再想想 先不拍"),
        (True, "行。链接我放这儿，您想好了直接拍，不用再问容量"),
        (False, "谢了 说实话的不多"),
        (True, "不客气。不合适就不买，比买回去退省事"),
    ]),
    ("朱莉", "物流", [
        (False, "两件衣服分两个快递？我只下了一单"),
        (True, "T恤在杭州仓，裤子在广州仓，系统拆成两个包"),
        (False, "运费不是只收了一次吗"),
        (True, "运费不补。两个都是我们包邮"),
        (False, "裤子那个到哪了"),
        (True, "广州那个已经到成都，今天派。杭州那个明天到"),
        (False, "那我今天只能先拿裤子"),
        (True, "对。杭州包明天短信给您，不是丢件"),
        (False, "知道了"),
        (True, "裤子先试。要是码不对，等上衣到了一起换也行"),
    ]),
    ("秦朗", "退换货", [
        (False, "绘本有一本折页，别的都好"),
        (True, "哪一本，封面发我，我单独补这一本"),
        (False, "《月亮忘记了》 角是皱的"),
        (True, "这本有库存。整套您留着，我只补这一册"),
        (False, "不用退钱？"),
        (True, "不用退。补发不收费"),
        (False, "那地址还是原来的"),
        (True, "按原订单寄。明天跟别的货一起走，不单走快递费"),
        (False, "孩子已经在看别的了 这本先空着"),
        (True, "空着就行，补的到了直接塞回去。有问题再找我"),
    ]),
    ("许晴", "商品咨询", [
        (False, "空气炸锅4升 三口之家够不够"),
        (True, "做两个人的菜够。炸整只鸡会挤，鸡腿排三个没问题"),
        (False, "涂层掉了怎么办 我看评论有人说"),
        (True, "正常用不会掉。金属铲别用，用硅胶夹。掉了一年内我们换锅胆"),
        (False, "功率大吗 宿舍能用吗"),
        (True, "1400瓦，宿舍线路老的话会跳闸。出租屋一般没问题"),
        (False, "我家是出租屋 那我买"),
        (True, "拍4升白色。插头是三脚的，您排插如果是两孔要另配"),
        (False, "排插是三孔"),
        (True, "那直接用。食谱在盒里，先从薯条试，别一上来炸排骨"),
    ]),
    ("吕晨", "价格", [
        (False, "会员价和直播价哪个低"),
        (True, "您是金卡的话，会员价比直播价再少5块。这件T恤会员价84"),
        (False, "我页面上看不到会员价"),
        (True, "得登录购买那个账号。您现在这个号是新注册的，不是金卡那个"),
        (False, "金卡是我老婆的号"),
        (True, "用她的号拍，或者您把链接发她。我改不了跨账号的价"),
        (False, "那我让她拍 你别发我这个号"),
        (True, "不发。她拍的时候备注您的尺寸，黑色L"),
        (False, "她说拍好了"),
        (True, "我看到那单了，84元，备注黑色L，按她地址发"),
    ]),
    ("马丽", "物流", [
        (False, "驿站说没我的件 短信却写已代收"),
        (True, "代收点有时候先扫码后上架。您问的是科华路那个吗"),
        (False, "我问的是小区北门。短信没写名字"),
        (True, "单号后四位7731在北门妈妈驿站，货架B-12，不是科华路"),
        (False, "我去北门看过 老板说没有"),
        (True, "可能压在后面。我让快递员拍照货架，五分钟内发您"),
        (False, "照片里有，在纸箱底下"),
        (True, "您现在回去还能取。取件码用短信里那串，别用我发的图"),
        (False, "取到了 箱子是扁的"),
        (True, "扁的先拆看。衣服折了能烫，要是拉链断了您再找我换"),
    ]),
    ("高远", "退款", [
        (False, "下错色了 我要黑的拍成灰的"),
        (True, "还没出库的话能改。您订单是今天10点那个吗"),
        (False, "对 还显示待发货"),
        (True, "我拦住了。灰色退掉，您重新拍黑色，差价没有，都是89"),
        (False, "原来的款什么时候退"),
        (True, "拦截成功后退原路，一般明天到账。黑色我现在就让仓库拣"),
        (False, "会不会两个都发出去"),
        (True, "不会。灰色那单我标了取消，系统里已经是关闭"),
        (False, "黑色什么时候发"),
        (True, "今天的班车赶上了，晚上发出。您只付这一单就行"),
    ]),
    ("丁薇", "商品咨询", [
        (False, "给我爸买护膝 他70了 这个加压的会不会勒"),
        (True, "这款是轻压，不是运动那种死勒。爸要是静脉曲张，别买加压款"),
        (False, "没有曲张 就是上楼膝盖响"),
        (True, "那轻压可以。尺码按小腿最粗的地方量，别按裤码"),
        (False, "我量不了 他不让量"),
        (True, "粗略的话，平时穿L裤子就买L。松了可以退，紧了别硬穿"),
        (False, "先买L 地址写我的 我带回去"),
        (True, "写您的地址就行。包装是普通纸盒，看不出来是护膝"),
        (False, "最好看不出来"),
        (True, "外箱只有店名，没有商品名。到了您再带"),
    ]),
    ("曹宇", "价格", [
        (False, "公司要开发票 能开专票吗"),
        (True, "能。普票专票都有，您把抬头和税号发我"),
        (False, "抬头是杭州市启明贸易 税号我等下发"),
        (True, "专票要地址电话和开户行，一起发全"),
        (False, "税号9133开头那串，开户行杭州银行留下支行"),
        (True, "收到。这单咖啡豆是食品，专票类目开食品，不是办公用品"),
        (False, "财务说可以"),
        (True, "那我提交。电子专票发到订单邮箱，纸质不邮"),
        (False, "邮箱是finance@qiming.test 别发我私人邮箱"),
        (True, "只发这个。开出来我把发票号回您，方便财务入账"),
    ]),
    ("彭佳", "物流", [
        (False, "我改地址改晚了 已经到老地址了"),
        (True, "老地址还有人收吗"),
        (False, "是以前的室友 她说可以先代收"),
        (True, "那就让她先拿着，您今天去取最稳。改派再走一天"),
        (False, "她下班才在 我现在过去扑空"),
        (True, "您跟她约个时间。快递员不会在那儿等您"),
        (False, "约了晚上七点"),
        (True, "我备注代收人不要拆。您取的时候看封条"),
        (False, "取到了 封条是好的"),
        (True, "那就没被拆。这单我帮您结掉，后面的件都按新地址"),
    ]),
    ("宋楠", "退换货", [
        (False, "床品色差很大 图片是暖灰 实物发青"),
        (True, "您是在日光下看的还是黄光灯"),
        (False, "窗边看的 就是青"),
        (True, "这批灰色确实偏冷。您要是不能接受，我给您换暖灰，有一床现货"),
        (False, "换。这床我还没铺"),
        (True, "别铺。整套塞回原包装，枕套也放回去"),
        (False, "枕套我拆了一个"),
        (True, "拆了也能换。只要没水洗、没沾上味道"),
        (False, "没有洗"),
        (True, "那寄回即可。暖灰明天先给您发出，不用等退件到了再发"),
    ]),
    ("董倩", "退款", [
        (False, "第二次买了 味道跟上次不一样"),
        (True, "上次是2月那批，这袋是4月烘的，同样的豆子火候深了一点"),
        (False, "我就是冲上次的味道来的"),
        (True, "那这袋不适合您。未开封我给您退，开封了也能退一半"),
        (False, "开了一点 磨了20克"),
        (True, "退您实付的一半，34块。剩下的您留着做冰美式还行，热的会苦"),
        (False, "一半就一半吧"),
        (True, "今天退。下次您要2月那种，跟我说批次，我帮您看还有没有"),
        (False, "还有吗"),
        (True, "仓库还剩6袋，我给您留两袋到周五。您决定买再拍"),
    ]),
    ("袁野", "商品咨询", [
        (False, "T恤能机洗吗"),
        (True, "能。反过来洗，40度以下，别跟牛仔一起"),
        (False, "烘干呢"),
        (True, "别烘干，会缩一圈。晾干就行"),
        (False, "我已经烘干了 现在紧了"),
        (True, "缩了的话七天内还能换大一号。您别再洗了"),
        (False, "换XL 我原来买的L"),
        (True, "可以。L寄回，XL我先发"),
        (False, "寄回地址发我"),
        (True, "发您了。XL按原地址走，您不用再付"),
    ]),
]


def build_dialogues():
    dialogues = []
    for index, (name, category, turns) in enumerate(SCRIPTS):
        assert turns[0][0] is False and turns[-1][0] is True
        assert len(turns) >= 8
        dialogues.append({
            "session_id": f"{DEMO_DIALOGUE_PREFIX}{index + 1:03d}",
            "name": name,
            "category": category,
            "turns": turns,
        })
    openings = [item["turns"][0][1] for item in dialogues]
    endings = [item["turns"][-1][1] for item in dialogues]
    assert len(openings) == len(set(openings))
    assert len(endings) == len(set(endings))
    return dialogues


def main() -> None:
    db = get_session_local()()
    try:
        old_ids = [
            row[0]
            for row in db.query(Session.session_id).filter(
                Session.session_id.like(f"{DEMO_DIALOGUE_PREFIX}%")
            )
        ]
        if old_ids:
            db.query(RawChat).filter(RawChat.session_id.in_(old_ids)).delete(synchronize_session=False)
            db.query(Session).filter(Session.session_id.in_(old_ids)).delete(synchronize_session=False)
            db.commit()
        inserted = 0
        for offset, item in enumerate(build_dialogues()):
            start = BASE_TS + offset * 900
            messages = []
            for turn_index, (is_agent, text) in enumerate(item["turns"]):
                messages.append(RawChat(
                    local_id=turn_index + 1,
                    session_id=item["session_id"],
                    sender_wxid=AGENT_WXID if is_agent else f"demo-customer-{offset + 1:03d}",
                    sender_name=AGENT_NAME if is_agent else item["name"],
                    content=text,
                    msg_type=1,
                    is_sender=is_agent,
                    timestamp=start + turn_index * 45,
                    extra_data={"source": "demo-dialogue", "scene": item["category"]},
                    source_db="DEMO",
                    status="pending",
                    auto_category=item["category"],
                ))
            db.add(Session(
                session_id=item["session_id"],
                display_name=item["name"],
                is_chatroom=False,
                last_message=item["turns"][-1][1],
                last_time=start + (len(item["turns"]) - 1) * 45,
                message_count=len(item["turns"]),
            ))
            db.add_all(messages)
            inserted += 1
        db.commit()
    finally:
        db.close()
    print(f"[DONE] 已换成 {inserted} 条不一样的完整对话")


if __name__ == "__main__":
    main()
