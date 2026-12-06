from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.deps import get_current_user
from app.models.database import get_db
from app.models.quiz_scene import QuizScene
from app.routers.quiz import router
from app.services.quiz_scenes import plan_quiz


def test_manager_can_add_reweight_and_retire_a_scene():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    QuizScene.__table__.create(engine)
    with engine.begin() as connection:
        connection.exec_driver_sql("""
            CREATE TABLE knowledge_articles (
                scene_category TEXT, is_verified BOOLEAN, recommended_response TEXT
            )
        """)
    app = FastAPI()
    app.include_router(router)

    def db():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_db] = db
    role = SimpleNamespace(role="user")
    app.dependency_overrides[get_current_user] = lambda: role

    with TestClient(app) as client:
        base = "/api/quiz"
        scene = {"label": "物流异常", "group": "履约", "weight": 3, "description": "发货后物流停滞"}
        assert client.post(f"{base}/scenes", json=scene).status_code == 403
        role.role = "admin"
        created = client.post(f"{base}/scenes", json=scene)
        assert created.status_code == 201
        scene_id = created.json()["id"]
        assert client.post(f"{base}/scenes", json=scene).status_code == 409
        assert len(client.get(f"{base}/scenes").json()["scenes"]) == 8

        plan = client.post(f"{base}/plan", json={}).json()
        assert len(plan) == 8
        assert sum(row["count"] for row in plan) == 20
        assert all(row["count"] >= 1 for row in plan)
        assert next(row["count"] for row in plan if row["id"] == scene_id) == 5
        with engine.begin() as connection:
            connection.exec_driver_sql(
                "INSERT INTO knowledge_articles VALUES (?, TRUE, ?), (?, FALSE, ?)",
                (scene_id, "核查物流后回复", scene_id, "尚未验证的内容"),
            )
        catalog = client.get(f"{base}/scenes/catalog").json()
        assert next(row["source_count"] for row in catalog if row["id"] == scene_id) == 1

        scope = {"category": "selected", "scene_ids": [scene_id, "course"], "count": 6}
        focused = client.post(f"{base}/plan", json=scope).json()
        assert {row["id"]: row["count"] for row in focused} == {"course": 2, scene_id: 4}
        assert client.post(f"{base}/plan", json=scope | {"count": 1}).status_code == 422
        assert client.post(f"{base}/plan", json=scope | {"scene_ids": [scene_id, scene_id]}).status_code == 422

        assert client.put(f"{base}/scenes/{scene_id}", json=scene | {"enabled": False}).status_code == 200
        assert client.post(f"{base}/plan", json=scope).status_code == 422
        assert scene_id not in {row["id"] for row in client.post(f"{base}/plan", json={}).json()}


def test_more_than_twenty_scenes_can_be_split_into_targeted_papers():
    catalog = {str(index): {"id": str(index), "weight": 1, "enabled": True} for index in range(21)}
    with pytest.raises(ValueError, match="拆成多卷"):
        plan_quiz(catalog, "all", 20)
    assert len(plan_quiz(catalog, "selected", 20, list(catalog)[:20])) == 20
