"""Stage 1: Gnani STT with Groq Whisper fallback."""

import asyncio
import logging
import subprocess
import tempfile
from pathlib import Path

from gnani.stt import GnaniSTTStreamClient
from groq import Groq

from app.core.config import settings


client = Groq(api_key=settings.groq_api_key)
logger = logging.getLogger(__name__)
MIN_AUDIO_BYTES = 3000
GNANI_LANGUAGE_CODES = {
    "auto": "indic-auto",
    "hi": "hi-IN",
    "en": "en-IN",
    "ta": "ta-IN",
    "te": "te-IN",
    "bn": "bn-IN",
    "mr": "mr-IN",
    "es": "es-ES",
    "fr": "fr-FR",
}


def _transcribe_with_groq(file_path: str, language: str = "auto") -> str:
    audio_path = Path(file_path)
    if not audio_path.is_file():
        raise RuntimeError(f"Audio file does not exist: {file_path}")

    request = {
        "model": "whisper-large-v3-turbo",
        "response_format": "json",
    }
    if language and language != "auto":
        request["language"] = language

    try:
        with audio_path.open("rb") as audio_file:
            request["file"] = (audio_path.name, audio_file.read())
            response = client.audio.transcriptions.create(**request)
        return response.text.strip()
    except Exception as exc:
        raise RuntimeError(f"Audio transcription failed for {file_path}: {exc}") from exc


def _convert_to_pcm16_16khz_mono(input_path: str) -> str:
    """Convert to raw PCM and append silence to flush the final segment."""
    with tempfile.NamedTemporaryFile(suffix=".pcm", delete=False) as temp_file:
        pcm_path = Path(temp_file.name)
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel", "error",
                "-y",
                "-i", input_path,
                "-f", "s16le",
                "-acodec", "pcm_s16le",
                "-ar", "16000",
                "-ac", "1",
                str(pcm_path),
            ],
            check=True,
            capture_output=True,
            timeout=60,
        )
        with pcm_path.open("ab") as pcm_file:
            pcm_file.write(b"\x00" * 32000)
        return str(pcm_path)
    except FileNotFoundError as exc:
        pcm_path.unlink(missing_ok=True)
        raise RuntimeError("ffmpeg is required for Gnani STT") from exc
    except subprocess.CalledProcessError as exc:
        pcm_path.unlink(missing_ok=True)
        raise RuntimeError("ffmpeg could not decode the audio file") from exc
    except Exception:
        pcm_path.unlink(missing_ok=True)
        raise


async def _transcribe_with_gnani_async(file_path: str, language: str = "auto") -> str:
    pcm_path = None
    try:
        pcm_path = _convert_to_pcm16_16khz_mono(file_path)
        language_code = GNANI_LANGUAGE_CODES.get(language, language) if language else "indic-auto"
        segments: list[str] = []
        errors: list[str] = []

        def on_transcript(event) -> None:
            if event.text and event.text.strip():
                segments.append(event.text.strip())

        def on_error(event) -> None:
            errors.append(event.message)

        async with GnaniSTTStreamClient(
            api_key=settings.gnani_api_key,
            model="prisma-v3.0",
            language_code=language_code,
            sample_rate=16000,
            format="verbatim",
            substitutions=[],
        ) as stream:
            with open(pcm_path, "rb") as pcm_file:
                transcripts = await stream.stream_audio(
                    pcm_file,
                    on_transcript=on_transcript,
                    on_error=on_error,
                )

        if errors:
            raise RuntimeError(f"Gnani STT stream error: {errors[0]}")
        if not segments:
            segments = [item.text.strip() for item in transcripts if item.text and item.text.strip()]
        return " ".join(segments)
    finally:
        if pcm_path is not None:
            Path(pcm_path).unlink(missing_ok=True)


def _transcribe_with_gnani(file_path: str, language: str = "auto") -> str:
    return asyncio.run(_transcribe_with_gnani_async(file_path, language))


def transcribe_audio(file_path: str, language: str = "auto") -> str:
    audio_path = Path(file_path)
    try:
        if not audio_path.is_file():
            raise RuntimeError(f"Audio file does not exist: {file_path}")
        if audio_path.stat().st_size < MIN_AUDIO_BYTES:
            return ""
    except OSError as exc:
        raise RuntimeError(f"Could not inspect audio file {file_path}: {exc}") from exc

    if settings.stt_provider == "gnani" and settings.gnani_api_key:
        try:
            return _transcribe_with_gnani(file_path, language)
        except Exception as exc:
            logger.warning("Gnani STT failed; falling back to Groq Whisper: %s", exc)

    return _transcribe_with_groq(file_path, language)
