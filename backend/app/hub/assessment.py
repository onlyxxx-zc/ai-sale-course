"""Versioned question bank, diagnostics and formal examinations."""

import random
import secrets
from collections import Counter
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field, PositiveInt, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.deps import get_current_user
from app.models.database import get_db
from app.models.user import User
from app.services.curation import clean_material
from . import models as m
from .assessment_rules import (
    BlueprintInput, Point, StructuredGrade, calculate_result, choose_formal,
    is_seen, normalize_prompt, validate_scores,
)
from .common import BodyText, Model, Short, active, audit, conflict, get, in_team, live, train
from .training import SourceSpec, owned, snapshot, store_question, summary

router = APIRouter(prefix="/api/training/assessment", tags=["员工考核"])
Pool = Literal["study", "diagnostic", "formal"]


class BankDraft(SourceSpec):
    prompt: BodyText
    answer: BodyText
    rubric: list[Point] = Field(min_length=1, max_length=10)
    redlines: list[Short] = Field(default_factory=list, max_length=10)
    pool: Pool
    parent_question_id: PositiveInt | None = None

    @model_validator(mode="after")
    def check_points(self):
        if sum(point.points for point in self.rubric) != 100 or len({point.key for point in self.rubric}) != len(self.rubric):
            raise ValueError("评分点编号不可重复，每题评分点满分合计为 100")
        return self


def bank_snapshot(q, bank):
    return snapshot(q) | {
        "family_id": bank.family_id, "pool": bank.pool, "points": bank.points,
        "job": q.job, "enabled": bank.enabled, "approved": q.approved,
    }


@router.get("/sources")
def sources(purpose: Literal["assessment", "staff_learning"] = "assessment",
            user=Depends(train), db: Session = Depends(get_db)):
    return [{"id": p.id, "version": r.version, "scene": r.details.get("scene")} for p, r in db.execute(
        active(purpose).order_by(m.Publication.id.desc()).limit(200)
    )]


@router.get("/bank")
def bank(job: Short | None = None, after: int = Query(0, ge=0), user=Depends(train), db: Session = Depends(get_db)):
    stmt = select(m.Question, m.QuestionBankEntry).join(
        m.QuestionBankEntry, m.QuestionBankEntry.question_id == m.Question.id
    ).where(m.Question.id > after)
    if job:
        stmt = stmt.where(m.Question.job == job)
    return [bank_snapshot(q, entry) for q, entry in db.execute(stmt.order_by(m.Question.id).limit(200))]


@router.post("/bank", status_code=201)
def create_bank(req: BankDraft, user=Depends(train), db: Session = Depends(get_db)):
    live(db, req.publication_id, "assessment")
    points = [point.model_dump() | {"label": clean_material(point.label).text} for point in req.rubric]
    family_id = None
    if req.parent_question_id:
        parent = get(db, m.Question, req.parent_question_id)
        previous = get(db, m.QuestionBankEntry, parent.id)
        if (parent.publication_id, parent.job, parent.skill, parent.difficulty) != (
            req.publication_id, req.job, req.skill, req.difficulty
        ) or previous.points != points or parent.redlines != [clean_material(r).text for r in req.redlines]:
            conflict("变式题须沿用原题的资料、岗位、能力、难度、评分点和红线")
        family_id = previous.family_id
    spec = SourceSpec(**req.model_dump(include=set(SourceSpec.model_fields)))
    from .training import QuestionText
    q = store_question(db, spec, QuestionText(
        prompt=req.prompt, answer=req.answer, rubric=[p["label"] for p in points], redlines=req.redlines,
    ), "manual")
    if not normalize_prompt(q.prompt):
        conflict("请输入有效题面")
    matching = db.execute(
        select(m.Question.prompt, m.QuestionBankEntry.family_id).join(
            m.QuestionBankEntry, m.QuestionBankEntry.question_id == m.Question.id
        )
        .where(m.Question.job == q.job)
    )
    for prompt, old_family in matching:
        if normalize_prompt(prompt) == normalize_prompt(q.prompt):
            conflict("题面重复，请修改场景")
        if (family_id is None or old_family != family_id) and is_seen(q.prompt, {normalize_prompt(prompt)}):
            conflict("题面与已有题组接近，请关联原题或修改场景")
    entry = m.QuestionBankEntry(question_id=q.id, family_id=family_id or q.id, pool=req.pool, points=points)
    db.add(entry)
    audit(db, user.id, "assessment.bank.create", q.id)
    db.commit()
    return bank_snapshot(q, entry)


