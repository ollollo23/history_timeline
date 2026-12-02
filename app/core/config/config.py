"""
Модуль централизованной конфигурации окружения и настроек приложения History Timeline.
Считывает переменные среды и значения из файла .env, выполняет предварительную
нормализацию и валидацию через Pydantic v2 и pydantic-settings.
"""

from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Определение абсолютного пути к корневой директории проекта (history_timeline)
BASE_DIR: Path = Path(__file__).resolve().parent.parent.parent.parent


class Settings(BaseSettings):
    """
    Централизованная конфигурация приложения и параметров инфраструктуры.
    Считывает переменные окружения и значения из корневого файла .env с валидацией через Pydantic v2.

    Архитектурное ограничение доступа к секретам:
    Открытое значение settings.jwt_secret_key.get_secret_value() разрешено читать
    исключительно в модуле app/core/security/tokens.py (помимо внутренней проверки
    длины в валидаторе конфигурации).
    """

    # Системное окружение и метаданные сервиса
    app_env: Literal["local", "ci", "prod"] = Field(
        default="local",
        description="Тип текущего окружения",
    )
    app_title: str = Field(
        default="History Timeline API",
        description="Название сервиса",
    )
    app_version: str = Field(
        default="1.0.0",
        description="Текущая версия API",
    )
    debug: bool = Field(
        default=False,
        description="Режим отладки и расширенного логирования",
    )

    # Безопасность: CORS и лимиты входящих данных
    cors_origins: list[str] = Field(
        default=["http://localhost:8000", "http://127.0.0.1:8000"],
        description="Список разрешенных источников для CORS-запросов",
    )
    max_request_body_bytes: int = Field(
        default=2097152,
        description="Максимальный размер тела входящего запроса в байтах (2 МБ)",
    )

    # Параметры аутентификации, JWT, сессионных cookie и политики блокировки входа
    jwt_secret_key: SecretStr = Field(
        ...,
        description="Секретный ключ подписи JWT (не менее 32 байт в UTF-8)",
    )
    jwt_algorithm: Literal["HS256"] = Field(
        default="HS256",
        description="Алгоритм криптографической подписи JWT",
    )
    jwt_issuer: str = Field(
        default="history-timeline",
        min_length=1,
        description="Издатель (iss) выпускаемых access-токенов",
    )
    jwt_audience: str = Field(
        default="history-timeline-api",
        min_length=1,
        description="Целевая аудитория (aud) выпускаемых access-токенов",
    )
    access_token_ttl_minutes: int = Field(
        default=15,
        ge=1,
        le=60,
        description="Время жизни access-токена в минутах (от 1 до 60)",
    )
    refresh_token_ttl_days: int = Field(
        default=14,
        ge=1,
        le=90,
        description="Время жизни refresh-токена в днях (от 1 до 90)",
    )
    refresh_cookie_name: str = Field(
        default="ht_refresh",
        min_length=1,
        max_length=64,
        pattern=r"^[a-zA-Z0-9_-]+$",
        description="Имя HTTP-only cookie для хранения refresh-токена",
    )
    refresh_cookie_secure: bool = Field(
        default=True,
        description="Флаг передачи refresh-cookie исключительно по HTTPS",
    )
    auth_max_failed_logins: int = Field(
        default=10,
        ge=1,
        le=100,
        description="Максимальное число неудачных попыток входа до блокировки (от 1 до 100)",
    )
    auth_lockout_minutes: int = Field(
        default=15,
        ge=1,
        le=1440,
        description="Длительность временной блокировки учетной записи в минутах (от 1 до 1440)",
    )
    password_hash_workers: int = Field(
        default=4,
        ge=1,
        le=16,
        description="Количество рабочих потоков пула хеширования паролей (от 1 до 16)",
    )

    # Обязательные параметры подключения к PostgreSQL
    db_host: str = Field(
        ...,
        description="Хост базы данных PostgreSQL",
    )
    db_port: int = Field(
        ...,
        description="Порт базы данных PostgreSQL",
    )
    db_user: str = Field(
        ...,
        description="Имя пользователя PostgreSQL",
    )
    db_pass: str = Field(
        ...,
        description="Пароль пользователя PostgreSQL",
    )
    db_name: str = Field(
        ...,
        description="Имя базы данных PostgreSQL",
    )

    # Конфигурация пула асинхронных соединений SQLAlchemy (asyncpg)
    db_pool_size: int = Field(
        default=5,
        description="Базовый размер пула соединений SQLAlchemy",
    )
    db_max_overflow: int = Field(
        default=10,
        description="Максимальное количество дополнительных соединений сверх пула",
    )
    db_pool_recycle: int = Field(
        default=1800,
        description="Время жизни соединения в пуле в секундах до переподключения",
    )
    db_echo: bool = Field(
        default=False,
        description="Логирование SQL-запросов движка",
    )

    # Параметры изолированного тестового окружения
    test_db_name: str = Field(
        default="timeline_test_db",
        description="Имя тестовой базы данных",
    )

    @field_validator("app_env", mode="before")
    @classmethod
    def normalize_app_env(cls, value: object) -> object:
        """
        Валидатор предварительной обработки значения APP_ENV.
        Очищает строку от пробелов и приводит к нижнему регистру перед передачей
        на проверку соответствия аннотации Literal['local', 'ci', 'prod'].
        """
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @field_validator("jwt_secret_key")
    @classmethod
    def validate_jwt_secret_key(cls, value: SecretStr) -> SecretStr:
        """
        Валидатор проверки криптографической длины секретного ключа подписи JWT.
        Согласно RFC 7518 (раздел 3.2) ключ алгоритма HS256 обязан содержать не менее
        32 байт в кодировке UTF-8. Значение ключа не включается в текст ошибки.
        """
        secret_bytes = value.get_secret_value().encode("utf-8")
        if len(secret_bytes) < 32:
            raise ValueError(
                "Секретный ключ JWT_SECRET_KEY должен содержать не менее 32 байт в кодировке UTF-8."
            )
        return value

    @model_validator(mode="after")
    def validate_production_cookie_security(self) -> Settings:
        """
        Поствалидатор согласованности настроек безопасности cookie в промышленном окружении.
        В режиме APP_ENV=prod флаг REFRESH_COOKIE_SECURE обязан быть установлен в True
        для исключения передачи сессионного cookie по незащищенному протоколу HTTP.
        """
        if self.app_env == "prod" and not self.refresh_cookie_secure:
            raise ValueError(
                "В промышленном окружении (APP_ENV=prod) параметр REFRESH_COOKIE_SECURE обязан быть установлен в True."
            )
        return self

    @property
    def database_url(self) -> str:
        """
        Формирование асинхронной строки подключения к основной СУБД для драйвера asyncpg.
        """
        return (
            f"postgresql+asyncpg://{self.db_user}:{self.db_pass}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )

    @property
    def test_database_url(self) -> str:
        """
        Формирование асинхронной строки подключения к тестовой СУБД для драйвера asyncpg.
        """
        return (
            f"postgresql+asyncpg://{self.db_user}:{self.db_pass}"
            f"@{self.db_host}:{self.db_port}/{self.test_db_name}"
        )

    # Конфигурация парсинга переменных окружения из корневого файла .env
    # hide_input_in_errors=True исключает утечку значений секретов в строках ValidationError
    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        hide_input_in_errors=True,
    )


# Инициализация глобального синглтона настроек сервиса
settings = Settings()
