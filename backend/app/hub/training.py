from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field, PositiveInt
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.deps import get_current_user, require_admin
from app.models.database import get_db
from app.models.user import User
from app.services.curation import clean_material
from . import models as m
from .common import (
    BodyText,
    Model,
    Short,
    active,
    audit,
    conflict,
    get,
    in_team,
    live,
    train,
)

router = APIRouter(prefix="/api/training", tags=["员工培训"])
Difficulty = Literal["basic", "intermediate", "advanced"]


@router.get("/me")
def me(user: User = Depends(get_current_user)):
    return {"id": user.id, "username": user.username, "nickname": user.nickname, "role": user.role}


def learning_material(publication, revision):
    details = revision.details
    return {
        "publication_id": publication.id,
        "version": revision.version,
        "scene": details.get("scene"),
        "kind": details.get("kind"),
        "content": revision.content,
        "scope": {key: details.get(key) for key in ("shop", "platform", "sku", "conditions")},
        "valid_until": publication.valid_until,
    }


class ProfileInput(Model):
    team: Short
    job: Short


@router.get("/employees")
def employees(
    after: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user=Depends(train),
    db: Session = Depends(get_db),
):
    stmt = (
        select(User, m.Profile)
        .outerjoin(m.Profile, m.Profile.user_id == User.id)
        .where(User.id > after, User.is_active.is_(True))
    )
    if user.role != "admin":
        profile = get(db, m.Profile, user.id)
        stmt = stmt.where(m.Profile.team == profile.team)
    return [
        {
            "id": person.id,
            "username": person.username,
            "team": profile.team if profile else None,
            "job": profile.job if profile else None,
        }
        for person, profile in db.execute(stmt.order_by(User.id).limit(limit))
    ]


@router.put("/employees/{employee}/profile")
def set_profile(
    employee: int,
    req: ProfileInput,
    admin=Depends(require_admin),
    db: Session = Depends(get_db),
):
    get(db, User, employee)
    db.merge(m.Profile(user_id=employee, team=req.team, job=req.job))
    audit(db, admin.id, "profile.update", employee)
    db.commit()
    return req


class LearningInput(Model):
    publication_id: PositiveInt


@router.post("/employees/{employee}/learning")
def assign_learning(
    employee: int,
    req: LearningInput,
    user=Depends(train),
    db: Session = Depends(get_db),
):
    in_team(db, user, employee)
    live(db, req.publication_id, "staff_learning")
    get(db, User, employee, True)
    progress = learning_progress(db, employee, req.publication_id)
    db.commit()
    return {"id": progress.id, "completed": progress.completed}


def learning_progress(db, employee, publication_id):
    progress = db.scalar(
        select(m.Learning).where(
            m.Learning.employee == employee,
            m.Learning.publication_id == publication_id,
        )
    )
    if progress is None:
        progress = m.Learning(employee=employee, publication_id=publication_id)
        db.add(progress)
        db.flush()
    return progress


@router.get("/learning")
def learning(user=Depends(get_current_user), db: Session = Depends(get_db)):
    practice_revisions = set(db.scalars(
        active("assessment").with_only_columns(m.Publication.revision_id).join(
            m.Question, m.Question.publication_id == m.Publication.id
        ).where(m.Question.approved.is_(True),
                ~m.Question.id.in_(select(m.QuestionBankEntry.question_id))).distinct()
    ))
    rows = db.execute(
        active("staff_learning")
        .outerjoin(m.Learning, (m.Learning.publication_id == m.Publication.id) & (m.Learning.employee == user.id))
        .add_columns(m.Learning)
        .order_by(m.Publication.id.desc())
    )
    return [
        learning_material(p, r) | {
            "assignment": task.id if task else None,
            "completed": bool(task and task.completed),
            "practice_available": r.id in practice_revisions and r.details.get("kind") in ("policy", "sop"),
        }
        for p, r, task in rows
    ]


@router.put("/learning/publications/{publication_id}/complete")
def complete_publication(
    publication_id: int, user=Depends(get_current_user), db: Session = Depends(get_db)
):
    get(db, User, user.id, True)
    live(db, publication_id, "staff_learning")
    task = learning_progress(db, user.id, publication_id)
    task.completed = True
    db.commit()
    return {"assignment": task.id, "completed": True}