class Availability(Model):
    enabled: bool


class VariantText(Model):
    prompt: BodyText
    answer: BodyText


@router.post("/bank/{parent_id}/variant-drafts", status_code=202)
def create_variant_draft(parent_id: int, user=Depends(train), db: Session = Depends(get_db)):
    parent = get(db, m.Question, parent_id, True)
    get(db, m.QuestionBankEntry, parent_id)
    live(db, parent.publication_id, "assessment")
    task = db.scalar(select(m.VariantDraft).where(
        m.VariantDraft.parent_id == parent_id, m.VariantDraft.requested_by == user.id,
        m.VariantDraft.state == "queued",
    ))
    if not task:
        task = m.VariantDraft(parent_id=parent_id, requested_by=user.id, state="queued")
        db.add(task)
        db.flush()
        audit(db, user.id, "assessment.variant.request", task.id)
        db.commit()
    return {"id": task.id, "state": task.state}


@router.get("/variant-drafts/{task_id}")
def variant_draft(task_id: int, user=Depends(train), db: Session = Depends(get_db)):
    task = get(db, m.VariantDraft, task_id)
    if task.requested_by != user.id and user.role != "admin":
        raise HTTPException(404, "变式任务不存在")
    return {"id": task.id, "state": task.state, "result": task.result}


@router.put("/bank/{question_id}/availability")
def availability(question_id: int, req: Availability, user=Depends(train), db: Session = Depends(get_db)):
    q = get(db, m.Question, question_id, True)
    entry = get(db, m.QuestionBankEntry, question_id)
    if req.enabled:
        live(db, q.publication_id, "assessment")
        q.approved = True
    entry.enabled = req.enabled
    audit(db, user.id, "assessment.bank.availability", q.id)
    db.commit()
    return bank_snapshot(q, entry)


def current_rule(db, job):
    return db.scalar(select(m.ExamBlueprint).where(m.ExamBlueprint.job == job)
                     .order_by(m.ExamBlueprint.version.desc()).limit(1))


@router.get("/blueprint")
def blueprint(job: Short, user=Depends(train), db: Session = Depends(get_db)):
    rule = current_rule(db, job)
    return rule.rules | {"version": rule.version} if rule else None


