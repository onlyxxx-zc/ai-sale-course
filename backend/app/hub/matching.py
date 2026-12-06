"""Deterministic lexical candidates for human review and test/train isolation."""

import hashlib
import re
import unicodedata

from sqlalchemy import select

from .models import Signature


def tokens(text):
    words = re.findall(
        r"[a-z0-9]+|[\u3400-\u9fff]+", unicodedata.normalize("NFKC", text).casefold()
    )
    return {
        token
        for word in words
        for token in (
            [word]
            if len(word) < 2 or word.isascii()
            else [word[i : i + 2] for i in range(len(word) - 1)]
        )
    }


def signature(text):
    normalized = re.sub(r"[\W_]", "", text).casefold()
    parts = {normalized[i : i + 3] for i in range(max(1, len(normalized) - 2))}
    return sorted(hashlib.sha256(part.encode()).hexdigest()[:16] for part in parts)[:48]


def closest(db, asset_id, text):
    if len(text.strip()) < 12:
        return None
    sig = set(signature(text))
    candidates = db.scalars(
        select(Signature).where(
            Signature.asset_id != asset_id, Signature.band.in_(sorted(sig)[:8])
        )
    )
    checked = set()
    for row in candidates:
        if row.asset_id in checked:
            continue
        checked.add(row.asset_id)
        other = set(row.signature)
        if len(sig & other) >= 0.82 * len(sig | other):
            return row.asset_id
    return None
