"""Stage 2: translate medical speech with the Groq LLM."""

import logging
import re
import time

from groq import Groq

from app.core.config import settings

logger = logging.getLogger(__name__)

# Reuse a single client with a tight timeout so a slow call never stalls the live room
client = Groq(api_key=settings.groq_api_key, timeout=8.0, max_retries=1)

PRIMARY_MODEL = "qwen/qwen3.8-27b"
FALLBACK_MODEL = "openai/gpt-oss-20b"

_THINK_TAG_RE = re.compile(r"<think>.*?</think>", flags=re.DOTALL)


def _clean_output(raw: str | None) -> str:
    if not raw:
        return ""
    # Strip any accidental thinking tags and surrounding quotes/whitespace
    cleaned = _THINK_TAG_RE.sub("", raw).strip()
    return cleaned.strip('"\'')


def _call_groq(model: str, system_prompt: str, user_text: str) -> str:
    response = client.chat.completions.create(
        model=model,
        temperature=0.0,
        max_tokens=256,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_text},
        ],
    )
    return _clean_output(response.choices[0].message.content)


def translate_medical_text(text: str, source_lang: str, target_lang: str) -> str:
    text = (text or "").strip()
    if not text:
        return ""
    if source_lang == target_lang:
        return text

    system_prompt = (
        f"Medical interpreter. Translate {source_lang} to {target_lang}. "
        "Keep medical terms, symptoms, dosages, and tone exact. "
        "Output ONLY the translation."
    )

    t0 = time.perf_counter()
    content = ""

    try:
        content = _call_groq(PRIMARY_MODEL, system_prompt, text)
    except Exception as exc:
        logger.warning("Primary model %s failed (%s); falling back to %s", PRIMARY_MODEL, exc, FALLBACK_MODEL)

    if not content:
        try:
            content = _call_groq(
                FALLBACK_MODEL,
                system_prompt,
                f"Translate from {source_lang} to {target_lang}: {text}",
            )
        except Exception as exc:
            logger.error("Fallback model %s also failed: %s", FALLBACK_MODEL, exc)

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    logger.info("[TIMING] llm_ms=%d model=%s (%s->%s)", elapsed_ms, PRIMARY_MODEL if content else FALLBACK_MODEL, source_lang, target_lang)

    if not content:
        logger.warning("Groq returned empty translation; returning source text (%s->%s)", source_lang, target_lang)
        return text

    return content