@router.post("/blueprint", status_code=201)
def save_blueprint(req: BlueprintInput, user=Depends(train), db: Session = Depends(get_db)):
    latest = current_rule(db, req.job)
    rule = m.ExamBlueprint(job=req.job, rules=req.model_dump(), version=latest.version + 1 if latest else 1,
                           created_by=user.id)
    db.add(rule)
    try:
        db.flush()
        audit(db, user.id, "assessment.blueprint.create", rule.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        conflict("此岗位的试卷规则已更新，请重新加载后保存")
    return rule.rules | {"version": rule.version}


def available_questions(db, job, pool):
    live_ids = active("assessment").with_only_columns(m.Publication.id)
    stmt = (
        select(m.Question, m.QuestionBankEntry).join(
            m.QuestionBankEntry, m.QuestionBankEntry.question_id == m.Question.id
        )
        .where(m.Question.approved.is_(True), m.QuestionBankEntry.enabled.is_(True),
               m.QuestionBankEntry.pool == pool, m.Question.publication_id.in_(live_ids))
        .order_by(m.Question.id)
    )
    if job is not None:
        stmt = stmt.where(m.Question.job == job)
    return [bank_snapshot(q, entry) for q, entry in db.execute(stmt)]


def seen_prompts(db, employee):
    prompts = set(db.scalars(select(m.Question.prompt).join(m.StudyExposure).where(m.StudyExposure.employee == employee)))
    for attempt in db.scalars(select(m.Attempt).where(m.Attempt.employee == employee)):
        prompts.update(q["prompt"] for q in attempt.snapshot)
    return {normalize_prompt(prompt) for prompt in prompts}


@router.post("/study")
def study(user=Depends(get_current_user), db: Session = Depends(get_db)):
    get(db, User, user.id, True)
    rows = available_questions(db, None, "study")
    if not rows:
        conflict("题库暂时没有已发布的自学题")
    seen = seen_prompts(db, user.id)
    q = random.choice([q for q in rows if not is_seen(q["prompt"], seen)] or rows)
    db.merge(m.StudyExposure(employee=user.id, question_id=q["id"]))
    db.commit()
    return {k: q[k] for k in ("id", "prompt", "answer", "skill", "points", "redlines", "publication_id")}


def weakness(db, employee, job=None):
    records = {}
    stmt = select(m.WeakEvidence).join(m.Attempt, m.Attempt.id == m.WeakEvidence.attempt_id).where(
        m.WeakEvidence.employee == employee
    ).order_by(m.WeakEvidence.attempt_id, m.WeakEvidence.question_id)
    if job is not None:
        stmt = stmt.where(m.Attempt.job == job)
    for event in db.scalars(stmt):
        data = event.data
        for point in data["points"]:
            key = (data["skill"], point["key"])
            row = records.setdefault(key, {
                "skill": key[0], "point_key": key[1], "label": point["label"], "misses": 0, "practice_ids": [],
            })
            if point["failed"]:
                row.update(label=point["label"], misses=row["misses"] + 1, practice_ids=[],
                           attempt_id=event.attempt_id, question_id=event.question_id, score=data["score"],
                           family_id=data["family_id"], pending_redline=data["pending_redline"],
                           confirmed_redline=data["confirmed_redline"])
            elif row["misses"] and data["family_id"] == row["family_id"]:
                if not point["passed"]:
                    row["practice_ids"] = []
                elif event.question_id != row["question_id"] and event.question_id not in row["practice_ids"]:
                    row["practice_ids"].append(event.question_id)
    return sorted([
        row | {"mastered": len(row["practice_ids"]) >= 2}
        for row in records.values() if row["misses"]
    ], key=lambda row: (len(row["practice_ids"]) >= 2, -row["attempt_id"], row["skill"]))


def record_weakness(db, attempt, run, grades, *, confirmed=False):
    by_id = {q["id"]: q for q in attempt.snapshot}
    for grade in grades:
        q = by_id[grade["question_id"]]
        low = grade["score"] * 10 + 1e-6 < run.config["weak_threshold"]
        points = [{
            "key": p["key"], "label": p["label"],
            "failed": (low and p["earned"] < p["points"]) or grade["redline"],
            "passed": not low and not grade["redline"] and p["earned"] == p["points"],
        } for p in grade["points"]]
        db.merge(m.WeakEvidence(attempt_id=attempt.id, question_id=q["id"], employee=attempt.employee, data={
            "skill": q["skill"], "family_id": q["family_id"], "score": grade["score"], "points": points,
            "pending_redline": grade["redline"] and not confirmed,
            "confirmed_redline": grade["redline"] and confirmed,
        }))


@router.get("/weaknesses")
def my_weaknesses(user=Depends(get_current_user), db: Session = Depends(get_db)):
    return weakness(db, user.id)


@router.get("/employees/{employee}/weaknesses")
def employee_weaknesses(employee: int, user=Depends(train), db: Session = Depends(get_db)):
    return weakness(db, employee, in_team(db, user, employee).job)


class DiagnosticInput(Model):
    after_attempt_id: PositiveInt | None = None


def existing_answering(db, employee, kind, job=None):
    stmt = (select(m.Attempt).join(m.AssessmentRun).where(
        m.Attempt.employee == employee, m.Attempt.kind == kind, m.Attempt.state == "answering",
        m.AssessmentRun.cancelled.is_(False),
    ))
    if job is not None:
        stmt = stmt.where(m.Attempt.job == job)
    return db.scalar(stmt.order_by(m.Attempt.id.desc()).limit(1))


def check_sources(db, attempt):
    for publication_id in {q["publication_id"] for q in attempt.snapshot}:
        live(db, publication_id, "assessment")


def create_run(db, user_id, employee, job, kind, questions, config):
    attempt = m.Attempt(employee=employee, job=job, kind=kind, state="answering", snapshot=questions)
    db.add(attempt)
    db.flush()
    db.add(m.AssessmentRun(attempt_id=attempt.id, config=config))
    audit(db, user_id, f"assessment.{kind}.assign", attempt.id)
    db.commit()
    return {"attempt_id": attempt.id, "count": len(questions)}


@router.post("/diagnostic", status_code=201)
def diagnostic(req: DiagnosticInput, user=Depends(get_current_user), db: Session = Depends(get_db)):
    get(db, User, user.id, True)
    profile = db.get(m.Profile, user.id)
    job = profile.job if profile else "通用"
    existing = existing_answering(db, user.id, "diagnostic")
    if existing:
        check_sources(db, existing)
        return {"attempt_id": existing.id, "count": len(existing.snapshot)}
    rule = current_rule(db, job) if profile else None
    config = dict(rule.rules) | {"version": rule.version} if rule else {"diagnostic_count": 5, "weak_threshold": 70}
    # Use the shared published pool, preferring the learner's role when available.
    questions = available_questions(db, None, "diagnostic")
    seen = seen_prompts(db, user.id)
    seed = secrets.randbits(53)
    rng = random.Random(seed)
    rng.shuffle(questions)
    if profile:
        questions.sort(key=lambda q: q["job"] != job)
    count = config["diagnostic_count"]
    if req.after_attempt_id:
        previous = owned(db, m.Attempt, req.after_attempt_id, user)
        if previous.kind != "diagnostic" or previous.state not in ("ai_graded", "reviewed"):
            conflict("请先完成上一份摸底和评分")
        families = {row["family_id"] for row in weakness(db, user.id)
                    if not row["mastered"] and row["attempt_id"] <= previous.id}
        if not families:
            conflict("当前没有待复练的易错题")
        questions = [q for q in questions if q["family_id"] in families]
        count = 1
    selected = {}
    for q in questions:
        if not is_seen(q["prompt"], seen):
            selected.setdefault(q["family_id"], q)
    if rule is None and req.after_attempt_id is None:
        count = max(1, min(count, len(selected)))
    if len(selected) < count:
        conflict(f"当前有 {len(selected)} 个可用的新题组，本次需要 {count} 个")
    return create_run(db, user.id, user.id, job, "diagnostic", list(selected.values())[:count],
                      config | {"seed": seed, "diagnostic_count": count})


@router.post("/employees/{employee}/exam", status_code=201)
def formal(employee: int, user=Depends(train), db: Session = Depends(get_db)):
    profile = in_team(db, user, employee)
    account = get(db, User, employee, True)
    if user.id == employee or not account.is_active:
        conflict("请选择需要考核的在职员工")
    existing = existing_answering(db, employee, "formal")
    if existing:
        check_sources(db, existing)
        return {"attempt_id": existing.id, "count": len(existing.snapshot)}
    rule = current_rule(db, profile.job)
    if not rule:
        conflict("请先保存此岗位的 20 题试卷规则")
    signals = [row for row in weakness(db, employee, profile.job) if not row["mastered"]]
    grouped = {skill: [s for s in signals if s["skill"] == skill] for skill in {s["skill"] for s in signals}}
    weights = {skill: min(6, 1 + len(rows) + int(any(row["misses"] > 1 for row in rows))
                          + 2 * int(any(row["confirmed_redline"] for row in rows))) for skill, rows in grouped.items()}
    seen = seen_prompts(db, employee)
    seed = secrets.randbits(53)
    questions = [q for q in available_questions(db, profile.job, "formal") if not is_seen(q["prompt"], seen)]
    selected = choose_formal(questions, rule.rules, weights, seed)
    return create_run(db, user.id, employee, profile.job, "formal", selected, rule.rules | {
        "seed": seed, "version": rule.version, "weak_weights": weights, "weaknesses": signals,
        "human_weight": 70, "ai_weight": 30,
    })


class SaveDraft(Model):
    answers: dict[str, str] = Field(max_length=20)


@router.put("/attempts/{attempt_id}/draft")
def save_draft(attempt_id: int, req: SaveDraft, user=Depends(get_current_user), db: Session = Depends(get_db)):
    attempt = owned(db, m.Attempt, attempt_id, user, True)
    run = get(db, m.AssessmentRun, attempt_id)
    if attempt.state != "answering" or run.cancelled:
        conflict("当前试卷已结束作答")
    if set(req.answers) - {str(q["id"]) for q in attempt.snapshot} or any(len(v) > 3000 for v in req.answers.values()):
        raise HTTPException(422, "答案题号或长度无效")
    run.draft = {key: clean_material(value).text for key, value in req.answers.items()}
    db.commit()
    return {"saved": True}


def review_attempt(db, user, attempt_id, lock=False):
    attempt = get(db, m.Attempt, attempt_id, lock)
    in_team(db, user, attempt.employee)
    if attempt.employee == user.id:
        raise HTTPException(403, "请由其他管理员评阅本人答卷")
    return attempt, get(db, m.AssessmentRun, attempt_id)


def phase(attempt, run):
    if run.cancelled:
        return "cancelled"
    if run.result:
        return "published"
    if attempt.state == "answering":
        return "answering"
    if not attempt.evaluation:
        return "ai_retry" if attempt.failure else "double_scoring"
    if not attempt.manual:
        return "human_pending"
    flagged = any(row["redline"] for row in attempt.evaluation + attempt.manual)
    return "needs_review" if differences(attempt, run) or flagged else "ready_to_publish"


def differences(attempt, run):
    human = {x["question_id"]: x for x in attempt.manual or []}
    return [
        row["question_id"] for row in attempt.evaluation or [] if row["question_id"] in human and (
            abs(row["score"] - human[row["question_id"]]["score"]) * 10 + 1e-6 >= run.config["disagreement"]
            or row["redline"] != human[row["question_id"]]["redline"]
        )
    ]


@router.get("/queue")
def marking_queue(employee: int | None = None, user=Depends(train), db: Session = Depends(get_db)):
    query = select(m.Attempt, m.AssessmentRun, User.username).select_from(m.Attempt).join(
        m.AssessmentRun, m.AssessmentRun.attempt_id == m.Attempt.id
    ).join(
        User, User.id == m.Attempt.employee
    ).where(m.Attempt.employee != user.id, m.AssessmentRun.cancelled.is_(False))
    if user.role != "admin":
        profile = db.get(m.Profile, user.id)
        if profile is None:
            raise HTTPException(403, "培训管理需要设置所属团队")
        team = profile.team
        query = query.join(m.Profile, m.Profile.user_id == m.Attempt.employee).where(m.Profile.team == team)
    if employee is not None:
        query = query.where(m.Attempt.employee == employee)
    return [summary(a) | {"username": name, "phase": phase(a, run) if a.kind == "formal" else a.state}
            for a, run, name in db.execute(query.order_by(m.Attempt.id.desc()).limit(100))]


@router.get("/attempts/{attempt_id}/marking")
def marking(attempt_id: int, user=Depends(train), db: Session = Depends(get_db)):
    a, run = review_attempt(db, user, attempt_id)
    if a.state == "answering" or run.cancelled:
        conflict("试卷尚未交卷或已作废")
    return summary(a) | {
        "phase": phase(a, run) if a.kind == "formal" else a.state,
        "questions": a.snapshot, "answers": a.answers, "ai": a.evaluation if a.manual or a.kind == "diagnostic" else None,
        "manual": a.manual, "differences": differences(a, run) if a.kind == "formal" and a.manual else [],
        "review": run.review, "result": run.result, "rules": run.config, "ai_meta": run.ai_meta if a.manual else None,
    }


class HumanGrade(StructuredGrade):
    reason: Short


@router.put("/attempts/{attempt_id}/grade")
def grade(attempt_id: int, req: HumanGrade, user=Depends(train), db: Session = Depends(get_db)):
    a, run = review_attempt(db, user, attempt_id, True)
    if a.state == "answering" or run.result or run.cancelled:
        conflict("此试卷当前不能评分")
    try:
        scores = validate_scores(a.snapshot, req)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    if a.kind == "formal" and a.manual:
        conflict("独立评分已提交，可在复核时记录分歧")
    a.manual = scores
    run.review = {"grader": user.id, "grading_reason": clean_material(req.reason).text}
    if a.kind == "diagnostic":
        a.state, a.failure = "reviewed", None
        record_weakness(db, a, run, scores, confirmed=True)
    audit(db, user.id, "assessment.grade", a.id)
    db.commit()
    return {"saved": True}


class PublishInput(Model):
    reason: Short
    reviewed_disagreements: bool = False
    confirmed_redlines: list[PositiveInt] = Field(default_factory=list, max_length=20)
    revised_grade: StructuredGrade | None = None


@router.post("/attempts/{attempt_id}/publish")
def release(attempt_id: int, req: PublishInput, user=Depends(train), db: Session = Depends(get_db)):
    a, run = review_attempt(db, user, attempt_id, True)
    if a.kind != "formal" or run.cancelled or not a.evaluation or not a.manual:
        conflict("需要完整的 AI 评分和管理员评分")
    if not run.result:
        check_sources(db, a)
    if req.revised_grade is not None:
        if not run.result:
            conflict("请先按原独立评分发布")
        try:
            a.manual = validate_scores(a.snapshot, req.revised_grade)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
    flagged = {row["question_id"] for row in a.evaluation + a.manual if row["redline"]}
    disputed = differences(a, run)
    if (flagged or disputed) and not req.reviewed_disagreements:
        conflict("请先确认已复核分差与红线")
    if set(req.confirmed_redlines) - flagged:
        raise HTTPException(422, "复核的红线题号不在评分疑点中")
    reason = clean_material(req.reason).text
    if req.revised_grade is None and run.result and run.result.get("reason") == reason and set(run.result["confirmed_redlines"]) == set(req.confirmed_redlines):
        return run.result
    result = calculate_result(a.evaluation, a.manual, run.config["pass_score"], bool(req.confirmed_redlines))
    result.update(
        version=run.result["version"] + 1 if run.result else 1,
        confirmed_redlines=sorted(set(req.confirmed_redlines)), differences=disputed,
        publisher=user.id, reason=reason, published_at=m.utcnow().isoformat(),
    )
    run.result = result
    a.state = "published"
    db.add(m.AssessmentResult(attempt_id=a.id, data=result | {"manual": a.manual, "ai": a.evaluation}))
    audit(db, user.id, "assessment.publish", a.id)
    db.commit()
    return result


@router.get("/attempts/{attempt_id}/history")
def result_history(attempt_id: int, user=Depends(train), db: Session = Depends(get_db)):
    review_attempt(db, user, attempt_id)
    return [r.data for r in db.scalars(select(m.AssessmentResult).where(
        m.AssessmentResult.attempt_id == attempt_id).order_by(m.AssessmentResult.id.desc()))]


class Reason(Model):
    reason: Short


@router.post("/attempts/{attempt_id}/cancel")
def cancel(attempt_id: int, req: Reason, user=Depends(train), db: Session = Depends(get_db)):
    a, run = review_attempt(db, user, attempt_id, True)
    if run.result:
        conflict("已发布的答卷请保留成绩修订记录")
    run.review = (run.review or {}) | {"cancel_reason": clean_material(req.reason).text}
    run.cancelled, run.draft, a.state = True, None, "cancelled"
    audit(db, user.id, "assessment.cancel", a.id)
    db.commit()
    return {"cancelled": True}
