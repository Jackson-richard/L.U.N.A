"""Environment-driven application configuration."""

from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed application settings loaded from environment variables or .env."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    luna_env: Literal["development", "staging", "production", "test"] = "development"
    luna_app_name: str = "L.U.N.A. Backend"
    luna_app_version: str = "0.5.0-phase5"
    luna_api_v1_prefix: str = "/api/v1"
    luna_host: str = "0.0.0.0"
    luna_port: int = 8000
    luna_log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    luna_cors_origins: list[str] = Field(
        default_factory=lambda: ["http://localhost:8081", "http://localhost:19006"]
    )

    # Phase 3: Cognitive Engine (Gemini API) - never hardcoded
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-2.5-flash"
    gemini_fallback_model: str = "gemini-2.5-flash-lite"
    gemini_timeout_seconds: float = 25.0
    gemini_max_retries: int = 2

    # Phase 4: Voice Engine (Fish Audio API) - never hardcoded
    fish_audio_api_key: str | None = None
    fish_audio_voice_id: str = "5bbd039a382c483fa5f6a1fed89d0b2c"
    fish_audio_model: str = "s2.1-pro-free"
    fish_audio_base_url: str = "https://api.fish.audio"
    fish_audio_ws_url: str = "wss://api.fish.audio/v1/tts/live"
    fish_audio_timeout_seconds: float = 25.0
    fish_audio_max_text_chars: int = 800
    voice_cache_max_items: int = 24
    voice_cache_ttl_seconds: int = 600

    # Development API protection & rate limiting
    luna_dev_token: str | None = None
    cognitive_rate_limit_requests: int = 30
    cognitive_rate_limit_window_seconds: int = 60
    voice_rate_limit_requests: int = 20
    voice_rate_limit_window_seconds: int = 60
    proactive_rate_limit_requests: int = 12
    proactive_rate_limit_window_seconds: int = 60

    # Future Phase integration placeholders (never hardcoded)
    supabase_url: str | None = None
    database_url: str | None = None
    firebase_project_id: str | None = None


@lru_cache
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
