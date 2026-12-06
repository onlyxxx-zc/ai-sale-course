# -*- coding: utf-8 -*-
import json
import os
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from pgvector.sqlalchemy import Vector


@compiles(JSONB, "sqlite")
def _compile_jsonb_sqlite(element, compiler, **kwargs):
    return "JSON"


@compiles(Vector, "sqlite")
def _compile_vector_sqlite(element, compiler, **kwargs):
    return "TEXT"

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from app.models.chat import Base, Contact, KnowledgeChunk, RawChat, Session as ChatSession, StagingConversation
from app.models.student import Student
from app.routers.chats import MIN_TIMESTAMP, get_sessions
from app.routers.export import _format_staging_item
from app.services.ecom_corpus import (
    ORDER_AFTERSALE_SCENES,
    PRESALE_SCENES,
    QINGSHAN_AS_FILE,
    QINGSHAN_CS_FILE,
    QUALITY_SCENES,
    SHOP_SOURCE,
    VISIBLE_TIMESTAMP_BASE,
    iter_qingshan_records,
    iter_shop_records,
)
from app.services.ecom_import import clear_course_tables, corpus_jobs, import_corpus_files, import_records
from app.services.knowledge import KnowledgeBuilder
from app.services.weflow_import import ingest_weflow_messages, parse_weflow_upload


class EcomCorpusTests(unittest.TestCase):
    def test_shop_line_keeps_reply_and_drops_system(self):
        raw = json.dumps({
            "messages": [
                {"role": "system", "content": "你是一个专业的电商客服。"},
                {"role": "user", "content": "好的谢谢哦"},
                {"role": "assistant", "content": "不客气哦"},
            ]
        }, ensure_ascii=False)
        numbered = list(iter_shop_records([raw], "train_clean_v2_small.jsonl"))

        self.assertEqual(len(numbered), 1)
        line_no, record = numbered[0]
        self.assertEqual(line_no, 1)
        self.assertEqual(record.user_text, "好的谢谢哦")
        self.assertNotEqual(record.display_name, "好的谢谢哦")
        self.assertTrue(record.display_name.endswith("雨桐"))
        self.assertEqual(record.agent_text, "不客气哦")
        self.assertIsNone(record.auto_category)
        self.assertEqual(record.extra["source"], SHOP_SOURCE)
        self.assertNotIn("scene", record.extra)
        self.assertNotIn("tone", record.extra)
        self.assertFalse(record.user_time < MIN_TIMESTAMP)
        self.assertGreater(record.agent_time, record.user_time)
        self.assertEqual(record.session_id, "train_clean_v2_small.jsonl#1")

    def test_blank_lines_do_not_take_a_number(self):
        raw = json.dumps({
            "messages": [
                {"role": "user", "content": "两种是一样的吗"},
                {"role": "assistant", "content": "一样的呢就是数量不同哦亲"},
            ]
        }, ensure_ascii=False)
        numbered = list(iter_shop_records(["\n", raw, "  ", raw], "dev_clean_v2.jsonl"))

        self.assertEqual([item[0] for item in numbered], [1, 2])
        self.assertEqual(numbered[1][1].session_id, "dev_clean_v2.jsonl#2")

    def test_qingshan_keeps_scene_tone_and_original_wording(self):
        raw = json.dumps({
            "scene": "价格",
            "user": "这件T恤多少钱？",
            "bot": "亲这款T恤原价129元，现在活动价89元哦",
            "tone": "亲切",
        }, ensure_ascii=False)
        line_no, record = next(iter_qingshan_records(
            [raw], QINGSHAN_CS_FILE, "QingshanAI/ecom-customer-service-synthetic"
        ))

        self.assertEqual(line_no, 1)
        self.assertEqual(record.auto_category, "价格")
        self.assertEqual(record.agent_text, "亲这款T恤原价129元，现在活动价89元哦")
        self.assertEqual(record.extra["tone"], "亲切")
        self.assertEqual(record.session_id, f"{QINGSHAN_CS_FILE}#1")

    def test_timestamp_base_matches_session_list(self):
        self.assertEqual(VISIBLE_TIMESTAMP_BASE, MIN_TIMESTAMP)

    def test_presale_and_order_scenes_do_not_overlap(self):
        self.assertFalse(set(PRESALE_SCENES) & set(ORDER_AFTERSALE_SCENES))

    def test_real_qingshan_scene_groups_cover_every_row(self):
        root = Path(__file__).resolve().parents[2] / "data_raw" / "ecom-inspect"
        cs_path = root / "qingshan-cs" / "data.jsonl"
        as_path = root / "qingshan-as" / "data.jsonl"
        if not cs_path.exists() or not as_path.exists():
            self.skipTest("本地语料不在这台机器上")

        with cs_path.open(encoding="utf-8") as handle:
            cs_records = [
                record for _, record in iter_qingshan_records(handle, QINGSHAN_CS_FILE, "x") if record
            ]
        with as_path.open(encoding="utf-8") as handle:
            as_records = [
                record for _, record in iter_qingshan_records(handle, QINGSHAN_AS_FILE, "x") if record
            ]

        presale = set(PRESALE_SCENES)
        order = set(ORDER_AFTERSALE_SCENES)
        self.assertEqual(len(cs_records), 992)
        self.assertEqual(sum(record.auto_category in presale for record in cs_records), 728)
        self.assertEqual(sum(record.auto_category in order for record in cs_records), 264)
        self.assertTrue(all(
            record.auto_category in presale or record.auto_category in order for record in cs_records
        ))

        grouped = set(QUALITY_SCENES) | {
            "退换货", "退款", "退货", "换货", "退换货,质量问题",
            "维权投诉", "差评", "差评处理", "补偿方案", "补偿",
        }
        self.assertEqual(len(as_records), 997)
        self.assertTrue(all(record.auto_category in grouped for record in as_records))
        self.assertEqual(sum(record.auto_category == "退换货" for record in as_records), 550)


class EcomImportTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(bind=engine)
        self.db = sessionmaker(bind=engine)()
        self.db.add(Student(name="张伟", channel="微信"))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def test_import_is_idempotent_and_clear_keeps_students(self):
        shop = json.dumps({
            "messages": [
                {"role": "system", "content": "系统提示"},
                {"role": "user", "content": "你们20元抵扣券怎么领的"},
                {"role": "assistant", "content": "亲下单后我这边发给您"},
            ]
        }, ensure_ascii=False)
        price = json.dumps({
            "scene": "价格",
            "user": "这件T恤多少钱？",
            "bot": "亲这款T恤原价129元，现在活动价89元哦",
            "tone": "亲切",
        }, ensure_ascii=False)
        quality = json.dumps({
            "scene": "质量",
            "user": "这个商品有明显的瑕疵",
            "bot": "亲您好，请问您能提供照片吗？",
            "tone": "安抚",
        }, ensure_ascii=False)
        records = list(iter_shop_records([shop], "train_clean_v2_small.jsonl"))
        records += list(iter_qingshan_records(
            [price], QINGSHAN_CS_FILE, "QingshanAI/ecom-customer-service-synthetic"
        ))
        records += list(iter_qingshan_records(
            [quality], QINGSHAN_AS_FILE, "QingshanAI/ecom-after-sale-synthetic"
        ))

        first = import_records(self.db, iter(records))
        second = import_records(self.db, iter(records))

        self.assertEqual(first["inserted"], 3)
        self.assertEqual(second["inserted"], 0)
        self.assertEqual(second["skipped_existing"], 3)
        self.assertEqual(self.db.query(ChatSession).count(), 3)
        self.assertEqual(self.db.query(RawChat).count(), 6)
        self.assertEqual(self.db.query(Contact).count(), 2)

        price_row = self.db.query(RawChat).filter(RawChat.auto_category == "价格").first()
        self.assertEqual(price_row.is_sender, False)
        self.assertEqual(price_row.content, "这件T恤多少钱？")
        agent = self.db.query(RawChat).filter(
            RawChat.session_id == price_row.session_id,
            RawChat.is_sender == True,
        ).one()
        self.assertIn("亲", agent.content)

        common = dict(
            page=1, page_size=50, search=None, session_type=None,
            exclude_chatroom=True, scene=None, scene_group=None, corpus=None, db=self.db,
        )
        presale = get_sessions(**{**common, "scene_group": "售前"})
        self.assertEqual([item.session_id for item in presale.items], [f"{QINGSHAN_CS_FILE}#1"])
        quality_group = get_sessions(**{**common, "scene_group": "质量"})
        self.assertEqual([item.session_id for item in quality_group.items], [f"{QINGSHAN_AS_FILE}#1"])
        shop = get_sessions(**{**common, "corpus": "shop"})
        self.assertEqual(shop.total, 1)
        exact = get_sessions(**{**common, "scene": "价格"})
        self.assertEqual(exact.total, 1)

        clear_course_tables(self.db)
        self.assertEqual(self.db.query(RawChat).count(), 0)
        self.assertEqual(self.db.query(ChatSession).count(), 0)
        self.assertEqual(self.db.query(Student).count(), 1)

    def test_replace_rolls_back_delete_and_partial_import(self):
        self.db.add(ChatSession(session_id="existing", display_name="保留"))
        self.db.commit()
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            jobs = corpus_jobs(root)
            for path, _, kind in jobs:
                path.parent.mkdir(parents=True, exist_ok=True)
                payload = ({"messages": [{"role": "system", "content": "sys"}, {"role": "user", "content": "问"},
                                          {"role": "assistant", "content": "答"}]} if kind == "shop"
                           else {"scene": "咨询", "user": "问", "bot": "答", "tone": "亲切"})
                path.write_text(json.dumps(payload), encoding="utf-8")
            from app.services import ecom_import
            real_import = ecom_import._insert_batch

            def fail_after_first(db, batch):
                if batch and batch[0].session_id.startswith(jobs[1][1]):
                    raise RuntimeError("simulated failure after first file")
                return real_import(db, batch)

            with patch.object(ecom_import, "_insert_batch", side_effect=fail_after_first):
                with self.assertRaises(RuntimeError), self.db.begin():
                    import_corpus_files(self.db, root, batch_size=1, replace=True)
            self.assertEqual([row.session_id for row in self.db.query(ChatSession)], ["existing"])
            self.assertEqual(self.db.query(RawChat).count(), 0)
            self.db.rollback()
            jobs[-1][0].write_text("invalid\n", encoding="utf-8")
            with self.assertRaises(ValueError), self.db.begin():
                import_corpus_files(self.db, root, replace=True)
            self.assertEqual(self.db.query(ChatSession).one().session_id, "existing")

    def test_labeled_rebuild_preserves_old_chunks_on_empty_or_failed_embedding(self):
        self.db.add(KnowledgeChunk(content_block="旧知识", chunk_type="labeled"))
        self.db.commit()
        builder = KnowledgeBuilder(self.db)
        self.assertEqual(builder.build_from_labeled_data()["deleted_old"], 0)
        self.db.add_all([
            StagingConversation(session_id="one", original_text="原始记录不用于知识库",
                                cleaned_text="样例买家: 有货吗\n样例客服: 联系测试手机 13900000000",
                                conversation_json=[{"role": "user", "sender_name": "样例买家"},
                                                   {"role": "assistant", "sender_name": "样例客服"}], status="approved"),
            StagingConversation(session_id="two", original_text="第二条原始记录",
                                cleaned_text="客户: 能退吗\n客服: 可以", status="approved"),
            StagingConversation(session_id="raw_only", original_text="仅有原文 13900000000", status="approved"),
        ])
        self.db.commit()
        with patch.object(builder.embedding_service, "embed_texts", side_effect=RuntimeError("upstream unavailable")):
            with self.assertRaises(RuntimeError):
                builder.build_from_labeled_data()
        self.assertEqual(self.db.query(KnowledgeChunk).one().content_block, "旧知识")
        with patch.object(builder.embedding_service, "embed_texts", return_value=[[0.1] * 1024, [0.2] * 1024]) as embed:
            self.assertEqual(builder.build_from_labeled_data()["chunks_created"], 2)
        expected = ["客户: 有货吗\n客服: 联系测试手机 【手机号】", "客户: 能退吗\n客服: 可以"]
        embed.assert_called_once_with(expected)
        self.assertEqual({item.content_block for item in self.db.query(KnowledgeChunk)}, set(expected))

    def test_weflow_upload_stages_clean_qa_without_changing_original_or_leaking_it_to_export(self):
        timestamp = 1780000000
        data = [
            {"id": 1, "talker": "wxid_fixture", "senderName": "样例客服", "isSend": True,
             "timestamp": timestamp, "content": "您好，需要我帮忙吗？"},
            {"id": 2, "talker": "wxid_fixture", "senderName": "样例买家", "isSend": False,
             "timestamp": timestamp + 3, "content": "什么时候发货"},
            {"id": 3, "talker": "wxid_fixture", "senderName": "样例客服", "isSend": True,
             "timestamp": timestamp + 5, "content": "今天发货，到货可联系测试号码 13900000000"},
            {"id": 4, "talker": "wxid_fixture", "senderName": "样例买家", "isSend": False,
             "timestamp": timestamp + 10, "content": "能退吗"},
            {"id": 5, "talker": "wxid_fixture", "senderName": "样例客服", "isSend": True,
             "timestamp": timestamp + 12, "content": "支持七天退货"},
        ]
        stats = ingest_weflow_messages(self.db, parse_weflow_upload(json.dumps(data).encode(), "fixture.json"))
        self.assertEqual(stats["staging_created"], 1)
        staged = self.db.query(StagingConversation).one()
        self.assertEqual(staged.status, "pending")
        self.assertEqual(staged.auto_question, "什么时候发货")
        self.assertIn("13900000000", self.db.query(RawChat).filter_by(msg_server_id=3).one().content)
        self.assertIn("13900000000", staged.original_text)
        for value in (staged.cleaned_text, staged.auto_answer):
            self.assertNotIn("13900000000", value)
        result = _format_staging_item(staged, "rag", False)
        self.assertEqual(result["question"], "什么时候发货")
        self.assertIn("今天发货", result["answer"])
        self.assertNotIn("13900000000", result["answer"])
        self.assertNotIn("七天退货", result["answer"])
        raw_only = StagingConversation(original_text=staged.original_text, status="approved")
        self.assertIsNone(_format_staging_item(raw_only, "rag", False))


if __name__ == "__main__":
    unittest.main()
