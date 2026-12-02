"""
Схемы валидации и сериализации для контура аутентификации и авторизации (Pydantic v2).
Определяет контракты запросов регистрации (RegisterRequest) и входа (LoginRequest),
схемы ответов API (UserResponse, TokenResponse), а также неизменяемую модель текущего
субъекта доступа (Principal) с защитой инвариантов ролевой модели.
"""

import re
from datetime import datetime
from typing import Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator

from app.core.constants import (
    DISPLAY_NAME_MAX_LENGTH,
    DISPLAY_NAME_MIN_LENGTH,
    EMAIL_MAX_LENGTH,
    PASSWORD_MAX_LENGTH,
)
from app.core.enums import UserRole
from app.core.security.passwords import check_password_policy

# Базовый шаблон структуры адреса электронной почты: локальная часть @ домен с точкой без пробелов
_EMAIL_PATTERN: Final[re.Pattern[str]] = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

# Запрещенные юникодные разделители строк, способные исказить многострочные логи и заголовки
_FORBIDDEN_LINE_BREAKS: Final[frozenset[str]] = frozenset({"\x85", "\u2028", "\u2029"})


def _contains_control_chars(value: str) -> bool:
    """
    Проверяет наличие управляющих ASCII-символов (0x00-0x1F, 0x7F)
    или юникодных разделителей строк в переданной строке.
    """
    return any(ord(ch) < 32 or ord(ch) == 127 or ch in _FORBIDDEN_LINE_BREAKS for ch in value)


def _normalize_email(value: str) -> str:
    """
    Выполняет предварительную нормализацию и синтаксическую проверку email:
    удаляет краевые пробелы, приводит к нижнему регистру, проверяет длину до EMAIL_MAX_LENGTH
    и базовую структуру адреса без управляющих и пробельных символов.
    """
    normalized = value.strip().lower()
    if not (1 <= len(normalized) <= EMAIL_MAX_LENGTH):
        raise ValueError(
            f"Длина адреса электронной почты должна составлять от 1 до {EMAIL_MAX_LENGTH} символов."
        )

    if (
        _contains_control_chars(normalized)
        or any(ch.isspace() for ch in normalized)
        or not _EMAIL_PATTERN.fullmatch(normalized)
    ):
        raise ValueError("Некорректный формат адреса электронной почты.")

    return normalized


class RegisterRequest(BaseModel):
    """
    Схема валидации входящих данных при регистрации новой учетной записи пользователя.
    Нормализует email и отображаемое имя, запрещает лишние поля и проверяет пароль
    по политике безопасности NIST SP 800-63B-4 с учетом контекстных слов пользователя.
    """

    email: str = Field(
        ...,
        description="Адрес электронной почты пользователя",
    )
    password: SecretStr = Field(
        ...,
        description="Пароль пользователя (от 15 до 128 символов после нормализации NFKC)",
    )
    display_name: str = Field(
        ...,
        description="Публичное отображаемое имя пользователя",
    )

    model_config = ConfigDict(extra="forbid")

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        """
        Очищает пробелы по краям, приводит адрес электронной почты к нижнему регистру
        и проверяет его синтаксическую корректность.
        """
        return _normalize_email(value)

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, value: str) -> str:
        """
        Очищает отображаемое имя от краевых пробелов, проверяет допустимую длину
        и отсутствие управляющих символов.
        """
        cleaned = value.strip()
        if not (DISPLAY_NAME_MIN_LENGTH <= len(cleaned) <= DISPLAY_NAME_MAX_LENGTH):
            raise ValueError(
                f"Отображаемое имя должно содержать от {DISPLAY_NAME_MIN_LENGTH} "
                f"до {DISPLAY_NAME_MAX_LENGTH} символов."
            )

        if _contains_control_chars(cleaned):
            raise ValueError("Отображаемое имя не должно содержать управляющие символы.")

        return cleaned

    @model_validator(mode="after")
    def validate_password_strength(self) -> Self:
        """
        Выполняет проверку пароля на соответствие правилам NIST SP 800-63B-4
        с учетом нормализованного email и отображаемого имени без раскрытия пароля в ошибке.
        """
        violation = check_password_policy(
            self.password.get_secret_value(),
            email=self.email,
            display_name=self.display_name,
        )
        if violation is not None:
            raise ValueError(violation)

        return self


