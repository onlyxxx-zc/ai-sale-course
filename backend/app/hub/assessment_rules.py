"""Question selection and scoring for the employee assessment workflow."""

import random
import re
import unicodedata
from decimal import Decimal, ROUND_HALF_UP
from difflib import SequenceMatcher
from typing import Literal

from pydantic import Field, PositiveInt, model_validator

from app.services.curation import clean_material
from .common import Model, Short, conflict

Difficulty = Literal["basic", "intermediate", "advanced"]


class Point(Model):
    key: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,39}$")
    label: Short
    points: int = Field(ge=1, le=100)


class Tier(Model):
    difficulty: Difficulty
    count: int = Field(ge=1, le=12)


class RequiredSlot(Tier):
    skill: Short


class BlueprintInput(Model):
    job: Short
    required: list[RequiredSlot] = Field(min_length=1, max_length=12)
    adaptive: list[Tier] = Field(min_length=1, max_length=8)
    diagnostic_count: int = Field(default=5, ge=1, le=10)
    weak_threshold: int = Field(default=70, ge=1, le=100)
    pass_score: int = Field(default=75, ge=1, le=100)
    disagreement: int = Field(default=30, ge=1, le=100)

    @model_validator(mode="after")
    def validate_counts(self):
        if sum(slot.count for slot in self.required) != 12 or sum(slot.count for slot in self.adaptive) != 8:
            raise ValueError("正式卷必须有 12 道必考题和 8 道个性化题")
        return self


class PointScore(Model):
    key: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,39}$")
    earned: int = Field(strict=True, ge=0, le=100)
    evidence: str = Field(default="", max_length=120)


class QuestionScore(Model):
    question_id: PositiveInt
    points: list[PointScore] = Field(min_length=1, max_length=10)
    redline: bool
    feedback: Short


class StructuredGrade(Model):
    scores: list[QuestionScore] = Field(min_length=1, max_length=20)


def normalize_prompt(prompt):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", prompt).casefold())


def is_seen(prompt, seen):
    candidate = normalize_prompt(prompt)
    return candidate in seen or any(
        len(candidate) >= 15 and abs(len(candidate) - len(previous)) <= len(candidate) * 0.16
        and SequenceMatcher(None, candidate, previous, autojunk=False).ratio() >= 0.88
        for previous in seen
    )


def choose_formal(questions, rules, weights, seed):
    rng = random.Random(seed)
    plans = [(slot["difficulty"], slot.get("skill"))
             for group in ("required", "adaptive") for slot in rules[group] for _ in range(slot["count"])]
    by_slot = [
        [q for q in questions if q["difficulty"] == difficulty and (skill is None or q["skill"] == skill)]
        for difficulty, skill in plans
    ]

    def feasible(remaining, used):
        matched = {}

        def place(index, visited):
            for family in dict.fromkeys(q["family_id"] for q in by_slot[index]):
                if family in used or family in visited:
                    continue
                visited.add(family)
                if family not in matched or place(matched[family], visited):
                    matched[family] = index
                    return True
            return False

        return all(place(index, set()) for index in remaining)

    if not feasible(range(len(plans)), set()):
        labels = ", ".join(
            f"{skill or '个性化'}/{difficulty} 有 {len({q['family_id'] for q in options})} 组"
            for (difficulty, skill), options in dict(zip(plans, map(tuple, by_slot))).items()
        )
        conflict(f"20 道正式题的合格题组不足。{labels}。请补充未见过的题")
    chosen = []
    used = set()
    quota = {}
    adaptive_cap = 4
    for index, (_, skill) in enumerate(plans):
        possible = [q for q in by_slot[index] if q["family_id"] not in used]
        feasible_families = {
            family for family in dict.fromkeys(q["family_id"] for q in possible)
            if feasible(range(index + 1, len(plans)), used | {family})
        }
        candidates = [q for q in possible if q["family_id"] in feasible_families]
        reason = "岗位必考"
        if skill:
            question = rng.choice(candidates)
        else:
            capped = [q for q in candidates if quota.get(q["skill"], 0) < adaptive_cap]
            candidates = capped or candidates
            weak_skills = {q["skill"] for q in candidates if weights.get(q["skill"], 1) > 1}
            if weak_skills:
                selected_skill = rng.choices(sorted(weak_skills), [weights[value] for value in sorted(weak_skills)])[0]
                reason = "个人弱项"
            else:
                selected_skill = rng.choice(sorted({q["skill"] for q in candidates}))
                reason = "同难度补位"
            question = rng.choice([q for q in candidates if q["skill"] == selected_skill])
            quota[selected_skill] = quota.get(selected_skill, 0) + 1
        chosen.append(question | {"selection": reason})
        used.add(question["family_id"])
    return chosen


def validate_scores(questions, grade, *, require_evidence=False):
    by_id = {item.question_id: item for item in grade.scores}
    if len(grade.scores) != len(questions) or set(by_id) != {q["id"] for q in questions}:
        raise ValueError("评分必须完整覆盖每一道题")
    results = []
    for q in questions:
        row = by_id[q["id"]]
        points = {point.key: point for point in row.points}
        expected = {point["key"]: point for point in q["points"]}
        if len(row.points) != len(expected) or set(points) != set(expected):
            raise ValueError("评分点缺失、重复或不匹配")
        details = []
        for key, spec in expected.items():
            point = points[key]
            if point.earned > spec["points"] or (require_evidence and not point.evidence.strip()):
                raise ValueError("评分点分值或评分依据无效")
            details.append(spec | {"earned": point.earned, "evidence": clean_material(point.evidence).text})
        results.append({
            "question_id": q["id"], "score": sum(point["earned"] for point in details) / 10,
            "points": details, "redline": row.redline, "feedback": clean_material(row.feedback).text,
            "skill": q["skill"], "publication_id": q["publication_id"],
        })
    return results


def calculate_result(ai, manual, threshold, redline):
    def mean(grades):
        return sum(Decimal(str(row["score"])) * 10 for row in grades) / len(grades)

    def round_score(value):
        return float(value.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))

    ai_score = mean(ai)
    manual_score = mean(manual)
    total = round_score(manual_score * Decimal("0.70") + ai_score * Decimal("0.30"))
    return {
        "ai_score": round_score(ai_score), "manual_score": round_score(manual_score), "score": total,
        "passed": not redline and total >= threshold, "redline": redline,
    }
