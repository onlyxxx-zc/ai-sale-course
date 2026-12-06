# -*- coding: utf-8 -*-
"""
AiWxChat 后端主入口
"""

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
import sqlalchemy

from app.config import Settings, get_settings
from app.deps import get_current_user
from app.models.database import get_engine, Base

# 导入所有模型以确保表被创建
from app.models.chat import (
    RawChat,
    KnowledgeChunk,
    Session,
    Contact,
    LabeledConversation,
    StagingConversation,
    CustomConversation,
    Material,
    KnowledgeArticle,
    Quiz,
    QuizAttempt,
)
from app.models.user import User
from app.models.student import Student
from app.models.student_report_binding import StudentReportBinding  # noqa: F401  确保 create_all 创建绑定表
from app.routers import auth, chats, presales
from app.services.schema_sync import (
    ensure_legacy_material_schema,
    ensure_legacy_raw_chat_schema,
    ensure_legacy_student_schema,
)

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期管理"""
    # 启动时创建数据库表
    app.state.db_initialized = False
    print("[INFO] Creating database tables...")
    try:
        engine = get_engine()
        if app.state.hub:
            from app.hub.models import HubBase

            if engine.dialect.name == "postgresql":
                with engine.begin() as connection:
                    connection.execute(sqlalchemy.text("CREATE EXTENSION IF NOT EXISTS vector"))

            User.__table__.create(bind=engine, checkfirst=True)
            HubBase.metadata.create_all(bind=engine)
            app.state.db_initialized = True
        else:
            _init_legacy_tables(engine)
            app.state.db_initialized = True
    except Exception as e:
        print(f"[WARN] Database init failed: {type(e).__name__}")
        if app.state.pilot:
            raise RuntimeError("Database initialization failed") from None
    yield


def _init_legacy_tables(engine):
    # 尝试启用 pgvector 扩展（仅 PostgreSQL 有效，SQLite 会跳过）
    try:
        with engine.connect() as conn:
            conn.execute(sqlalchemy.text("CREATE EXTENSION IF NOT EXISTS vector"))
            conn.commit()
            print("[INFO] pgvector extension enabled")
    except Exception as e:
        print(
            f"[INFO] pgvector extension skipped (non-PostgreSQL or not available): {e}"
        )
    # 无论 pgvector 是否成功，都要创建表
    Base.metadata.create_all(bind=engine)
    added_columns = ensure_legacy_raw_chat_schema(engine)
    if added_columns:
        print(f"[INFO] Patched legacy raw_chats columns: {', '.join(added_columns)}")
    added_material_columns = ensure_legacy_material_schema(engine)
    if added_material_columns:
        print(
            f"[INFO] Patched legacy materials columns: {', '.join(added_material_columns)}"
        )
    added_student_columns = ensure_legacy_student_schema(engine)
    if added_student_columns:
        print(
            f"[INFO] Patched legacy students columns: {', '.join(added_student_columns)}"
        )
    print("[INFO] Database tables ready")


def root(request: Request):
    """根路径"""
    return {"name": request.app.title, "version": "1.0.0", "status": "running"}


def health_check():
    """健康检查"""
    return {"status": "healthy"}


def readiness(request: Request):
    if not request.app.state.db_initialized:
        raise HTTPException(503, "Database schema is not ready")
    try:
        with get_engine().connect() as conn:
            conn.execute(sqlalchemy.text("SELECT 1"))
    except sqlalchemy.exc.SQLAlchemyError:
        raise HTTPException(503, "Database is not available") from None
    return {"status": "ready"}


def create_app(config: Settings) -> FastAPI:
    pilot = config.backend_mode in ("pilot", "hub")
    if pilot and (
        len(config.jwt_secret_key.encode()) < 32
        or "jwt_secret_key" not in config.model_fields_set
    ):
        raise RuntimeError(
            "Pilot mode requires a random JWT_SECRET_KEY of at least 32 bytes"
        )
    api = FastAPI(
        title="AiWxChat API",
        description="电商销售助手与聊天知识库 API",
        version="1.0.0",
        lifespan=lifespan,
    )
    api.state.pilot = pilot
    api.state.hub = config.backend_mode == "hub"
    api.state.workspace_config = config
    api.state.training_bridge_key = config.training_bridge_key
    api.state.db_initialized = False
    api.include_router(auth.router)
    if not api.state.hub:
        api.include_router(presales.router)
    if api.state.hub:
        from app.hub import assessment, curation, outputs, training
        from app.services.training_identity import hub_user
        from fastapi.exceptions import RequestValidationError
        from fastapi.responses import JSONResponse

        api.title = "电商素材、知识与员工培训中台"
        if config.training_bridge_key:
            api.dependency_overrides[get_current_user] = hub_user

        @api.exception_handler(RequestValidationError)
        async def invalid_input(request, exc):
            # Validation errors may contain raw customer records or employee answers.
            return JSONResponse(
                status_code=422,
                content={
                    "detail": [
                        {"loc": list(e["loc"]), "type": e["type"]} for e in exc.errors()
                    ]
                },
            )

        from app.hub import media, media_sources  # registers source endpoints on the media router

        for module in (curation, outputs, training, assessment, media):
            api.include_router(module.router)
    elif pilot:
        # Only the chat reads used to select a session/message are exposed in the pilot profile.
        for endpoint, fn, model in (
            ("/sessions", chats.get_sessions, chats.PaginatedResponse),
            ("/sessions/{session_id}", chats.get_session, chats.SessionResponse),
            ("/history/{session_id}", chats.get_chat_history, chats.PaginatedResponse),
        ):
            api.add_api_route(
                "/api/chats" + endpoint,
                fn,
                methods=["GET"],
                response_model=model,
                tags=["chats"],
                dependencies=[Depends(get_current_user)],
            )
    else:
        from app.routers import (
            accounts,
            admin,
            custom,
            export,
            extractor,
            filter,
            knowledge,
            labeling,
            materials,
            quiz,
            search,
            students,
            training_gateway,
        )

        api.add_middleware(
            CORSMiddleware,
            allow_origins=["*"],
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=[
                "X-Tos-Key",
                "X-Total-Examples",
                "X-Total-Rows",
                "X-Total-Tags",
                "X-Format",
                "X-Knowledge-Items",
                "Content-Disposition",
            ],
        )
        for module in (
            chats,
            search,
            knowledge,
            export,
            filter,
            labeling,
            admin,
            custom,
            students,
            extractor,
            quiz,
            training_gateway,
        ):
            api.include_router(module.router)
        api.include_router(accounts.router)
        api.include_router(materials.router, dependencies=[Depends(get_current_user)])
        api.include_router(auth.registration_router)
        api.include_router(training_gateway.media_router)
    api.add_api_route("/", root, methods=["GET"])
    api.add_api_route("/health", health_check, methods=["GET"])
    api.add_api_route("/ready", readiness, methods=["GET"])
    return api


app = create_app(settings)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=settings.api_host,
        port=settings.api_port,
        reload=settings.debug,
    )
