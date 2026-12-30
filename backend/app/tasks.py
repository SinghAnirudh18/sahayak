"""Celery pipeline for voice translation requests."""

import logging
import time
from pathlib import Path

from app.core.celery_app import celery_app
from app.db.models import TranslationLog
from app.db.session import SessionLocal
from app.services.cache_service import get_cached_translation, set_cached_translation
from app.services.stt_service import transcribe_audio
from app.services.translator_service import translate_medical_text
from app.services.tts_service import synthesize_speech


logger = logging.getLogger(__name__)


@celery_app.task(name="process_voice_translation", bind=True)
def process_voice_translation(
    self,
    request_id: str,
    audio_file_path: str,
    source_lang: str,
    target_lang: str,
    priority: str,
) -> None:
    start_time = time.perf_counter()
    db = SessionLocal()
    log = None

    try:
        log = db.query(TranslationLog).filter_by(request_id=request_id).one_or_none()
        if log is None:
            raise RuntimeError(f"Translation request not found: {request_id}")

        log.status = "processing"
        log.priority = priority
        db.commit()

        original_text = transcribe_audio(audio_file_path, language=source_lang)
        log.original_text = original_text
        db.commit()

        cached = get_cached_translation(original_text, source_lang, target_lang)
        if cached is not None:
            translated_text = cached.get("translated_text")
            audio_output_path = cached.get("audio_output_path")
            cache_hit = True
        else:
            translated_text = translate_medical_text(
                original_text, source_lang, target_lang
            )
            audio_output_path = synthesize_speech(
                translated_text, target_lang, f"{request_id}.mp3"
            )
            set_cached_translation(
                original_text,
                source_lang,
                target_lang,
                {
                    "translated_text": translated_text,
                    "audio_output_path": audio_output_path,
                },
            )
            cache_hit = False

        log.translated_text = translated_text
        log.audio_output_path = audio_output_path
        log.cache_hit = cache_hit
        log.latency_ms = int((time.perf_counter() - start_time) * 1000)
        log.status = "completed"
        db.commit()
    except Exception:
        db.rollback()
        if log is not None:
            try:
                log.status = "failed"
                log.latency_ms = int((time.perf_counter() - start_time) * 1000)
                db.commit()
            except Exception:
                db.rollback()
                logger.exception("Could not mark translation %s as failed", request_id)
        raise
    finally:
        db.close()
        try:
            Path(audio_file_path).unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove uploaded audio %s", audio_file_path)