class LoginRequest(BaseModel):
    """
    Схема валидации учетных данных при входе пользователя в систему.
    Применяет нормализацию email и базовую проверку длины пароля без повторной проверки
    правил сложности, чтобы не блокировать вход при изменении парольной политики.
    """

    email: str = Field(
        ...,
        description="Адрес электронной почты пользователя",
    )
    password: SecretStr = Field(
        ...,
        description="Пароль учетной записи",
    )

    model_config = ConfigDict(extra="forbid")

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        """
        Очищает пробелы по краям, приводит адрес электронной почты к нижнему регистру
        и проверяет его формат.
        """
        return _normalize_email(value)

    @field_validator("password")
    @classmethod
    def validate_password_length(cls, value: SecretStr) -> SecretStr:
        """
        Проверяет непустоту и верхний предел длины пароля без вызова политики сложности
        и без включения самого значения пароля в сообщение об ошибке.
        """
        secret_len = len(value.get_secret_value())
        if not (1 <= secret_len <= PASSWORD_MAX_LENGTH):
            raise ValueError(
                f"Длина пароля должна составлять от 1 до {PASSWORD_MAX_LENGTH} символов."
            )

        return value


class UserResponse(BaseModel):
    """
    Схема публичного представления профиля пользователя в ответах API.
    Исключает конфиденциальные поля (хеш пароля, счетчики ошибок и версию токенов).
    """

    id: int = Field(
        ...,
        description="Первичный ключ пользователя",
    )
    email: str = Field(
        ...,
        description="Нормализованный адрес электронной почты",
    )
    display_name: str = Field(
        ...,
        description="Отображаемое имя пользователя",
    )
    role: UserRole = Field(
        ...,
        description="Актуальная роль пользователя в системе",
    )
    created_at: datetime = Field(
        ...,
        description="Временная метка регистрации учетной записи (UTC)",
    )

    model_config = ConfigDict(from_attributes=True)


class TokenResponse(BaseModel):
    """
    Схема ответа API при успешной регистрации, входе или обновлении access-токена.
    Refresh-токен передается исключительно в защищенном HttpOnly cookie и не включается в тело.
    """

    access_token: str = Field(
        ...,
        description="Короткоживущий JWT access-токен для заголовка Authorization: Bearer",
    )
    token_type: Literal["bearer"] = Field(
        default="bearer",
        description="Тип схемы авторизации токена",
    )
    expires_in: int = Field(
        ...,
        gt=0,
        description="Время жизни access-токена в секундах",
    )
    user: UserResponse = Field(
        ...,
        description="Профиль аутентифицированного пользователя",
    )

    model_config = ConfigDict(extra="forbid")


class Principal(BaseModel):
    """
    Неизменяемая модель контекста текущего субъекта доступа (принципала) в запросе.
    Гарантирует согласованность идентификатора пользователя и его роли на протяжении
    всего жизненного цикла обработки HTTP-запроса.
    """

    user_id: int | None = Field(
        default=None,
        description="Идентификатор пользователя в БД (None для неаутентифицированного гостя)",
    )
    role: UserRole = Field(
        ...,
        description="Роль субъекта доступа (guest, user или admin)",
    )
    display_name: str | None = Field(
        default=None,
        description="Отображаемое имя аутентифицированного пользователя",
    )

    model_config = ConfigDict(frozen=True, extra="forbid")

    @model_validator(mode="after")
    def validate_principal_invariants(self) -> Self:
        """
        Проверяет инвариант соответствия роли и идентификатора пользователя:
        гость не может иметь user_id, а аутентифицированный субъект обязан иметь user_id > 0.
        """
        if self.role is UserRole.GUEST and self.user_id is not None:
            raise ValueError("Гостевой принципал не может иметь идентификатор пользователя.")

        if self.role is not UserRole.GUEST and (self.user_id is None or self.user_id <= 0):
            raise ValueError("Аутентифицированный принципал должен иметь положительный user_id.")

        return self

    @property
    def is_authenticated(self) -> bool:
        """
        Возвращает True, если запрос выполняется от имени аутентифицированного пользователя.
        """
        return self.user_id is not None and self.role is not UserRole.GUEST

    @property
    def is_admin(self) -> bool:
        """
        Возвращает True, если текущий аутентифицированный субъект обладает правами администратора.
        """
        return self.is_authenticated and self.role is UserRole.ADMIN

    @classmethod
    def guest(cls) -> Self:
        """
        Создает канонический экземпляр неаутентифицированного гостевого субъекта доступа.
        """
        return cls(user_id=None, role=UserRole.GUEST, display_name=None)


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "LoginRequest",
    "Principal",
    "RegisterRequest",
    "TokenResponse",
    "UserResponse",
]
