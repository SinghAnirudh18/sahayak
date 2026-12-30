"""Application settings loaded from the backend .env file or environment."""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    database_url: str
    redis_url: str
    groq_api_key: str
    stt_provider: str = "gnani"
    gnani_api_key: str = ""
    openai_api_key: str | None = None
    default_source_lang: str = "auto"
    default_target_lang: str = "en"

    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )


settings = Settings()