@router.put("/learning/{assignment}/complete")
def complete(
    assignment: int, user=Depends(get_current_user), db: Session = Depends(get_db)
):
    task = owned(db, m.Learning, assignment, user)
    live(db, task.publication_id, "staff_learning")
    task.completed = True
    db.commit()
    return {"completed": True}


class SourceSpec(Model):
    publication_id: PositiveInt
    job: Short
    skill: Short
    difficulty: Difficulty = "basic"


class QuestionText(Model):
    prompt: BodyText
    answer: BodyText
    rubric: list[Short] = Field(min_length=1, max_length=10)
    redlines: list[Short] = Field(default_factory=list, max_length=10)


class CreateQuestion(SourceSpec, QuestionText):
    pass


def store_question(db, spec, content, author):
    data = {
        key: clean_material(getattr(content, key)).text for key in ("prompt", "answer")
    }
    for key in ("rubric", "redlines"):
        data[key] = [clean_material(v).text for v in getattr(content, key)]
    q = m.Question(**spec.model_dump(), **data, generated_by=author)
    db.add(q)
    db.flush()
    return q


@router.post("/questions", status_code=201)
def question(req: CreateQuestion, user=Depends(train), db: Session = Depends(get_db)):
    live(db, req.publication_id, "assessment")
    spec = SourceSpec(**{k: getattr(req, k) for k in SourceSpec.model_fields})
    q = store_question(db, spec, req, "manual")
    audit(db, user.id, "question.create", q.id)
    db.commit()
    return {"question_id": q.id, "approved": False}


@router.get("/questions")
def candidates(
    after: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100),
    user=Depends(train),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(m.Question)
        .where(m.Question.id > after, ~m.Question.id.in_(select(m.QuestionBankEntry.question_id)))
        .order_by(m.Question.id)
        .limit(limit)
    )
    return [
        snapshot(q) | {"approved": q.approved, "generated_by": q.generated_by}
        for q in rows
    ]


@router.put("/questions/{qid}/approve")
def approve(qid: int, user=Depends(train), db: Session = Depends(get_db)):
    q = get(db, m.Question, qid, True)
    live(db, q.publication_id, "assessment")
    q.approved = True
    audit(db, user.id, "question.approve", qid)
    db.commit()
    return {"approved": True}


@router.post("/generation", status_code=202)
def generate(req: SourceSpec, user=Depends(train), db: Session = Depends(get_db)):
    live(db, req.publication_id, "assessment")
    task = m.Generation(**req.model_dump(), requested_by=user.id, state="queued")
    db.add(task)
    db.commit()
    return {"task_id": task.id, "status": task.state}


@router.get("/generation/{task_id}")
def generation(task_id: int, user=Depends(train), db: Session = Depends(get_db)):
    task = get(db, m.Generation, task_id)
    return {
        "status": task.state,
        "question_id": task.question_id,
        "failure": task.failure,
    }


@router.post("/generation/{task_id}/retry")
def retry(task_id: int, user=Depends(train), db: Session = Depends(get_db)):
    task = get(db, m.Generation, task_id, True)
    live(db, task.publication_id, "assessment")
    if task.state != "failed":
        conflict("只有失败任务可重试")
    task.state, task.failure = "queued", None
    db.commit()
    return {"status": "queued"}


def snapshot(q):
    return {
        "id": q.id,
        "publication_id": q.publication_id,
        "skill": q.skill,
        "difficulty": q.difficulty,
        "prompt": q.prompt,
        "answer": q.answer,
        "rubric": q.rubric,
        "redlines": q.redlines,
    }


def owned(db, cls, key, user, lock=False):
    stmt = select(cls).where(cls.id == key, cls.employee == user.id)
    item = db.scalar(stmt.with_for_update() if lock else stmt)
    if not item:
        raise HTTPException(404, "记录不存在")
    return item


class Exam(Model):
    count: int = Field(default=1, ge=1, le=20)
    kind: Literal["exam", "practice"] = "exam"


