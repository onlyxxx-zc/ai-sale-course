from sqlalchemy import func, select

from app.models.chat import KnowledgeArticle
from app.models.quiz_scene import QuizScene


DEFAULT_QUIZ_COUNT = 20
QUIZ_MAX_COUNT = 20
INITIAL_SCENES = {
    "course": ("商品咨询", "售前"),
    "knowledge": ("商品说明", "售前"),
    "sales": ("推荐促成", "售前"),
    "objection": ("异议处理", "售前"),
    "closing": ("催付成交", "成交"),
    "qa": ("使用问答", "售后"),
    "followup": ("售后跟进", "售后"),
}


def verified_sources():
    return (
        KnowledgeArticle.is_verified.is_(True),
        func.length(func.trim(KnowledgeArticle.recommended_response)) > 0,
    )


def scene_catalog(db):
    counts = dict(db.execute(select(KnowledgeArticle.scene_category, func.count()).where(
        *verified_sources()
    ).group_by(KnowledgeArticle.scene_category)).all())
    scenes = {
        key: {
            "id": key, "label": label, "group": group, "description": "", "weight": 1,
            "enabled": True, "source_count": counts.get(key, 0),
        }
        for key, (label, group) in INITIAL_SCENES.items()
    }
    for row in db.scalars(select(QuizScene).order_by(QuizScene.group, QuizScene.label)):
        scenes[row.id] = {
            "id": row.id, "label": row.label, "group": row.group, "description": row.description,
            "weight": row.weight, "enabled": row.enabled, "source_count": counts.get(row.id, 0),
        }
    return scenes


def plan_quiz(catalog, category, count, scene_ids=None):
    active = {key: row for key, row in catalog.items() if row["enabled"]}
    if category != "selected" and scene_ids is not None:
        raise ValueError("请切换为指定场景后再提交场景列表")
    if category == "all":
        chosen = list(active)
    elif category == "selected":
        if not scene_ids or len(set(scene_ids)) != len(scene_ids):
            raise ValueError("请选择至少一个场景，且场景不能重复")
        chosen = scene_ids
    else:
        chosen = [category]
    if not chosen:
        raise ValueError("当前没有已启用的出题场景")
    if any(key not in active for key in chosen):
        raise ValueError("所选场景已停用或不存在，请刷新场景列表")
    if len(chosen) > QUIZ_MAX_COUNT:
        raise ValueError(f"已选 {len(chosen)} 个场景，单卷最多 {QUIZ_MAX_COUNT} 题，请缩小本卷范围或拆成多卷")
    if not len(chosen) <= count <= QUIZ_MAX_COUNT:
        raise ValueError(f"题目数量须在 {len(chosen)}–{QUIZ_MAX_COUNT} 之间")
    chosen_set = set(chosen)
    chosen = [key for key in active if key in chosen_set]
    spare = count - len(chosen)
    weight_sum = sum(active[key]["weight"] for key in chosen)
    shares = {key: divmod(spare * active[key]["weight"], weight_sum) for key in chosen}
    quota = {key: 1 + part[0] for key, part in shares.items()}
    # Allocate the remaining whole questions by the largest fractional share.
    remaining = count - sum(quota.values())
    for key in sorted(chosen, key=lambda key: shares[key][1], reverse=True)[:remaining]:
        quota[key] += 1
    return [active[key] | {"count": quota[key]} for key in chosen]
