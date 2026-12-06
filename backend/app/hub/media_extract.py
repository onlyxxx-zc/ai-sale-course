"""Bounded extraction in the hub worker. No original media is sent to a model API."""

import math
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

MAX_FILE = 20 * 1024 * 1024
MAX_TEXT = 30000
MAX_PDF_PAGES = 30
MAX_PIXELS = 16_000_000
PARSER_VERSION = "media-1"


class MediaError(Exception):
    pass


@dataclass
class Page:
    number: int
    text: str
    regions: list[list[float]] = field(default_factory=list)


def detect_media(data, declared=None):
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) > 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if declared in {"text/plain", "text/markdown", "text/html"}:
        return declared
    if declared in {None, "application/octet-stream"}:
        try:
            if "\0" not in data.decode("utf-8-sig"):
                return "text/plain"
        except UnicodeError:
            pass
    raise MediaError("unsupported_type")


def run_pdf_tool(command, timeout=20):
    try:
        result = subprocess.run(command, capture_output=True, check=True, timeout=timeout)
    except FileNotFoundError:
        raise MediaError("pdf_tool_missing") from None
    except subprocess.TimeoutExpired:
        raise MediaError("pdf_timeout") from None
    except subprocess.CalledProcessError:
        raise MediaError("pdf_invalid_or_encrypted") from None
    return result.stdout


def open_image(data):
    try:
        with Image.open(BytesIO(data)) as image:
            if image.width * image.height > MAX_PIXELS or getattr(image, "n_frames", 1) != 1:
                raise MediaError("image_too_large_or_animated")
            return ImageOps.exif_transpose(image).convert("RGB")
    except (OSError, ValueError, Image.DecompressionBombError):
        raise MediaError("invalid_image") from None


def ocr(image):
    import numpy as np
    from rapidocr_onnxruntime import RapidOCR

    global _ocr_engine
    if _ocr_engine is None:
        _ocr_engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    image.thumbnail((2400, 2400))
    width, height = image.size
    # RapidOCR receives BGR when passed an ndarray.
    rows, _ = _ocr_engine(np.asarray(image)[:, :, ::-1].copy())
    lines, regions = [], []
    for points, text, confidence in rows or []:
        if confidence < 0.5 or not text.strip():
            continue
        xs, ys = zip(*points)
        coords = [min(xs) / width, min(ys) / height, max(xs) / width, max(ys) / height]
        if not all(math.isfinite(v) for v in coords):
            continue
        lines.append(text)
        regions.append([round(max(0, min(1, v)), 4) for v in coords])
    return "\n".join(lines), regions[:300]


_ocr_engine = None


def pdf_pages(data):
    with tempfile.TemporaryDirectory(prefix="hub-media-") as directory:
        path = Path(directory) / "original.pdf"
        path.write_bytes(data)
        info = run_pdf_tool(["pdfinfo", str(path)]).decode("utf-8", "replace")
        match = re.search(r"^Pages:\s+(\d+)\s*$", info, re.M)
        if not match:
            raise MediaError("pdf_invalid_or_encrypted")
        count = int(match[1])
        if not 0 < count <= MAX_PDF_PAGES:
            raise MediaError("pdf_page_limit")
        if shutil.which("pdftotext"):
            output = run_pdf_tool(["pdftotext", "-layout", "-enc", "UTF-8", str(path), "-"])
            texts = output.decode("utf-8", "replace").split("\f")
        else:
            # The Windows Poppler bundle may only provide rendering binaries.
            from pypdf import PdfReader
            from pypdf.errors import PdfReadError

            try:
                texts = [(page.extract_text() or "") for page in PdfReader(path).pages]
            except PdfReadError:
                raise MediaError("pdf_invalid_or_encrypted") from None
        for number in range(1, count + 1):
            body = texts[number - 1].strip() if number <= len(texts) else ""
            if body:
                yield Page(number, body)
                continue
            pixels = run_pdf_tool([
                "pdftoppm", "-f", str(number), "-l", str(number), "-scale-to", "2200",
                "-singlefile", str(path),
            ])
            text, regions = ocr(open_image(pixels))
            yield Page(number, text, regions)


def extract(data, media_type):
    if media_type == "application/pdf":
        pages = list(pdf_pages(data))
    elif media_type.startswith("image/"):
        text, regions = ocr(open_image(data))
        pages = [Page(1, text, regions)]
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeError:
            try:
                text = data.decode("gb18030")
            except UnicodeError:
                raise MediaError("text_encoding") from None
        if "\x00" in text:
            raise MediaError("text_encoding")
        pages = [Page(1, text.strip())]
    pages = [page for page in pages if page.text.strip()]
    if not pages:
        raise MediaError("no_text")
    if sum(len(page.text) for page in pages) > MAX_TEXT:
        raise MediaError("text_limit")
    return pages
