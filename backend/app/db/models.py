"""Database models for translation requests."""

from sqlalchemy import Boolean, CheckConstraint, Column, DateTime, Integer, String, Text, func

from app.db.session import Base


class TranslationLog(Base):
    __tablename__ = "translation_logs"
    __table_args__ = (
        CheckConstraint("priority IN ('urgent', 'normal')", name="ck_translation_logs_priority"),
        CheckConstraint(
            "status IN ('pending', 'processing', 'completed', 'failed')",
            name="ck_translation_logs_status",
        ),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    request_id = Column(String, unique=True, index=True, nullable=False)
    source_lang = Column(String(16), nullable=False)
    target_lang = Column(String(16), nullable=False)
    priority = Column(String(16), default="normal", nullable=False)
    original_text = Column(Text, nullable=False)
    translated_text = Column(Text, nullable=True)
    audio_output_path = Column(String, nullable=True)
    cache_hit = Column(Boolean, default=False, nullable=False)
    latency_ms = Column(Integer, nullable=True)
    status = Column(String(32), default="pending", nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
