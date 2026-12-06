# -*- coding: utf-8 -*-
import os
import sys
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from app.services.admin import AdminService
from app.services.ecom_clean import assess_turns, extract_ordered_qa, mask_chat_privacy


def turns(user=None, agent=None):
    items = []
    if user is not None:
        items.append({"role": "user", "content": user})
    if agent is not None:
        items.append({"role": "assistant", "content": agent})
    return items


class EcomCleanTests(unittest.TestCase):
    def test_one_sided_fragments_are_not_for_review(self):
        only_agent = assess_turns(turns(agent="是的口感偏甜仅次于原枣"))
        only_user = assess_turns(turns(user="最晚什么时候"))
        self.assertFalse(only_agent.useful)
        self.assertEqual(only_agent.reason, "incomplete")
        self.assertFalse(only_user.useful)

    def test_acknowledgement_is_not_for_review(self):
        verdict = assess_turns(turns("好的", "亲请核对一下收货地址哦"))
        self.assertFalse(verdict.useful)
        self.assertIn(verdict.reason, {"too_short", "acknowledgement"})

    def test_product_question_with_answer_stays(self):
        verdict = assess_turns(turns("个头大小均匀吗", "个头基本长约3cm直径约2cm"))
        self.assertTrue(verdict.useful)
        self.assertEqual(verdict.category, "course")
        self.assertGreaterEqual(verdict.score, 7)

    def test_weflow_seconds_split_only_after_five_minutes_and_keep_short_qa(self):
        service = AdminService()
        start = 1780000000
        phrases = ["有货吗", "M码有货", "能退吗", "能"]
        messages = [
            SimpleNamespace(id=i + 1, timestamp=start + offset, content=phrases[i],
                            status="pending", msg_type=1, is_sender=i % 2 == 1, sender_name="原始昵称")
            for i, offset in enumerate([0, 300, 601, 620])
        ]
        blocks = service._build_conversation_blocks(messages, 300)
        self.assertEqual([b["message_ids"] for b in blocks], [[1, 2], [3, 4]])
        self.assertEqual([extract_ordered_qa(b["conversation_json"]) for b in blocks],
                         [("有货吗", "M码有货"), ("能退吗", "能")])
        self.assertTrue(all(assess_turns(b["conversation_json"]).useful for b in blocks))

    def test_private_values_are_removed_from_candidate_without_losing_context(self):
        service = AdminService()
        raw = "什么时候发货？请寄到测试市示例区示例路8号，联系 139 0000 0000。收件人：样例姓名"
        messages = [
            SimpleNamespace(id=1, timestamp=1780000000, content=raw, status="pending",
                            msg_type=1, is_sender=False, sender_name="样例买家"),
            SimpleNamespace(id=2, timestamp=1780000030, content="今天就发", status="pending",
                            msg_type=1, is_sender=True, sender_name="样例客服"),
        ]
        block, = service._build_conversation_blocks(messages, 300)
        self.assertEqual(messages[0].content, raw)
        self.assertIn("样例买家", block["original_text"])
        clean = block["cleaned_text"]
        self.assertIn("客户: 什么时候发货？请寄到【地址】", clean)
        self.assertIn("【手机号】", clean)
        self.assertIn("客服: 今天就发", clean)
        for private in ("示例路8号", "139 0000 0000", "样例姓名", "样例买家", "样例客服"):
            self.assertNotIn(private, clean)
        self.assertEqual(mask_chat_privacy(clean), clean)
        self.assertTrue(assess_turns(block["conversation_json"]).useful)

    def test_ordered_qa_ignores_earlier_answer_and_later_topic(self):
        conversation = [
            {"role": "assistant", "content": "您好，需要我帮忙吗？"},
            {"role": "user", "content": "什么时候发货"},
            {"role": "assistant", "content": "稍等\n今天发货"},
            {"role": "user", "content": "能退吗"},
            {"role": "assistant", "content": "七天内可退货"},
        ]
        self.assertEqual(extract_ordered_qa(conversation), ("什么时候发货", "今天发货"))
        unclear = turns("有货吗", "您想要哪个尺码？")
        self.assertEqual(extract_ordered_qa(unclear), (None, None))
        self.assertEqual(assess_turns(unclear).reason, "needs_review")


if __name__ == "__main__":
    unittest.main()
