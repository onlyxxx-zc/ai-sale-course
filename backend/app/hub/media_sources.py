"""Capture approved HTTPS sources and activate their reviewed snapshots."""

import hashlib
import http.client
import ipaddress
import re
import socket
import time
from datetime import timedelta
from html.parser import HTMLParser
from urllib.parse import parse_qsl, quote, urlsplit, urlunsplit

from fastapi import Depends, HTTPException, Request
from pydantic import Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.database import get_db
from app.services.curation import InvalidMaterial, clean_material
from . import curation, models as m
from .common import Model, Purpose, Short, audit, conflict, edit, get, review
from .media import job_view, queue, router
from .media_extract import MAX_FILE, MediaError, detect_media


class SourceInput(Model):
    url: str = Field(max_length=1000)
    title: Short
    interval_hours: int = Field(default=24, ge=1, le=720)
    allowed_uses: list[Purpose] = Field(default_factory=list, max_length=4)


class SourceSchedule(Model):
    paused: bool
    interval_hours: int = Field(ge=1, le=720)


class Activate(Model):
    job_id: int = Field(gt=0)
    purpose: Purpose
    versions: dict[int, int] = Field(min_length=1, max_length=30)
    allow_original: bool = False


def source_url(value, config):
    try:
        value = value.strip()
        if any(ord(char) < 33 or ord(char) == 127 for char in value) or "\\" in value:
            raise ValueError
        parts = urlsplit(value)
        host = parts.hostname or ""
        if (parts.scheme != "https" or parts.username is not None or parts.password is not None
                or parts.port not in (None, 443) or not re.fullmatch(r"[a-z0-9.-]+", host)):
            raise ValueError
        if any(key.lower() in {"token", "access_token", "api_key", "signature", "password", "auth"}
               for key, _ in parse_qsl(parts.query, max_num_fields=100)):
            raise ValueError
    except ValueError:
        raise MediaError("source_url_invalid") from None
    allowed = {entry.strip().lower() for entry in config.hub_media_source_hosts.split(",")}
    if host not in allowed:
        raise MediaError("source_host_not_allowed")
    path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~")
    query = quote(parts.query, safe="%/?@!$&'()*+,;=:-._~")
    normalized = urlunsplit(("https", host, path, query, ""))
    if len(normalized) > 1000:
        raise MediaError("source_url_invalid")
    return normalized


def public_address(host):
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    ips = [ipaddress.ip_address(row[4][0]) for row in addresses]
    if not ips or any(not ip.is_global or ip.is_multicast or
                      (ip.version == 6 and ip.ipv4_mapped is not None) for ip in ips):
        raise MediaError("source_address_not_public")
    return str(ips[0])


def fetch_source(url, config):
    parts = urlsplit(source_url(url, config))
    connection = http.client.HTTPSConnection(parts.hostname, timeout=10)
    # Pin the resolved address while retaining TLS hostname verification.
    address = public_address(parts.hostname)
    connection._create_connection = lambda _host, timeout, source: socket.create_connection(
        (address, 443), timeout, source
    )
    try:
        path = parts.path + ("?" + parts.query if parts.query else "")
        connection.request("GET", path, headers={
            "Accept": "text/html, text/plain, application/pdf, image/png, image/jpeg, image/webp",
            "Accept-Encoding": "identity", "User-Agent": "EcommerceContentHub/1.0",
        })
        response = connection.getresponse()
        if 300 <= response.status < 400:
            raise MediaError("source_redirect")
        if response.status != 200:
            raise MediaError("source_http_error")
        if response.getheader("Content-Encoding", "identity").lower() != "identity":
            raise MediaError("source_encoding_unsupported")
        mime = response.headers.get_content_type()
        if mime not in {"text/html", "text/plain", "application/pdf", "image/png", "image/jpeg", "image/webp"}:
            raise MediaError("unsupported_type")
        limit = 2 * 1024 * 1024 if mime == "text/html" else MAX_FILE
        deadline = time.monotonic() + 25
        body = bytearray()
        while len(body) <= limit:
            if time.monotonic() > deadline:
                raise MediaError("source_timeout")
            chunk = response.read1(min(65536, limit + 1 - len(body)))
            if not chunk:
                break
            body.extend(chunk)
        if not body or len(body) > limit:
            raise MediaError("source_size")
        return bytes(body), mime, response.headers.get_content_charset()
    finally:
        connection.close()


