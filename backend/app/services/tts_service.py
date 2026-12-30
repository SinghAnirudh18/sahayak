"""Stage 3: synthesize translated speech with Edge TTS."""

import asyncio
from pathlib import Path

import edge_tts


VOICE_MAP = {
    "en": "en-IN-NeerjaNeural",
    "hi": "hi-IN-SwaraNeural",
    "ta": "ta-IN-PallaviNeural",
    "te": "te-IN-ShrutiNeural",
    "bn": "bn-IN-TanishaaNeural",
    "mr": "mr-IN-AarohiNeural",
    "es": "es-ES-ElviraNeural",
    "fr": "fr-FR-DeniseNeural",
}

AUDIO_OUTPUT_DIR = Path(__file__).resolve().parents[2] / "audio_outputs"


async def synthesize_speech_async(
    text: str, target_lang: str, output_filename: str
) -> str:
    if not output_filename or Path(output_filename).name != output_filename:
        raise ValueError("output_filename must be a file name without directories")

    output_path = AUDIO_OUTPUT_DIR / Path(output_filename).with_suffix(".mp3")
    AUDIO_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    voice = VOICE_MAP.get(target_lang, VOICE_MAP["en"])
    communicate = edge_tts.Communicate(text, voice)
    await communicate.save(str(output_path))
    return str(output_path)


def synthesize_speech(text: str, target_lang: str, output_filename: str) -> str:
    return asyncio.run(synthesize_speech_async(text, target_lang, output_filename))