@router.post("/employees/{employee}/attempts", status_code=201)
def issue(employee: int, req: Exam, user=Depends(train), db: Session = Depends(get_db)):
    profile = in_team(db, user, employee)
    prior = db.scalars(
        select(m.Attempt)
        .where(m.Attempt.employee == employee)
        .order_by(m.Attempt.id.desc())
    ).all()
    seen_ids = {q["id"] for a in prior for q in a.snapshot}
    seen_prompts = {q["prompt"].strip().casefold() for a in prior for q in a.snapshot}
    weak = []
    for a in prior:
        scores = a.manual or a.evaluation
        if scores:
            weak = [s["skill"] for s in scores if s["score"] < 7 or s.get("redline")]
            break
    live_ids = active("assessment").with_only_columns(m.Publication.id)
    rows = db.scalars(
        select(m.Question)
        .where(
            m.Question.job == profile.job,
            m.Question.approved.is_(True),
            m.Question.publication_id.in_(live_ids),
            ~m.Question.id.in_(select(m.QuestionBankEntry.question_id)),
        )
        .order_by(m.Question.id)
    ).all()
    if req.kind == "practice" and prior:
        rows = [
            q
            for q in rows
            if q.id not in seen_ids and q.prompt.strip().casefold() not in seen_prompts
        ]
    rows.sort(key=lambda q: (q.skill not in weak, q.id in seen_ids, q.id))
    if req.kind == "practice" and weak and not any(q.skill in weak for q in rows):
        conflict("缺少对应弱项的新练习题，请主管补题")
    if len(rows) < req.count:
        conflict("已审核且有效的适岗题目不足")
    a = m.Attempt(
        employee=employee,
        job=profile.job,
        kind=req.kind,
        state="answering",
        snapshot=[snapshot(q) for q in rows[: req.count]],
    )
    db.add(a)
    db.flush()
    audit(db, user.id, "attempt.assign", a.id)
    db.commit()
    return {"attempt_id": a.id, "kind": a.kind, "count": len(a.snapshot)}


def summary(a):
    return {
        "id": a.id,
        "employee": a.employee,
        "kind": a.kind,
        "state": a.state,
        "created_at": a.created_at,
        "count": len(a.snapshot),
        "failure": a.failure,
    }


class SelfPractice(Model):
    assignment: PositiveInt
    after_attempt_id: PositiveInt | None = None


@router.post("/practice", status_code=201)
def self_practice(req: SelfPractice, user=Depends(get_current_user), db: Session = Depends(get_db)):
    # Serialize practice creation per employee so retries and multiple tabs reuse a pending attempt.
    get(db, User, user.id, True)
    assignment = owned(db, m.Learning, req.assignment, user)
    learning_pub, revision = live(db, assignment.publication_id, "staff_learning")
    if revision.details.get("kind") not in ("policy", "sop"):
        conflict("请从已发布的 SOP 或业务规则开始练习")
    if not assignment.completed:
        conflict("请先阅读资料并标记已学")

    live_ids = active("assessment").with_only_columns(m.Publication.id)
    related_ids = set(db.scalars(
        select(m.Publication.id).where(
            m.Publication.revision_id == learning_pub.revision_id,
            m.Publication.purpose == "assessment",
        )
    ))
    prior = db.scalars(
        select(m.Attempt).where(m.Attempt.employee == user.id).order_by(m.Attempt.id.desc())
    ).all()
    related = [a for a in prior if a.kind == "practice" and
               len(a.snapshot) == 1 and a.snapshot[0]["publication_id"] in related_ids]
    if req.after_attempt_id is not None:
        previous = next((a for a in related if a.id == req.after_attempt_id), None)
        if previous is None:
            raise HTTPException(404, "练习记录不存在")
        scores = previous.manual or previous.evaluation or []
        if not scores:
            conflict("请等待本次练习评分后再复练")
        skills = {s["skill"] for s in scores if s["score"] < 7 or s.get("redline")}
        if not skills:
            conflict("本次练习已通过")
    else:
        skills = set()
    if related and (req.after_attempt_id is None or related[0].id > req.after_attempt_id):
        latest = related[0]
        if latest.state == "answering":
            live(db, latest.snapshot[0]["publication_id"], "assessment")
        return {"attempt_id": latest.id}

    seen_ids = {q["id"] for a in prior for q in a.snapshot}
    seen_prompts = {q["prompt"].strip().casefold() for a in prior for q in a.snapshot}
    stmt = select(m.Question).where(
        m.Question.approved.is_(True),
        m.Question.publication_id.in_(related_ids),
        m.Question.publication_id.in_(live_ids),
        ~m.Question.id.in_(select(m.QuestionBankEntry.question_id)),
    )
    if skills:
        stmt = stmt.where(m.Question.skill.in_(skills))
    question = next(
        (q for q in db.scalars(stmt.order_by(m.Question.id))
         if q.id not in seen_ids and q.prompt.strip().casefold() not in seen_prompts),
        None,
    )
    if question is None:
        conflict("这份资料暂时没有可练习的新题")
    attempt = m.Attempt(
        employee=user.id, job=question.job, kind="practice", state="answering", snapshot=[snapshot(question)],
    )
    db.add(attempt)
    db.flush()
    audit(db, user.id, "attempt.self_practice", attempt.id)
    db.commit()
    return {"attempt_id": attempt.id}


