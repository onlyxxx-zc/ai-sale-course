"""Forward the authenticated sales workspace session to staff training."""

import re

import requests
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.config import Settings
from app.deps import get_current_user
from app.models.user import User
from app.services.training_identity import sign_identity

router = APIRouter(prefix="/api/training", tags=["员工培训"])
media_router = APIRouter(prefix="/api/media-library", tags=["多模态素材库"])


def forward_request(origin, method, path, query, body, identity):
    with requests.Session() as client:
        client.trust_env = False
        return client.request(
            method, origin.rstrip("/") + path, params=query, data=body,
            headers={"X-Workspace-Identity": identity, "Content-Type": "application/json"},
            timeout=(3, 12), allow_redirects=False,
        )


def submit_workspace_image(settings: Settings, user: User, filename: str, data: bytes, mime: str) -> int:
    if (not settings.training_hub_url or len(settings.training_bridge_key) < 32
            or settings.jwt_secret_key == Settings.model_fields["jwt_secret_key"].default):
        raise ValueError("The workspace processing service is not configured")
    target = "/api/media-library/workspace-import"
    identity = sign_identity(user, "POST", target, settings.training_bridge_key)
    with requests.Session() as client:
        client.trust_env = False
        result = client.post(
            settings.training_hub_url.rstrip("/") + target,
            files={"file": (filename, data, mime)},
            headers={"X-Workspace-Identity": identity},
            timeout=(3, 15), allow_redirects=False,
        )
    if result.status_code != 202:
        raise ValueError("The processing service did not accept the image")
    return int(result.json()["id"])


async def body_bytes(request: Request) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 1024 * 1024:
            raise HTTPException(413, "请求内容过大")
    return bytes(body)


@router.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE"], include_in_schema=False)
def training(path: str, request: Request, user: User = Depends(get_current_user), body: bytes = Depends(body_bytes)):
    if not re.fullmatch(r"[a-z0-9_-]+(?:/[a-z0-9_-]+)*", path):
        raise HTTPException(404, "培训功能不存在")
    settings = request.app.state.workspace_config
    if not settings.training_hub_url or len(settings.training_bridge_key) < 32:
        raise HTTPException(503, "培训服务暂未连接，请联系管理员")
    if settings.jwt_secret_key == Settings.model_fields["jwt_secret_key"].default:
        raise HTTPException(503, "培训服务还未启用工作台身份认证，请联系管理员")
    target = f"/api/training/{path}"
    assertion = sign_identity(user, request.method, target, settings.training_bridge_key)
    try:
        result = forward_request(
            settings.training_hub_url, request.method, target, request.query_params.multi_items(), body, assertion,
        )
    except requests.RequestException:
        raise HTTPException(502, "暂时无法连接培训服务") from None
    if 300 <= result.status_code < 400 or result.status_code == 401:
        raise HTTPException(502, "培训服务无法验证工作台身份")
    return Response(result.content, status_code=result.status_code, media_type="application/json",
                    headers={"Cache-Control": "no-store"})


MEDIA_PATHS = {
    "GET": r"permissions|search|job-status|jobs(?:/\d+(?:/original)?)?|sources|sources/\d+/history|publications/\d+/original",
    "POST": r"uploads|jobs/\d+/retry|assets/\d+/(?:review|publish)|publications/\d+/withdraw|sources|sources/\d+/sync|sources/\d+/activate",
    "PUT": r"assets/\d+|sources/\d+",
}


async def media_body(request: Request) -> bytes:
    if request.method == "GET":
        return b""
    limit = 21 * 1024 * 1024 if request.url.path.endswith("/uploads") else 1024 * 1024
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > limit:
            raise HTTPException(413, "请求内容过大")
    return bytes(body)


@media_router.api_route("/{path:path}", methods=["GET", "POST", "PUT"], include_in_schema=False)
def media_gateway(path: str, request: Request, user: User = Depends(get_current_user),
                  body: bytes = Depends(media_body)):
    if not re.fullmatch(MEDIA_PATHS[request.method], path):
        raise HTTPException(404, "素材功能不存在")
    settings = request.app.state.workspace_config
    if (not settings.training_hub_url or len(settings.training_bridge_key) < 32
            or settings.jwt_secret_key == Settings.model_fields["jwt_secret_key"].default):
        raise HTTPException(503, "素材中台尚未连接，请联系管理员")
    target = f"/api/media-library/{path}"
    identity = sign_identity(user, request.method, target, settings.training_bridge_key)
    try:
        with requests.Session() as client:
            client.trust_env = False
            result = client.request(
                request.method, settings.training_hub_url.rstrip("/") + target,
                params=request.query_params.multi_items(), data=body, timeout=(3, 55),
                headers={"X-Workspace-Identity": identity,
                         "Content-Type": request.headers.get("Content-Type", "application/json")},
                allow_redirects=False,
            )
    except requests.RequestException:
        raise HTTPException(502, "暂时无法连接素材中台") from None
    if 300 <= result.status_code < 400 or result.status_code == 401:
        raise HTTPException(502, "素材中台无法验证工作台身份")
    headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
    for name in ("Content-Type", "Content-Disposition", "Content-Security-Policy"):
        if name in result.headers:
            headers[name] = result.headers[name]
    return Response(result.content, status_code=result.status_code, headers=headers)