class PageText(HTMLParser):
    IGNORED = {"script", "style", "nav", "header", "footer", "noscript", "template", "svg"}
    BLOCK = {"p", "li", "tr", "br", "h1", "h2", "h3", "h4", "section", "div"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ignored = []
        self.parts = []
        self.article = []
        self.main_depth = 0

    def emit(self, value):
        if not self.ignored:
            self.parts.append(value)
            if self.main_depth:
                self.article.append(value)

    def handle_starttag(self, tag, _attrs):
        if tag in self.IGNORED:
            self.ignored.append(tag)
        elif tag in {"main", "article"} and not self.ignored:
            self.main_depth += 1
            self.emit("\n")
        elif tag in self.BLOCK:
            self.emit("\n")

    def handle_endtag(self, tag):
        if self.ignored and self.ignored[-1] == tag:
            self.ignored.pop()
        elif tag in {"main", "article"} and self.main_depth and not self.ignored:
            self.emit("\n")
            self.main_depth -= 1
        elif tag in self.BLOCK:
            self.emit("\n")

    def handle_data(self, data):
        self.emit(re.sub(r"\s+", " ", data))

    def normalized(self):
        body = "".join(self.article).strip() or "".join(self.parts)
        return "\n".join(line.strip() for line in body.splitlines() if line.strip())


def normalize(data, mime, charset):
    if mime not in {"text/html", "text/plain"}:
        return data, detect_media(data, mime)
    try:
        content = data.decode(charset or "utf-8-sig")
    except (UnicodeError, LookupError):
        try:
            content = data.decode("gb18030")
        except UnicodeError:
            raise MediaError("source_encoding_unsupported") from None
    if mime == "text/html":
        parser = PageText()
        parser.feed(content)
        parser.close()
        content = parser.normalized()
    if not content.strip() or "\x00" in content:
        raise MediaError("no_text")
    return content.strip().encode("utf-8"), mime


def source_view(source):
    return {
        "id": source.id, "url": source.url, "title": source.title, "interval_hours": source.interval_hours,
        "next_check": source.next_check, "last_check": source.last_check, "last_error": source.last_error,
        "latest_job_id": source.latest_job_id, "allowed_uses": source.allowed_uses,
    }


@router.post("/sources", status_code=201)
def add_source(req: SourceInput, request: Request, user=Depends(edit), db: Session = Depends(get_db)):
    try:
        url = source_url(req.url, request.app.state.workspace_config)
        title = clean_material(req.title).text
    except MediaError as exc:
        raise HTTPException(422, str(exc)) from None
    except InvalidMaterial:
        raise HTTPException(422, "请输入可识别的来源名称") from None
    source = m.MediaSource(
        title=title or "线上来源", url=url, interval_hours=req.interval_hours, created_by=user.id,
        allowed_uses=sorted(set(req.allowed_uses)), next_check=m.utcnow(),
    )
    db.add(source)
    try:
        db.flush()
    except IntegrityError:
        conflict("这个来源已添加")
    audit(db, user.id, "media.source.add", source.id)
    db.commit()
    return source_view(source)


@router.get("/sources")
def sources(user=Depends(edit), db: Session = Depends(get_db)):
    return [source_view(s) for s in db.scalars(select(m.MediaSource).order_by(m.MediaSource.id.desc()).limit(100))]


@router.put("/sources/{source_id}")
def schedule(source_id: int, req: SourceSchedule, user=Depends(edit), db: Session = Depends(get_db)):
    source = get(db, m.MediaSource, source_id, True)
    source.interval_hours = req.interval_hours
    source.next_check = None if req.paused else m.utcnow() + timedelta(hours=req.interval_hours)
    audit(db, user.id, "media.source.schedule", source.id)
    db.commit()
    return source_view(source)


@router.post("/sources/{source_id}/sync", status_code=202)
def sync(source_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    source = get(db, m.MediaSource, source_id, True)
    if source.next_check is None:
        conflict("请先恢复该来源的同步")
    source.next_check = m.utcnow()
    audit(db, user.id, "media.source.sync", source.id)
    db.commit()
    return source_view(source)


def process_source(db, config, fetch=None):
    fetch = fetch or fetch_source
    source = db.scalar(select(m.MediaSource).where(m.MediaSource.next_check <= m.utcnow())
                       .order_by(m.MediaSource.next_check, m.MediaSource.id)
                       .with_for_update(skip_locked=True).limit(1))
    if source is None:
        return False
    try:
        raw, mime, charset = fetch(source.url, config)
        data, mime = normalize(raw, mime, charset)
        previous = db.get(m.MediaJob, source.latest_job_id) if source.latest_job_id else None
        if previous is None or (hashlib.sha256(data).hexdigest(), mime) != (previous.input_digest, previous.media_type):
            job = queue(db, config, uid=source.created_by, data=data, title=source.title,
                        mime=mime, uses=source.allowed_uses, source_id=source.id, capture=source.latest_job_id)
            source.latest_job_id = job.id
        source.last_error = None
    except MediaError as exc:
        source.last_error = str(exc)
    except (OSError, ValueError, http.client.HTTPException):
        source.last_error = "source_unreachable"
    source.last_check = m.utcnow()
    source.next_check = source.last_check + timedelta(hours=source.interval_hours)
    return True


def publication_job_ids(source_id, purpose=None):
    statement = (select(m.Publication.id, m.MediaJob.id, m.Publication.purpose)
                 .join(m.Asset, m.Asset.id == m.Publication.asset_id)
                 .join(m.MediaJob, m.MediaJob.batch_id == m.Asset.batch_id)
                 .where(m.MediaJob.source_id == source_id, m.Publication.active.is_(True)))
    if purpose:
        statement = statement.where(m.Publication.purpose == purpose)
    return statement


@router.get("/sources/{source_id}/history")
def history(source_id: int, user=Depends(edit), db: Session = Depends(get_db)):
    source = get(db, m.MediaSource, source_id)
    snapshots = list(db.scalars(select(m.MediaJob).where(m.MediaJob.source_id == source_id)
                               .order_by(m.MediaJob.id.desc()).limit(50)))
    published = {}
    for _, job_id, purpose in db.execute(publication_job_ids(source_id)):
        published.setdefault(job_id, set()).add(purpose)
    result = []
    for job in snapshots:
        pages = []
        if job.batch_id:
            for asset in db.scalars(select(m.Asset).where(m.Asset.batch_id == job.batch_id).order_by(m.Asset.line)):
                item = curation.item_view(db, asset)
                pages.append({key: item[key] for key in ("id", "line", "version", "status", "content")})
        result.append(job_view(job) | {"pages": pages, "published": sorted(published.get(job.id, []))})
    return {"source": source_view(source), "snapshots": result}


@router.post("/sources/{source_id}/activate")
def activate(source_id: int, req: Activate, user=Depends(review), db: Session = Depends(get_db)):
    source = get(db, m.MediaSource, source_id, True)
    if source.latest_job_id != req.job_id:
        conflict("来源已出现更新版本，请重新查看快照")
    job = get(db, m.MediaJob, req.job_id, True)
    if job.source_id != source.id or job.state != "ready":
        conflict("快照尚未解析完成")
    assets = list(db.scalars(select(m.Asset).where(m.Asset.batch_id == job.batch_id)
                             .order_by(m.Asset.id).with_for_update().execution_options(populate_existing=True)))
    if not assets or {asset.id: asset.version for asset in assets} != req.versions:
        conflict("审核稿版本已变，请重新读取")
    if any(asset.state != "approved" for asset in assets):
        conflict("整版发布需要所有审核稿通过")
    previous = [row[0] for row in db.execute(publication_job_ids(source_id, req.purpose))]
    if previous:
        db.execute(update(m.Publication).where(m.Publication.id.in_(previous)).values(active=False))
    publications = [curation.publish_version(db, user, asset.id, curation.Publish(
        version=asset.version, purpose=req.purpose, allow_original=req.allow_original,
    ), source_switch=True) for asset in assets]
    audit(db, user.id, "media.source.activate", source.id)
    db.commit()
    return {"job_id": job.id, "publications": publications}
