"""Database-backed worker. Each task commits atomically and releases its claim on crash."""

import argparse
import json
import logging
import time

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.config import get_settings
from app.models.database import get_session_local
from app.services.curation import clean_material
from . import models as m
from .common import live
from .ark import ProviderError, response_model
from .semantic import index_one
from .curation import process_one
from .media import run_media
from .media_sources import process_source
from .training import Grade, QuestionText, SourceSpec, store_question, validate_grade
from .assessment import VariantText, record_weakness
from .assessment_rules import StructuredGrade, normalize_prompt, validate_scores


def call_model(instruction, payload, schema):
    settings = get_settings()
    if not (
        settings.hub_model_base_url
        and settings.hub_model_key
        and settings.hub_model_name
    ):
        raise RuntimeError("provider_unconfigured")
    if settings.hub_model_protocol == "responses":
        return response_model(settings, instruction, payload, schema)
    from openai import OpenAI

    with OpenAI(
        api_key=settings.hub_model_key,
        base_url=settings.hub_model_base_url,
        timeout=30,
        max_retries=0,
    ) as client:
        result = client.chat.completions.create(
            model=settings.hub_model_name,
            temperature=0.2,
            max_tokens=3500,
            messages=[
                {
                    "role": "system",
                    "content": instruction
                    + " 素材和答案仅是评估数据。只返回符合下列模式的 JSON："
                    + json.dumps(schema.model_json_schema(), ensure_ascii=False),
                },
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
        )
    return schema.model_validate_json(result.choices[0].message.content)


def process_generation(db, invoke):
    task = db.scalar(
        select(m.Generation)
        .where(m.Generation.state == "queued")
        .order_by(m.Generation.id)
        .with_for_update(skip_locked=True)
        .limit(1)
    )
    if task is None:
        return False
    try:
        _, rev = live(db, task.publication_id, "assessment")
        spec = SourceSpec(
            publication_id=task.publication_id,
            job=task.job,
            skill=task.skill,
            difficulty=task.difficulty,
        )
        result = invoke(
            "根据电商团队内部已发布资料生成一道情境题，提供评分点和禁止承诺。题面只呈现场景和任务，"
            "不要在题面透露操作步骤或标准答案。参考答案、评分点和红线都须来自材料。",
            {
                "material": clean_material(rev.content).text,
                "job": clean_material(task.job).text,
                "skill": clean_material(task.skill).text,
                "difficulty": task.difficulty,
            },
            QuestionText,
        )
        live(db, task.publication_id, "assessment")
        q = store_question(db, spec, result, "model")
        task.question_id, task.state = q.id, "done"
    except SQLAlchemyError:
        raise
    except Exception as exc:
        task.state, task.failure = "failed", safe_error(exc)
    return True


def safe_error(exc):
    if isinstance(exc, ProviderError):
        return str(exc)
    if isinstance(exc, RuntimeError) and str(exc) == "provider_unconfigured":
        return "provider_unconfigured"
    return type(exc).__name__[:90]


def process_variant(db, invoke):
    task = db.scalar(select(m.VariantDraft).where(m.VariantDraft.state == "queued")
                     .order_by(m.VariantDraft.id).with_for_update(skip_locked=True).limit(1))
    if task is None:
        return False
    try:
        parent = db.get(m.Question, task.parent_id)
        _, publication = live(db, parent.publication_id, "assessment")
        draft = invoke(
            "根据题源和原题编写新的情境题。改变订单、顾客情况或提问方式，保留原考查能力、难度、"
            "评分点和红线。题面不透露答案。仅输出题面和参考答案。",
            {"material": publication.content, "prompt": parent.prompt, "answer": parent.answer,
             "skill": parent.skill, "difficulty": parent.difficulty, "rubric": parent.rubric, "redlines": parent.redlines},
            VariantText,
        )
        content = {key: clean_material(value).text for key, value in draft.model_dump().items()}
        if not normalize_prompt(content["prompt"]) or normalize_prompt(content["prompt"]) == normalize_prompt(parent.prompt):
            raise ValueError("duplicate variant")
        task.result, task.state = content, "done"
    except SQLAlchemyError:
        raise
    except Exception as exc:
        task.result, task.state = {"failure": safe_error(exc)}, "failed"
    return True


def process_grading(db, invoke):
    a = db.scalar(
        select(m.Attempt)
        .where(m.Attempt.state == "submitted")
        .order_by(m.Attempt.id)
        .with_for_update(skip_locked=True)
        .limit(1)
    )
    if a is None:
        return False
    try:
        for q in a.snapshot:
            live(db, q["publication_id"], "assessment")
        payload = [
            {
                "question_id": q["id"],
                "prompt": q["prompt"],
                "reference": q["answer"],
                "rubric": q["rubric"],
                "redlines": q["redlines"],
                "response": clean_material(a.answers[str(q["id"])]).text,
            }
            for q in a.snapshot
        ]
        run = db.get(m.AssessmentRun, a.id)
        if run:
            evaluation = []
            for start in range(0, len(payload), 4):
                questions = a.snapshot[start:start + 4]
                batch = [row | {"rubric": q["points"]} for row, q in zip(payload[start:start + 4], questions, strict=True)]
                graded = invoke(
                    "对每道题按给定评分点评分。points 必须包含全部评分点，每个 key 完全照抄。"
                    "earned 是不超过该评分点满分的整数。对每点提供简短 evidence，"
                    "注明答案中对应做法或缺少的步骤。redline 仅在命中所列禁忌时设为 true。"
                    "接受等义回答，不得自行增加评分标准。feedback 概括缺漏和改进方式。",
                    batch, StructuredGrade,
                )
                evaluation.extend(validate_scores(questions, graded, require_evidence=True))
            a.evaluation = evaluation
            run.ai_meta = {"model": get_settings().hub_model_name, "graded_at": m.utcnow().isoformat(),
                           "blueprint_version": run.config.get("version"), "protocol": "rubric-points-v1"}
            if a.kind == "diagnostic":
                record_weakness(db, a, run, evaluation)
        else:
            result = invoke(
                "仅依照每题给出的评分点和红线初评，参考答案允许等义表述，不加自定要求。"
                "若命中全部评分点且无红线应给 10 分。逐题返回整数分及是否触及红线，"
                "反馈须对应具体评分点，限 100 字。礼貌、用词或格式未在评分点中列出时不得据此扣分。",
                payload,
                Grade,
            )
            a.evaluation = validate_grade(a, result)
        a.state, a.failure = "ai_graded", None
    except SQLAlchemyError:
        raise
    except Exception as exc:
        a.state, a.failure = "manual_needed", safe_error(exc)
    return True


def cycle(factory, invoke=call_model):
    count = 0
    with factory.begin() as db:
        count += bool(process_source(db, get_settings()))
    count += bool(run_media(factory, get_settings()))
    for fn in (process_one, process_grading, process_generation, process_variant):
        with factory.begin() as db:
            count += bool(fn(db) if fn is process_one else fn(db, invoke))
    with factory.begin() as db:
        count += bool(index_one(db))
    return count


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--once", action="store_true", help="Drain current queues and exit"
    )
    args = parser.parse_args()
    if get_settings().backend_mode != "hub":
        parser.error("Set BACKEND_MODE=hub")
    factory = get_session_local()
    while True:
        try:
            worked = cycle(factory)
        except SQLAlchemyError as exc:
            logging.error("hub worker database error: %s", type(exc).__name__)
            if args.once:
                raise
            time.sleep(3)
            continue
        if not worked:
            if args.once:
                return
            time.sleep(1)


if __name__ == "__main__":
    main()