@router.get("/attempts")
def mine(user=Depends(get_current_user), db: Session = Depends(get_db)):
    return [
        summary(a)
        for a in db.scalars(
            select(m.Attempt)
            .where(m.Attempt.employee == user.id)
            .order_by(m.Attempt.id.desc())
        )
    ]


@router.get("/employees/{employee}/progress")
def progress(employee: int, user=Depends(train), db: Session = Depends(get_db)):
    in_team(db, user, employee)
    return {
        "attempts": [
            summary(a) | {"scores": (a.manual if a.state == "published" else None)
                          if a.kind == "formal" else a.manual or a.evaluation}
            for a in db.scalars(
                select(m.Attempt)
                .where(m.Attempt.employee == employee)
                .order_by(m.Attempt.id.desc())
            )
        ],
        "learning": [
            {
                "assignment": t.id,
                "publication_id": t.publication_id,
                "completed": t.completed,
            }
            for t in db.scalars(
                select(m.Learning).where(m.Learning.employee == employee)
            )
        ],
    }


@router.get("/attempts/{attempt_id}")
def take(
    attempt_id: int, user=Depends(get_current_user), db: Session = Depends(get_db)
):
    a = owned(db, m.Attempt, attempt_id, user)
    run = db.get(m.AssessmentRun, a.id)
    from .assessment import phase
    feedback = (a.manual or []) if a.kind == "formal" and run and run.result else (
        [] if a.kind == "formal" else a.manual or a.evaluation or []
    )
    weak = {
        score["skill"] for score in feedback if score["redline"] or score["score"] < 7
    }
    reading = (
        [
            {"publication_id": p.id, "skill": r.details["scene"], "content": r.content}
            for p, r in db.execute(active("staff_learning"))
            if r.details["scene"] in weak
        ]
        if weak and a.kind != "formal"
        else []
    )
    sources = []
    for p, r in db.execute(
        select(m.Publication, m.Revision).join(m.Revision, m.Revision.id == m.Publication.revision_id)
        .where(m.Publication.id.in_({q["publication_id"] for q in a.snapshot}))
    ):
        learning_id = db.scalar(
            active("staff_learning").with_only_columns(m.Publication.id)
            .where(m.Publication.revision_id == p.revision_id)
            .order_by(m.Publication.id.desc()).limit(1)
        )
        sources.append({
            "publication_id": p.id, "version": r.version, "scene": r.details.get("scene"),
            "learning_publication_id": learning_id,
            "assignment": db.scalar(select(m.Learning.id).where(
                m.Learning.employee == user.id, m.Learning.publication_id == learning_id,
            )) if learning_id is not None else None,
        })
    return summary(a) | {
        "questions": [
            {k: q[k] for k in ("id", "skill", "difficulty", "prompt")} | (
                {"reference": q["answer"], "publication_id": q["publication_id"]}
                if a.kind == "diagnostic" and feedback else {}
            )
            for q in a.snapshot
        ],
        "feedback": feedback,
        "sources": sources,
        "recommended_reading": reading,
        "phase": phase(a, run) if a.kind == "formal" and run else None,
        "draft": (run.draft or {}) if run and a.state == "answering" else {},
        "result": ({
            key: run.result[key] for key in ("score", "ai_score", "manual_score", "passed", "redline", "version")
        } if run and run.result else None),
    }


class TrainingIssue(Model):
    question_id: PositiveInt
    reason: Short


