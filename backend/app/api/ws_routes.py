"""WebRTC room signaling and live voice translation over WebSocket."""

import asyncio
import base64
import binascii
import json
import logging
import time
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.db.models import TranslationLog
from app.db.session import SessionLocal
from app.services.cache_service import get_cached_translation, set_cached_translation
from app.services.stt_service import transcribe_audio
from app.services.translator_service import translate_medical_text


logger = logging.getLogger(__name__)
router = APIRouter()
UPLOAD_DIR = Path(__file__).resolve().parents[2] / "audio_uploads"
MAX_AUDIO_CHUNK_BYTES = 10 * 1024 * 1024
LANGUAGES = {"hi", "en", "ta", "te", "bn", "mr", "es", "fr"}
MIME_EXTENSIONS = {
    "audio/webm": "webm",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
}


@dataclass
class Participant:
    websocket: WebSocket
    language: str | None = None


class RoomManager:
    def __init__(self) -> None:
        self.rooms: dict[str, dict[str, Participant]] = {}
        self.lock = asyncio.Lock()

    async def connect(self, room_id: str, role: str, websocket: WebSocket) -> bool:
        await websocket.accept()
        async with self.lock:
            room = self.rooms.setdefault(room_id, {})
            if role in room:
                duplicate = True
                peer = None
            else:
                duplicate = False
                peer = room.get("patient" if role == "doctor" else "doctor")
                room[role] = Participant(websocket)

        if duplicate:
            await websocket.send_json({"type": "error", "message": f"{role} is already in this room"})
            await websocket.close(code=1008)
            return False

        if peer is not None:
            await self._send(
                websocket,
                {"type": "peer_joined", "role": "patient" if role == "doctor" else "doctor", "language": peer.language},
            )
            await self._send(peer.websocket, {"type": "peer_joined", "role": role, "language": None})
        return True

    async def set_language(self, room_id: str, role: str, language: str) -> None:
        async with self.lock:
            participant = self.rooms.get(room_id, {}).get(role)
            if participant is not None:
                participant.language = language
        await self.send_to_other(room_id, role, {"type": "language", "role": role, "language": language})

    async def send_to_other(self, room_id: str, role: str, message: dict) -> None:
        other_role = "patient" if role == "doctor" else "doctor"
        async with self.lock:
            peer = self.rooms.get(room_id, {}).get(other_role)
        if peer is not None:
            await self._send(peer.websocket, message)

    async def broadcast(self, room_id: str, message: dict) -> None:
        async with self.lock:
            peers = list(self.rooms.get(room_id, {}).values())
        for peer in peers:
            await self._send(peer.websocket, message)

    async def disconnect(self, room_id: str, role: str, websocket: WebSocket) -> None:
        async with self.lock:
            room = self.rooms.get(room_id)
            if room is None or room.get(role, None) is None:
                return
            if room[role].websocket is not websocket:
                return
            del room[role]
            peer = next(iter(room.values()), None)
            if not room:
                del self.rooms[room_id]
        if peer is not None:
            await self._send(peer.websocket, {"type": "peer_left", "role": role})

    @staticmethod
    async def _send(websocket: WebSocket, message: dict) -> None:
        try:
            await websocket.send_json(message)
        except (RuntimeError, WebSocketDisconnect):
            logger.debug("WebSocket peer disconnected before message delivery")


room_manager = RoomManager()
active_translations: set[asyncio.Task] = set()


