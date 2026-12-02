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
    luna_app_version: str = "0.1.0-phase1"
    luna_api_v1_prefix: str = "/api/v1"
    luna_host: str = "0.0.0.0"
    luna_port: int = 8000
    luna_log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    luna_cors_origins: list[str] = Field(
        default_factory=lambda: ["http://localhost:8081", "http://localhost:19006"]
    )

    # Future Phase integration placeholders (optional in Phase 1, never hardcoded)
    gemini_api_key: str | None = None
    supabase_url: str | None = None
    database_url: str | None = None
    firebase_project_id: str | None = None


@lru_cache
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
