"""Voice translation, status, audio, and audit endpoints."""

import logging
import shutil
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.db.models import TranslationLog
from app.db.session import get_db
from app.services.cache_service import get_cached_translation, set_cached_translation
from app.services.tts_service import AUDIO_OUTPUT_DIR, synthesize_speech
from app.tasks import process_voice_translation


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")
UPLOAD_DIR = Path(__file__).resolve().parents[2] / "audio_uploads"


def _log_response(log: TranslationLog) -> dict:
    return {
        "request_id": log.request_id,
        "status": log.status,
        "priority": log.priority,
        "source_lang": log.source_lang,
        "target_lang": log.target_lang,
        "original_text": log.original_text,
        "translated_text": log.translated_text,
        "cache_hit": log.cache_hit,
        "latency_ms": log.latency_ms,
        "audio_url": (
            f"/api/v1/audio/{log.request_id}"
            if log.status == "completed" and log.audio_output_path
            else None
        ),
        "created_at": log.created_at,
    }


@router.post("/translate-voice", status_code=202)
def translate_voice(
    file: UploadFile = File(...),
    source_lang: str = Form("auto"),
    target_lang: str = Form("en"),
    priority: str = Form("normal"),
    db: Session = Depends(get_db),
) -> dict:
    if priority not in {"urgent", "normal"}:
        raise HTTPException(status_code=400, detail="priority must be urgent or normal")

    request_id = str(uuid4())
    filename = Path(file.filename or "audio").name
    audio_path = UPLOAD_DIR / f"{request_id}_{filename}"
    persisted = False

    try:
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        with audio_path.open("wb") as output:
            shutil.copyfileobj(file.file, output)

        log = TranslationLog(
            request_id=request_id,
            source_lang=source_lang,
            target_lang=target_lang,
            priority=priority,
            original_text="",
            status="pending",
        )
        db.add(log)
        db.commit()
        persisted = True

        process_voice_translation.apply_async(
            args=[request_id, str(audio_path), source_lang, target_lang, priority],
            queue=priority,
            priority=9 if priority == "urgent" else 0,
        )
    except Exception as exc:
        db.rollback()
        if persisted:
            try:
                log.status = "failed"
                db.commit()
            except Exception:
                db.rollback()
                logger.exception("Could not mark translation %s as failed", request_id)
        audio_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=503, detail="Could not queue translation request"
        ) from exc
    finally:
        file.file.close()

    return {"request_id": request_id, "status": "pending", "priority": priority}


@router.get("/status/{request_id}")
def get_status(request_id: str, db: Session = Depends(get_db)) -> dict:
    log = db.query(TranslationLog).filter_by(request_id=request_id).one_or_none()
    if log is None:
        raise HTTPException(status_code=404, detail="Translation request not found")
    return _log_response(log)


@router.get("/audio/{request_id}")
def get_audio(request_id: str, db: Session = Depends(get_db)) -> FileResponse:
    log = db.query(TranslationLog).filter_by(request_id=request_id).one_or_none()
    if log is None or not log.audio_output_path:
        raise HTTPException(status_code=404, detail="Audio not found")

    audio_path = Path(log.audio_output_path)
    if not audio_path.is_file():
        raise HTTPException(status_code=404, detail="Audio not found")
    return FileResponse(audio_path, media_type="audio/mpeg")


@router.post("/tts/{request_id}")
def generate_translation_audio(request_id: str, db: Session = Depends(get_db)) -> dict:
    log = (
        db.query(TranslationLog)
        .filter_by(request_id=request_id)
        .with_for_update()
        .one_or_none()
    )
    if log is None:
        raise HTTPException(status_code=404, detail="Translation request not found")
    if log.status != "completed" or not log.translated_text:
        raise HTTPException(status_code=409, detail="Translation is not ready for audio")

    audio_url = f"/api/v1/audio/{request_id}"
    request_file = AUDIO_OUTPUT_DIR / f"{request_id}.mp3"
    existing_path = Path(log.audio_output_path) if log.audio_output_path else request_file
    if not existing_path.is_file():
        existing_path = request_file
    cached = existing_path.is_file()
    if not cached:
        phrase_cache = get_cached_translation(
            log.original_text, log.source_lang, log.target_lang
        )
        cached_path = phrase_cache.get("audio_output_path") if phrase_cache else None
        if (
            phrase_cache is not None
            and phrase_cache.get("translated_text") == log.translated_text
            and isinstance(cached_path, str)
            and Path(cached_path).is_file()
        ):
            existing_path = Path(cached_path)
            cached = True

    if not cached:
        try:
            existing_path = Path(
                synthesize_speech(
                    log.translated_text, log.target_lang, f"{request_id}.mp3"
                )
            )
            if not existing_path.is_file():
                raise RuntimeError("TTS did not create an audio file")
        except Exception as exc:
            db.rollback()
            logger.exception("Could not synthesize audio for %s", request_id)
            raise HTTPException(status_code=502, detail="Audio synthesis failed") from exc

    log.audio_output_path = str(existing_path)
    db.commit()
    set_cached_translation(
        log.original_text,
        log.source_lang,
        log.target_lang,
        {
            "translated_text": log.translated_text,
            "audio_output_path": str(existing_path),
            "audio_url": audio_url,
        },
    )
    return {"audio_url": audio_url, "cached": cached}


@router.get("/logs")
def get_logs(db: Session = Depends(get_db)) -> list[dict]:
    logs = (
        db.query(TranslationLog)
        .order_by(TranslationLog.created_at.desc(), TranslationLog.id.desc())
        .limit(50)
        .all()
    )
    return [
        {
            **_log_response(log),
            "id": log.id,
            "audio_output_path": log.audio_output_path,
        }
        for log in logs
    ]
