"""
Модульные тесты конфигурации приложения History Timeline.
Проверяет валидацию и нормализацию переменных окружения класса Settings,
значения по умолчанию параметров аутентификации и сессий, криптографическую длину
ключа JWT в байтах UTF-8 и производственные инварианты безопасности cookie.
"""

import pytest
from pydantic import SecretStr, ValidationError

from app.core.config.config import Settings

# Эталонный валидный секретный ключ JWT длиной 46 байт (>= 32 байт) для тестового окружения
VALID_TEST_JWT_SECRET: str = "test-jwt-secret-key-minimum-32-bytes-long-2026"


@pytest.fixture(autouse=True)
def setup_mandatory_db_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    Автоматическая фикстура для изоляции обязательных параметров подключения к базе данных
    и обязательного секретного ключа подписи JWT.
    Гарантирует успешное конструирование экземпляра Settings на изолированных контурах CI.
    """
    # Фиксация фиктивных значений обязательных полей конфигурации подключения к PostgreSQL
    monkeypatch.setenv("DB_HOST", "localhost")
    monkeypatch.setenv("DB_PORT", "5432")
    monkeypatch.setenv("DB_USER", "postgres")
    monkeypatch.setenv("DB_PASS", "mock_password")
    monkeypatch.setenv("DB_NAME", "timeline_db")

    # Фиксация валидного секретного ключа JWT длиной не менее 32 байт
    monkeypatch.setenv("JWT_SECRET_KEY", VALID_TEST_JWT_SECRET)


@pytest.mark.unit
def test_settings_app_env_normalized(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    Проверка нормализации строковых значений переменной APP_ENV.
    Краевые пробельные символы, табуляция и регистр должны приводиться к нижнему регистру.
    """
    # Проверка нормализации окружения prod с краевыми пробелами и верхним регистром
    monkeypatch.setenv("APP_ENV", "   PROD  ")
    settings_prod = Settings(_env_file=None)
    assert settings_prod.app_env == "prod"

    # Проверка нормализации окружения ci со спецсимволами табуляции и перевода строки
    monkeypatch.setenv("APP_ENV", "\t ci \n")
    settings_ci = Settings(_env_file=None)
    assert settings_ci.app_env == "ci"


@pytest.mark.unit
def test_settings_app_env_invalid_raises_validation_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверка отклонения недопустимого типа окружения.
    Значения вне Literal['local', 'ci', 'prod'] должны вызывать ValidationError.
    """
    # Установка значения окружения, не входящего в список допустимых литералов
    monkeypatch.setenv("APP_ENV", "staging")

    # Конструирование объекта конфигурации должно завершиться ошибкой валидации схемы
    with pytest.raises(ValidationError) as exc_info:
        Settings(_env_file=None)

    # Проверка указания проблемного атрибута app_env в тексте исключения
    assert "app_env" in str(exc_info.value)


@pytest.mark.unit
def test_settings_normalize_app_env_non_string_fallback() -> None:
    """
    Проверка обработки нестроковых и пустых значений в валидаторе normalize_app_env.
    Обеспечивает 100% ветвевое покрытие при передаче типов, отличных от str.
    """
    # Проверка сохранения целочисленного значения без вызова методов строки
    assert Settings.normalize_app_env(123) == 123

    # Проверка сохранения значения None без генерации AttributeError
    assert Settings.normalize_app_env(None) is None


@pytest.mark.unit
def test_settings_has_no_embed_allowed_hosts_attribute() -> None:
    """
    Проверка архитектурного инварианта: у класса Settings и его экземпляра
    отсутствует поле embed_allowed_hosts после переноса реестра доменов в константы ядра.
    """
    # Проверка отсутствия атрибута на уровне класса
    assert not hasattr(Settings, "embed_allowed_hosts")

    # Проверка отсутствия поля в словаре полей схемы Pydantic
    assert "embed_allowed_hosts" not in Settings.model_fields

    # Проверка отсутствия атрибута у сконструированного экземпляра
    settings_instance = Settings(_env_file=None)
    assert not hasattr(settings_instance, "embed_allowed_hosts")

    # Подтверждение отсутствия ранее удаленного дублирующего атрибута лимита описания
    assert not hasattr(settings_instance, "event_description_max_length")


@pytest.mark.unit
def test_settings_default_values(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    Проверка значений по умолчанию для контура аутентификации и безопасности cookie
    при отсутствии переопределений в переменных окружения и файле .env.
    """
    optional_env_vars = (
        "APP_ENV",
        "REFRESH_COOKIE_SECURE",
        "REFRESH_COOKIE_NAME",
        "ACCESS_TOKEN_TTL_MINUTES",
        "REFRESH_TOKEN_TTL_DAYS",
        "AUTH_MAX_FAILED_LOGINS",
        "AUTH_LOCKOUT_MINUTES",
    )
    for env_name in optional_env_vars:
        monkeypatch.delenv(env_name, raising=False)

    cfg = Settings(_env_file=None)

    assert cfg.app_env == "local"
    assert cfg.refresh_cookie_secure is True
    assert isinstance(cfg.jwt_secret_key, SecretStr)
    assert cfg.jwt_secret_key.get_secret_value() == VALID_TEST_JWT_SECRET
    assert VALID_TEST_JWT_SECRET not in repr(cfg.jwt_secret_key)

    assert cfg.access_token_ttl_minutes == 15
    assert cfg.refresh_token_ttl_days == 14
    assert cfg.refresh_cookie_name == "ht_refresh"
    assert cfg.auth_max_failed_logins == 10
    assert cfg.auth_lockout_minutes == 15