@router.post("/attempts/{attempt_id}/content-issues", status_code=201)
def report_issue(
    attempt_id: int,
    req: TrainingIssue,
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = owned(db, m.Attempt, attempt_id, user)
    q = next((q for q in a.snapshot if q["id"] == req.question_id), None)
    if not q:
        raise HTTPException(404, "题目不在本次试卷中")
    issue = m.ContentIssue(
        publication_id=q["publication_id"],
        reporter=user.id,
        reason=clean_material(req.reason).text,
    )
    db.add(issue)
    db.flush()
    audit(db, user.id, "issue.report", issue.id)
    db.commit()
    return {"id": issue.id, "status": issue.status}


class Answer(Model):
    question_id: PositiveInt
    text: BodyText


class Submission(Model):
    answers: list[Answer] = Field(min_length=1, max_length=20)


@router.post("/attempts/{attempt_id}/submit")
def submit(
    attempt_id: int,
    req: Submission,
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    a = owned(db, m.Attempt, attempt_id, user, True)
    run = db.get(m.AssessmentRun, a.id)
    if run and any(len(answer.text) > 3000 for answer in req.answers):
        raise HTTPException(422, "每道题的答案最多 3000 字")
    if {x.question_id for x in req.answers} != {q["id"] for q in a.snapshot} or len(
        req.answers
    ) != len(a.snapshot):
        raise HTTPException(422, "每道题必须有且只有一个答案")
    answers = {str(x.question_id): clean_material(x.text).text for x in req.answers}
    if a.state != "answering":
        if answers == a.answers:
            return summary(a)
        conflict("已交卷")
    for q in a.snapshot:
        live(db, q["publication_id"], "assessment")
    a.answers, a.state = answers, "submitted"
    if run:
        run.draft = None
    db.commit()
    return summary(a)


class Score(Model):
    question_id: PositiveInt
    score: int = Field(strict=True, ge=0, le=10)
    feedback: Short
    redline: bool = False


class Grade(Model):
    scores: list[Score] = Field(min_length=1, max_length=20)


def validate_grade(a, result):
    by_id = {s.question_id: s for s in result.scores}
    if len(result.scores) != len(a.snapshot) or set(by_id) != {
        q["id"] for q in a.snapshot
    }:
        raise ValueError("评分缺题或题号不匹配")
    return [
        by_id[q["id"]].model_dump()
        | {
            "feedback": clean_material(by_id[q["id"]].feedback).text,
            "skill": q["skill"],
            "publication_id": q["publication_id"],
        }
        for q in a.snapshot
    ]


class ManualGrade(Grade):
    reason: Short


@router.get("/attempts/{attempt_id}/marking")
def marking(attempt_id: int, user=Depends(train), db: Session = Depends(get_db)):
    a = get(db, m.Attempt, attempt_id)
    in_team(db, user, a.employee)
    if a.kind in ("formal", "diagnostic"):
        conflict("请打开新版考核评阅")
    if a.state == "answering":
        conflict("尚未交卷")
    return summary(a) | {
        "questions": a.snapshot,
        "answers": a.answers,
        "ai": a.evaluation,
        "manual": a.manual,
    }


@router.put("/attempts/{attempt_id}/review")
def manual_review(
    attempt_id: int,
    req: ManualGrade,
    user=Depends(train),
    db: Session = Depends(get_db),
):
    a = get(db, m.Attempt, attempt_id, True)
    in_team(db, user, a.employee)
    if a.kind in ("formal", "diagnostic"):
        conflict("请打开新版考核评阅")
    if a.state == "answering":
        conflict("尚未交卷")
    try:
        a.manual = validate_grade(a, req)
    except ValueError:
        raise HTTPException(422, "评分必须完整覆盖每一道题") from None
    a.state = "reviewed"
    a.failure = None
    audit(db, user.id, "grade.review", a.id)
    for score in a.manual:
        score["reviewer"] = user.id
        score["reason"] = clean_material(req.reason).text
    db.commit()
    return summary(a)


@router.post("/attempts/{attempt_id}/retry-grading")
def regrade(attempt_id: int, user=Depends(train), db: Session = Depends(get_db)):
    a = get(db, m.Attempt, attempt_id, True)
    in_team(db, user, a.employee)
    if a.state != "manual_needed":
        conflict("当前状态不能重试")
    a.state, a.failure = "submitted", None
    db.commit()
    return summary(a)
