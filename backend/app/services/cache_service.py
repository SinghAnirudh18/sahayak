"""Redis cache for repeated translation phrases."""

import hashlib
import json
import logging
import string

import redis

from app.core.config import settings


logger = logging.getLogger(__name__)
redis_client = redis.Redis.from_url(settings.redis_url, decode_responses=True)
_PUNCTUATION_TO_SPACES = str.maketrans({char: " " for char in string.punctuation})


def normalize_text(text: str) -> str:
    return " ".join(text.lower().strip().translate(_PUNCTUATION_TO_SPACES).split())


def build_cache_key(text: str, source_lang: str, target_lang: str) -> str:
    digest = hashlib.sha256(normalize_text(text).encode("utf-8")).hexdigest()
    return f"sahayak:trans:{source_lang}:{target_lang}:{digest}"


def get_cached_translation(
    text: str, source_lang: str, target_lang: str
) -> dict | None:
    key = build_cache_key(text, source_lang, target_lang)
    try:
        cached = redis_client.get(key)
    except redis.exceptions.RedisError as exc:
        logger.warning("Translation cache read failed: %s", exc)
        return None

    if cached is None:
        return None

    try:
        payload = json.loads(cached)
    except (TypeError, ValueError) as exc:
        logger.warning("Invalid translation cache entry for %s: %s", key, exc)
        return None
    return payload if isinstance(payload, dict) else None


def set_cached_translation(
    text: str,
    source_lang: str,
    target_lang: str,
    payload: dict,
    ttl_seconds: int = 86400,
) -> bool:
    key = build_cache_key(text, source_lang, target_lang)
    try:
        return bool(redis_client.setex(key, ttl_seconds, json.dumps(payload)))
    except redis.exceptions.RedisError as exc:
        logger.warning("Translation cache write failed: %s", exc)
        return False