@pytest.mark.unit
def test_settings_missing_jwt_secret_key_raises_validation_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверка обязательности переменной окружения JWT_SECRET_KEY:
    при ее отсутствии конструирование Settings должно завершаться ошибкой ValidationError.
    """
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)

    with pytest.raises(ValidationError) as exc_info:
        Settings(_env_file=None)

    assert "jwt_secret_key" in str(exc_info.value)


@pytest.mark.unit
@pytest.mark.parametrize(
    "short_secret",
    [
        "",
        "   ",
        "a" * 31,
        "short-secret-key-31-bytes-12345",
        "б" * 15,
    ],
)
def test_settings_rejects_jwt_secret_shorter_than_32_bytes(
    monkeypatch: pytest.MonkeyPatch,
    short_secret: str,
) -> None:
    """
    Проверка отклонения секретных ключей JWT короче 32 байт в кодировке UTF-8
    и отсутствия утечки значения секрета в диагностическом сообщении ValidationError.
    """
    monkeypatch.setenv("JWT_SECRET_KEY", short_secret)

    with pytest.raises(ValidationError) as exc_info:
        Settings(_env_file=None)

    error_text = str(exc_info.value)
    # Проверка полного сокрытия входного значения параметра при hide_input_in_errors=True
    assert "input_value=" not in error_text

    # Проверка отсутствия непробельного значения секрета в тексте исключения
    # (пропуск чисто пробельной строки исключает ложное совпадение с 4-пробельным отступом Pydantic)
    if short_secret.strip():
        assert short_secret not in error_text


@pytest.mark.unit
def test_settings_accepts_jwt_secret_of_exact_32_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверка принятия нижней граничной длины секретного ключа JWT ровно в 32 байта UTF-8
    как для однобайтовых ASCII-символов, так и для двухбайтовых символов кириллицы.
    """
    ascii_secret_32b = "k" * 32
    assert len(ascii_secret_32b.encode("utf-8")) == 32
    monkeypatch.setenv("JWT_SECRET_KEY", ascii_secret_32b)
    cfg_ascii = Settings(_env_file=None)
    assert cfg_ascii.jwt_secret_key.get_secret_value() == ascii_secret_32b

    utf8_secret_32b = "б" * 16
    assert len(utf8_secret_32b.encode("utf-8")) == 32
    monkeypatch.setenv("JWT_SECRET_KEY", utf8_secret_32b)
    cfg_utf8 = Settings(_env_file=None)
    assert cfg_utf8.jwt_secret_key.get_secret_value() == utf8_secret_32b


@pytest.mark.unit
def test_settings_rejects_insecure_refresh_cookie_in_prod(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверка производственного инварианта безопасности: в окружении prod
    отключение флага Secure у сессионной cookie должно блокироваться ошибкой ValidationError.
    """
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("REFRESH_COOKIE_SECURE", "false")

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.unit
def test_settings_allows_insecure_refresh_cookie_in_non_prod(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверка допустимости отключения флага Secure у refresh-cookie в окружениях
    локальной разработки (local) и непрерывной интеграции (ci).
    """
    for env_name in ("local", "ci"):
        monkeypatch.setenv("APP_ENV", env_name)
        monkeypatch.setenv("REFRESH_COOKIE_SECURE", "false")

        cfg = Settings(_env_file=None)
        assert cfg.app_env == env_name
        assert cfg.refresh_cookie_secure is False
