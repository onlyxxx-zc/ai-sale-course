from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import get_settings
from app.main import create_app
from app.models.database import get_db
from app.models.user import User
from app.services.auth import create_access_token


def test_only_the_configured_owner_can_manage_workspace_roles():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    User.__table__.create(engine)
    factory = sessionmaker(bind=engine)
    with factory.begin() as db:
        db.add_all([
            User(id=10, username="only", role="admin", hashed_password="unused", is_active=True),
            User(id=11, username="operator", nickname="only", role="admin", hashed_password="unused", is_active=True),
            User(id=12, username="member", role="user", hashed_password="unused", is_active=True),
        ])

    def database():
        with factory() as db:
            yield db

    def credentials(name):
        return {"Authorization": "Bearer " + create_access_token({"sub": name})}

    owner, operator, member = (credentials(name) for name in ("only", "operator", "member"))
    config = get_settings().model_copy(update={"backend_mode": "legacy", "workspace_super_admin_user_id": 10})
    app = create_app(config)
    app.dependency_overrides[get_db] = database
    try:
        client = TestClient(app)
        assert client.get("/api/accounts").status_code == 401
        assert client.get("/api/accounts", headers=operator).status_code == 403
        assert client.patch("/api/accounts/11/role", headers=operator, json={"role": "user"}).status_code == 403
        assert not client.get("/api/auth/me", headers=operator).json()["can_manage_accounts"]
        assert client.get("/api/auth/me", headers=owner).json()["can_manage_accounts"]
        listed = client.get("/api/accounts", headers=owner).json()
        assert listed[0]["is_super_admin"] and "hashed_password" not in listed[0]
        assert client.patch("/api/accounts/10/role", headers=owner, json={"role": "user"}).status_code == 409
        assert client.patch("/api/accounts/12/role", headers=owner, json={"role": "super_admin"}).status_code == 422
        assert client.patch("/api/accounts/12/role", headers=owner, json={"role": "admin"}).json()["role"] == "admin"
        assert client.get("/api/auth/me", headers=member).json()["role"] == "admin"
        assert client.get("/api/accounts", headers=member).status_code == 403
        assert client.patch("/api/accounts/12/role", headers=owner, json={"role": "user"}).json()["role"] == "user"
        assert client.get("/api/auth/me", headers=member).json()["role"] == "user"
        app.state.workspace_config = config.model_copy(update={"workspace_super_admin_user_id": 11})
        assert client.get("/api/accounts", headers=owner).status_code == 403
        assert client.get("/api/accounts", headers=operator).status_code == 403
    finally:
        client.close()
        engine.dispose()