def _translate_audio_chunk(
    audio_bytes: bytes,
    extension: str,
    source_lang: str,
    target_lang: str,
    priority: str,
    sender: str,
) -> dict | None:
    """Run blocking ML and database calls outside the WebSocket event loop."""
    request_id = str(uuid4())
    audio_path = UPLOAD_DIR / f"{request_id}.{extension}"
    started = time.perf_counter()
    db = None
    log = None

    try:
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        audio_path.write_bytes(audio_bytes)
        original_text = (transcribe_audio(str(audio_path), language=source_lang) or "").strip()
        if sum(character.isalnum() for character in original_text) < 2:
            return None

        db = SessionLocal()
        log = TranslationLog(
            request_id=request_id,
            source_lang=source_lang,
            target_lang=target_lang,
            priority=priority,
            original_text=original_text,
            status="pending",
        )
        db.add(log)
        db.commit()

        cached = get_cached_translation(original_text, source_lang, target_lang)
        if cached is not None and isinstance(cached.get("translated_text"), str):
            translated_text = cached["translated_text"]
            cached_path = cached.get("audio_output_path")
            audio_output_path = (
                cached_path
                if isinstance(cached_path, str) and Path(cached_path).is_file()
                else None
            )
            cached_url = cached.get("audio_url")
            if (
                audio_output_path is None
                and isinstance(cached_url, str)
                and cached_url.startswith("/api/v1/audio/")
            ):
                cached_request_id = cached_url.removeprefix("/api/v1/audio/")
                previous_log = (
                    db.query(TranslationLog)
                    .filter_by(request_id=cached_request_id)
                    .one_or_none()
                )
                if (
                    previous_log is not None
                    and previous_log.audio_output_path
                    and Path(previous_log.audio_output_path).is_file()
                ):
                    audio_output_path = previous_log.audio_output_path
            cache_hit = True
        else:
            translated_text = translate_medical_text(original_text, source_lang, target_lang)
            audio_output_path = None
            set_cached_translation(
                original_text,
                source_lang,
                target_lang,
                {
                    "translated_text": translated_text,
                    "audio_output_path": None,
                    "audio_url": None,
                },
            )
            cache_hit = False

        log.translated_text = translated_text
        log.audio_output_path = audio_output_path
        log.cache_hit = cache_hit
        log.latency_ms = int((time.perf_counter() - started) * 1000)
        log.status = "completed"
        db.commit()

        return {
            "type": "translation",
            "request_id": request_id,
            "sender": sender,
            "source_lang": source_lang,
            "target_lang": target_lang,
            "priority": priority,
            "original_text": original_text,
            "translated_text": translated_text,
            "cache_hit": cache_hit,
            "latency_ms": log.latency_ms,
            "audio_url": f"/api/v1/audio/{request_id}" if audio_output_path else None,
        }
    except Exception:
        if db is not None:
            db.rollback()
            if log is not None:
                try:
                    log.status = "failed"
                    log.latency_ms = int((time.perf_counter() - started) * 1000)
                    db.commit()
                except Exception:
                    db.rollback()
                    logger.exception("Could not mark live translation %s as failed", request_id)
        raise
    finally:
        if db is not None:
            db.close()
        try:
            audio_path.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove live audio chunk %s", audio_path)


async def _handle_audio_chunk(room_id: str, role: str, message: dict) -> None:
    try:
        encoded = message.get("audio")
        if not isinstance(encoded, str) or len(encoded) > MAX_AUDIO_CHUNK_BYTES * 4 // 3 + 8:
            raise ValueError("Audio chunk is missing or too large")
        audio_bytes = base64.b64decode(encoded, validate=True)
        if not audio_bytes or len(audio_bytes) > MAX_AUDIO_CHUNK_BYTES:
            raise ValueError("Audio chunk is empty or too large")

        mime_type = str(message.get("mime_type", "audio/webm")).split(";", 1)[0].lower()
        extension = MIME_EXTENSIONS.get(mime_type)
        if extension is None:
            raise ValueError("Unsupported audio format")
        source_lang = message.get("source_lang")
        target_lang = message.get("target_lang")
        priority = message.get("priority", "normal")
        if (
            not isinstance(source_lang, str)
            or source_lang not in LANGUAGES
            or not isinstance(target_lang, str)
            or target_lang not in LANGUAGES
        ):
            raise ValueError("Unsupported source or target language")
        if not isinstance(priority, str) or priority not in {"urgent", "normal"}:
            raise ValueError("Priority must be urgent or normal")

        result = await asyncio.to_thread(
            _translate_audio_chunk,
            audio_bytes,
            extension,
            source_lang,
            target_lang,
            priority,
            role,
        )
        if result is None:
            return
        await room_manager.broadcast(room_id, result)
    except (ValueError, binascii.Error) as exc:
        await room_manager.broadcast(room_id, {"type": "translation_error", "sender": role, "message": str(exc)})
    except Exception:
        logger.exception("Live translation failed in room %s", room_id)
        await room_manager.broadcast(
            room_id,
            {"type": "translation_error", "sender": role, "message": "Translation failed for this audio chunk"},
        )


@router.websocket("/ws/room/{room_id}/{role}")
async def room_websocket(websocket: WebSocket, room_id: str, role: str) -> None:
    if role not in {"doctor", "patient"} or not room_id or len(room_id) > 64:
        await websocket.close(code=1008)
        return
    if not await room_manager.connect(room_id, role, websocket):
        return

    try:
        while True:
            try:
                message = await websocket.receive_json()
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "Invalid JSON message"})
                continue
            if not isinstance(message, dict):
                await websocket.send_json({"type": "error", "message": "Expected a JSON object"})
                continue

            message_type = message.get("type")
            if message_type in {"offer", "answer", "ice-candidate"}:
                await room_manager.send_to_other(room_id, role, message)
            elif message_type == "language":
                language = message.get("language")
                if language in LANGUAGES:
                    await room_manager.set_language(room_id, role, language)
                else:
                    await websocket.send_json({"type": "error", "message": "Unsupported language"})
            elif message_type == "audio_chunk":
                task = asyncio.create_task(_handle_audio_chunk(room_id, role, message))
                active_translations.add(task)
                task.add_done_callback(active_translations.discard)
            else:
                await websocket.send_json({"type": "error", "message": "Unknown message type"})
    except WebSocketDisconnect:
        pass
    finally:
        await room_manager.disconnect(room_id, role, websocket)
