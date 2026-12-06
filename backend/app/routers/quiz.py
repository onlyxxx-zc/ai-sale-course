# -*- coding: utf-8 -*-
"""
AI 考核 API
出题 → 答题 → AI评判 → 人工评测
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DBSession
from sqlalchemy import desc, func
from typing import Annotated, List, Optional
from pydantic import BaseModel, Field, StringConstraints
from datetime import datetime
from uuid import uuid4

from app.deps import require_admin
from app.models.database import get_db
from app.models.chat import Quiz, QuizAttempt
from app.models.quiz_scene import QuizScene
from app.services.quiz import (
    QuizGenerationError, ai_grade_answers, generate_quiz_questions,
)
from app.services.quiz_scenes import DEFAULT_QUIZ_COUNT, QUIZ_MAX_COUNT, plan_quiz, scene_catalog

router = APIRouter(prefix="/api/quiz", tags=["quiz"])


# ==================== 请求/响应模型 ====================

class QuizPlanRequest(BaseModel):
    category: str = Field("all", max_length=50)
    scene_ids: list[Annotated[str, Field(min_length=1, max_length=50)]] | None = Field(None, max_length=QUIZ_MAX_COUNT)
    count: int = Field(DEFAULT_QUIZ_COUNT, ge=1, le=QUIZ_MAX_COUNT)


class GenerateQuizRequest(QuizPlanRequest):
    title: Optional[str] = Field(None, description="试卷标题（可选）")


class QuizSceneInput(BaseModel):
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    group: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""
    weight: int = Field(1, ge=1, le=10)
    enabled: bool = True


class SubmitAnswersRequest(BaseModel):
    answers: List[dict] = Field(..., description="[{question_id, answer}]")


class HumanReviewRequest(BaseModel):
    human_score: float = Field(..., ge=0, le=100, description="人工总分 0-100")
    human_feedback: str = Field("", description="人工评语")


# ==================== API 端点 ====================

@router.get("/scenes")
def quiz_scenes(db: DBSession = Depends(get_db)):
    return {
        "scenes": [scene for scene in scene_catalog(db).values() if scene["enabled"]],
        "max_count": QUIZ_MAX_COUNT,
        "default_count": DEFAULT_QUIZ_COUNT,
    }


@router.get("/scenes/catalog")
def quiz_scene_catalog(db: DBSession = Depends(get_db)):
    return list(scene_catalog(db).values())


def save_scene(db, scene_id, req):
    catalog = scene_catalog(db)
    if any(row["label"].casefold() == req.label.casefold() for key, row in catalog.items() if key != scene_id):
        raise HTTPException(409, "已有同名的出题场景")
    db.merge(QuizScene(id=scene_id, **req.model_dump()))
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "已有同名的出题场景") from exc
    return scene_catalog(db)[scene_id]


@router.post("/scenes", status_code=201, dependencies=[Depends(require_admin)])
def create_quiz_scene(req: QuizSceneInput, db: DBSession = Depends(get_db)):
    return save_scene(db, f"scene_{uuid4().hex[:12]}", req)


@router.put("/scenes/{scene_id}", dependencies=[Depends(require_admin)])
def update_quiz_scene(scene_id: str, req: QuizSceneInput, db: DBSession = Depends(get_db)):
    if scene_id not in scene_catalog(db):
        raise HTTPException(404, "出题场景不存在")
    return save_scene(db, scene_id, req)


def requested_plan(req, db):
    try:
        return plan_quiz(scene_catalog(db), req.category, req.count, req.scene_ids)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/plan")
def preview_quiz_plan(req: QuizPlanRequest, db: DBSession = Depends(get_db)):
    return requested_plan(req, db)


@router.post("/generate")
def generate_quiz(req: GenerateQuizRequest, db: DBSession = Depends(get_db)):
    """AI 生成考核试卷"""
    plan = requested_plan(req, db)
    try:
        questions = generate_quiz_questions(db, plan)
    except QuizGenerationError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    if req.category == "all":
        scene = "全场景"
    else:
        scene = plan[0]["label"] if len(plan) == 1 else f"{len(plan)} 个指定场景"
    title = req.title or f"{scene}考核 #{db.query(func.count(Quiz.id)).scalar() + 1}"

    quiz = Quiz(
        title=title,
        category=req.category,
        questions_json=questions,
        question_count=len(questions),
        status="generated",
    )
    db.add(quiz)
    db.commit()
    db.refresh(quiz)

    return {
        "id": quiz.id,
        "title": quiz.title,
        "category": quiz.category,
        "question_count": quiz.question_count,
        "questions": questions,
    }


@router.get("/list")
def list_quizzes(
    category: Optional[str] = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    db: DBSession = Depends(get_db),
):
    """获取考核列表"""
    q = db.query(Quiz)
    if category:
        q = q.filter(Quiz.category == category)
    total = q.count()
    items = q.order_by(desc(Quiz.created_at)).offset(skip).limit(limit).all()

    result = []
    for quiz in items:
        attempt_count = db.query(func.count(QuizAttempt.id)).filter(
            QuizAttempt.quiz_id == quiz.id
        ).scalar()
        result.append({
            "id": quiz.id,
            "title": quiz.title,
            "category": quiz.category,
            "question_count": quiz.question_count,
            "status": quiz.status,
            "attempt_count": attempt_count,
            "created_at": quiz.created_at.isoformat() if quiz.created_at else None,
        })

    return {"total": total, "items": result}


@router.get("/{quiz_id}")
def get_quiz(quiz_id: int, db: DBSession = Depends(get_db)):
    """获取试卷详情（含题目）"""
    quiz = db.query(Quiz).filter(Quiz.id == quiz_id).first()
    if not quiz:
        raise HTTPException(status_code=404, detail="试卷不存在")

    return {
        "id": quiz.id,
        "title": quiz.title,
        "category": quiz.category,
        "question_count": quiz.question_count,
        "questions": quiz.questions_json,
        "status": quiz.status,
        "created_at": quiz.created_at.isoformat() if quiz.created_at else None,
    }


@router.delete("/{quiz_id}")
def delete_quiz(quiz_id: int, db: DBSession = Depends(get_db)):
    """删除试卷及其所有作答记录"""
    quiz = db.query(Quiz).filter(Quiz.id == quiz_id).first()
    if not quiz:
        raise HTTPException(status_code=404, detail="试卷不存在")

    db.query(QuizAttempt).filter(QuizAttempt.quiz_id == quiz_id).delete()
    db.delete(quiz)
    db.commit()

    return {"message": "删除成功", "id": quiz_id}


@router.post("/{quiz_id}/start")
def start_attempt(quiz_id: int, db: DBSession = Depends(get_db)):
    """开始作答 - 创建一条作答记录"""
    quiz = db.query(Quiz).filter(Quiz.id == quiz_id).first()
    if not quiz:
        raise HTTPException(status_code=404, detail="试卷不存在")

    attempt = QuizAttempt(
        quiz_id=quiz_id,
        status="answering",
    )
    db.add(attempt)
    db.commit()
    db.refresh(attempt)

    return {
        "attempt_id": attempt.id,
        "quiz_id": quiz_id,
        "status": "answering",
    }


@router.post("/attempt/{attempt_id}/submit")
def submit_answers(
    attempt_id: int,
    req: SubmitAnswersRequest,
    db: DBSession = Depends(get_db),
):
    """提交答案"""
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="作答记录不存在")
    if attempt.status not in ("answering",):
        raise HTTPException(status_code=400, detail="当前状态不允许提交答案")

    attempt.user_answers_json = req.answers
    attempt.status = "submitted"
    attempt.submitted_at = datetime.utcnow()
    db.commit()

    return {"message": "答案已提交", "attempt_id": attempt_id, "status": "submitted"}


@router.post("/attempt/{attempt_id}/ai-grade")
def ai_grade(attempt_id: int, db: DBSession = Depends(get_db)):
    """AI 评判答案"""
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="作答记录不存在")
    if attempt.status not in ("submitted",):
        raise HTTPException(status_code=400, detail="请先提交答案")

    quiz = db.query(Quiz).filter(Quiz.id == attempt.quiz_id).first()
    if not quiz:
        raise HTTPException(status_code=404, detail="试卷不存在")

    try:
        evaluations = ai_grade_answers(quiz.questions_json, attempt.user_answers_json)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI 评判失败: {str(e)}")

    scores = [e.get("score", 0) for e in evaluations]
    total = round(sum(scores) / len(scores) * 10, 1) if scores else 0

    attempt.ai_evaluation_json = evaluations
    attempt.ai_total_score = total
    attempt.status = "ai_graded"
    attempt.graded_at = datetime.utcnow()
    db.commit()

    return {
        "attempt_id": attempt_id,
        "evaluations": evaluations,
        "ai_total_score": total,
        "status": "ai_graded",
    }


@router.put("/attempt/{attempt_id}/human-review")
def human_review(
    attempt_id: int,
    req: HumanReviewRequest,
    db: DBSession = Depends(get_db),
):
    """人工评测"""
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="作答记录不存在")

    attempt.human_score = req.human_score
    attempt.human_feedback = req.human_feedback
    attempt.status = "human_reviewed"
    db.commit()

    return {
        "attempt_id": attempt_id,
        "human_score": req.human_score,
        "status": "human_reviewed",
    }


@router.get("/attempt/{attempt_id}")
def get_attempt(attempt_id: int, db: DBSession = Depends(get_db)):
    """获取作答详情"""
    attempt = db.query(QuizAttempt).filter(QuizAttempt.id == attempt_id).first()
    if not attempt:
        raise HTTPException(status_code=404, detail="作答记录不存在")

    quiz = db.query(Quiz).filter(Quiz.id == attempt.quiz_id).first()

    return {
        "id": attempt.id,
        "quiz_id": attempt.quiz_id,
        "quiz_title": quiz.title if quiz else None,
        "questions": quiz.questions_json if quiz else [],
        "user_answers": attempt.user_answers_json,
        "ai_evaluation": attempt.ai_evaluation_json,
        "ai_total_score": attempt.ai_total_score,
        "human_score": attempt.human_score,
        "human_feedback": attempt.human_feedback,
        "status": attempt.status,
        "created_at": attempt.created_at.isoformat() if attempt.created_at else None,
        "submitted_at": attempt.submitted_at.isoformat() if attempt.submitted_at else None,
        "graded_at": attempt.graded_at.isoformat() if attempt.graded_at else None,
    }


@router.get("/attempts/list")
def list_attempts(
    quiz_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    db: DBSession = Depends(get_db),
):
    """获取所有作答记录"""
    q = db.query(QuizAttempt)
    if quiz_id:
        q = q.filter(QuizAttempt.quiz_id == quiz_id)
    if status:
        q = q.filter(QuizAttempt.status == status)

    total = q.count()
    items = q.order_by(desc(QuizAttempt.created_at)).offset(skip).limit(limit).all()

    result = []
    for attempt in items:
        quiz = db.query(Quiz).filter(Quiz.id == attempt.quiz_id).first()
        result.append({
            "id": attempt.id,
            "quiz_id": attempt.quiz_id,
            "quiz_title": quiz.title if quiz else "未知试卷",
            "quiz_category": quiz.category if quiz else None,
            "ai_total_score": attempt.ai_total_score,
            "human_score": attempt.human_score,
            "status": attempt.status,
            "created_at": attempt.created_at.isoformat() if attempt.created_at else None,
            "submitted_at": attempt.submitted_at.isoformat() if attempt.submitted_at else None,
        })

    return {"total": total, "items": result}
