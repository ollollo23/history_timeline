"""
Модуль криптографического хеширования паролей и проверки парольной политики платформы.
Реализует нормализацию Unicode NFKC, хеширование и верификацию по алгоритму Argon2id
(профиль RFC 9106 через argon2-cffi) в выделенном пуле потоков ThreadPoolExecutor,
защиту от атак по времени (Timing Attacks) и валидацию паролей по стандарту NIST SP 800-63B-4.
"""

import asyncio
import importlib.resources
import re
import threading
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from typing import Final

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from app.core.config.config import settings
from app.core.constants import (
    PASSWORD_EXECUTOR_THREAD_PREFIX,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
)

# Модульный экземпляр хешера Argon2id с параметрами безопасности по умолчанию (профиль RFC 9106)
_password_hasher: Final[PasswordHasher] = PasswordHasher()

# Примитивы синхронизации и состояние выделенного пула потоков для CPU-емкого хеширования
_executor_lock: Final[threading.Lock] = threading.Lock()
_password_executor: ThreadPoolExecutor | None = None

# Примитивы потокобезопасной ленивой генерации фиктивного хеша защиты от атак по времени
_dummy_hash_lock: Final[threading.Lock] = threading.Lock()
_dummy_password_hash: str | None = None

# Недопустимые категории символов Unicode: управляющие символы и разделители строк/абзацев
_FORBIDDEN_UNICODE_CATEGORIES: Final[frozenset[str]] = frozenset({"Cc", "Zl", "Zp"})


def _load_password_blocklist() -> frozenset[str]:
    """
    Загружает словарь скомпрометированных паролей из ресурсов пакета app.core.security.
    Пропускает пустые строки и комментарии, нормализует записи по форме NFKC + casefold
    и возвращает неизменяемое множество frozenset для поиска за время O(1).
    """
    resource = importlib.resources.files("app.core.security").joinpath(
        "data/password_blocklist.txt"
    )
    try:
        raw_text = resource.read_text(encoding="utf-8")
    except OSError as error:
        raise RuntimeError(
            "Файл блоклиста паролей 'app/core/security/data/password_blocklist.txt' не найден "
            "или недоступен для чтения. Сформируйте его перед запуском сервиса командой: "
            "python scripts/build_password_blocklist.py --source <путь_к_файлу_SecLists>"
        ) from error

    return frozenset(
        unicodedata.normalize("NFKC", line).casefold()
        for line in raw_text.splitlines()
        if line and not line.startswith("#")
    )


# Однократная загрузка нормализованного блоклиста в оперативную память при импорте модуля
_PASSWORD_BLOCKLIST: Final[frozenset[str]] = _load_password_blocklist()


def get_password_blocklist_size() -> int:
    """
    Возвращает количество уникальных записей в загруженном блоклисте паролей.
    """
    return len(_PASSWORD_BLOCKLIST)


def normalize_password(password: str) -> str:
    """
    Выполняет каноническую нормализацию пароля по стандарту Unicode NFKC
    перед подсчетом длины, проверкой политики и криптографическим хешированием.
    """
    return unicodedata.normalize("NFKC", password)


def is_password_compromised(password: str) -> bool:
    """
    Проверяет, входит ли пароль (после канонической нормализации NFKC и приведения
    к регистронезависимой форме casefold) в словарь скомпрометированных паролей.
    """
    normalized_casefold = normalize_password(password).casefold()
    return normalized_casefold in _PASSWORD_BLOCKLIST


def hash_password(password: str) -> str:
    """
    Синхронно вычисляет хеш Argon2id для предварительно нормализованного пароля.
    """
    normalized = normalize_password(password)
    return _password_hasher.hash(normalized)


def verify_password(password_hash: str, password: str) -> bool:
    """
    Синхронно проверяет соответствие пароля сохраненному хешу Argon2id.
    Безопасно перехватывает ошибки несовпадения и повреждения формата хеша, возвращая False.
    """
    normalized = normalize_password(password)
    try:
        _password_hasher.verify(password_hash, normalized)
    except VerifyMismatchError, VerificationError, InvalidHashError:
        return False
    return True


def password_needs_rehash(password_hash: str) -> bool:
    """
    Проверяет, требует ли существующий хеш пересчета в связи с обновлением параметров Argon2id.
    При передаче поврежденного хеша возвращает False.
    """
    try:
        return _password_hasher.check_needs_rehash(password_hash)
    except InvalidHashError, VerificationError:
        return False


def _get_password_executor() -> ThreadPoolExecutor:
    """
    Лениво инициализирует и возвращает выделенный пул потоков для хеширования паролей.
    Ограничивает количество одновременных вычислений Argon2id параметром password_hash_workers.
    """
    global _password_executor
    with _executor_lock:
        if _password_executor is None:
            _password_executor = ThreadPoolExecutor(
                max_workers=settings.password_hash_workers,
                thread_name_prefix=PASSWORD_EXECUTOR_THREAD_PREFIX,
            )
        return _password_executor


def verify_dummy_password(
    password: str = "dummy-timing-defense-password",
) -> bool:
    """
    Синхронно выполняет холостую проверку пароля против однократно сгенерированного
    фиктивного хеша Argon2id для выравнивания времени ответа при отсутствии пользователя
    или активной блокировке учетной записи. Всегда возвращает False.
    """
    global _dummy_password_hash
    if _dummy_password_hash is None:
        with _dummy_hash_lock:
            if _dummy_password_hash is None:
                _dummy_password_hash = hash_password("dummy-timing-defense-baseline-password")
    verify_password(_dummy_password_hash, password)
    return False


async def hash_password_async(password: str) -> str:
    """
    Асинхронно вычисляет хеш пароля Argon2id в выделенном пуле потоков,
    не блокируя основной цикл событий asyncio.
    """
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _get_password_executor(),
        hash_password,
        password,
    )


async def verify_password_async(password_hash: str, password: str) -> bool:
    """
    Асинхронно проверяет пароль против хеша Argon2id в выделенном пуле потоков.
    """
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _get_password_executor(),
        verify_password,
        password_hash,
        password,
    )


async def verify_dummy_password_async(
    password: str = "dummy-timing-defense-password",
) -> bool:
    """
    Асинхронно выполняет холостую проверку пароля в выделенном пуле потоков
    без блокировки цикла событий asyncio. Всегда возвращает False.
    """
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _get_password_executor(),
        verify_dummy_password,
        password,
    )


def shutdown_password_executor() -> None:
    """
    Корректно останавливает выделенный пул потоков хеширования паролей
    с отменой ожидающих в очереди задач при завершении жизненного цикла приложения.
    """
    global _password_executor
    with _executor_lock:
        if _password_executor is not None:
            _password_executor.shutdown(wait=True, cancel_futures=True)
            _password_executor = None


def _has_control_characters(raw_password: str, normalized_password: str) -> bool:
    """
    Проверяет наличие управляющих символов (категория Unicode Cc),
    а также разделителей строк и абзацев (категории Zl, Zp) в исходной
    и NFKC-нормализованной строках пароля.
    """
    for candidate in (raw_password, normalized_password):
        for ch in candidate:
            if unicodedata.category(ch) in _FORBIDDEN_UNICODE_CATEGORIES:
                return True
    return False


def _is_monotonic_sequence(value: str) -> bool:
    """
    Проверяет, образуют ли символы строки сплошную монотонную последовательность
    кодовых точек Unicode с шагом +1/-1 либо циклическую цифровую последовательность
    по модулю 10 с постоянным шагом +1 (012345678901234) или -1 (987654321098765).
    """
    if len(value) < 2:
        return False

    first_step = ord(value[1]) - ord(value[0])
    if first_step in (1, -1) and all(
        ord(value[i + 1]) - ord(value[i]) == first_step for i in range(len(value) - 1)
    ):
        return True

    if value.isascii() and value.isdigit():
        first_mod_step = (int(value[1]) - int(value[0])) % 10
        if first_mod_step in (1, 9) and all(
            (int(value[i + 1]) - int(value[i])) % 10 == first_mod_step
            for i in range(len(value) - 1)
        ):
            return True

    return False


def _build_contextual_forbidden_terms(email: str, display_name: str) -> set[str]:
    """
    Формирует множество запрещенных контекстных подстрок длиной не менее 4 символов
    из адреса электронной почты, отображаемого имени пользователя и названия сервиса.
    """
    forbidden: set[str] = {"historytimeline", "history timeline"}

    email_clean = unicodedata.normalize("NFKC", email).strip().casefold()
    if len(email_clean) >= 4:
        forbidden.add(email_clean)

    local_part = email_clean.split("@", 1)[0] if "@" in email_clean else email_clean
    if len(local_part) >= 4:
        forbidden.add(local_part)

    compact_local = "".join(re.findall(r"[^\W_]+", local_part))
    if len(compact_local) >= 4:
        forbidden.add(compact_local)

    for token in re.findall(r"[^\W_]+", local_part):
        if len(token) >= 4:
            forbidden.add(token)

    display_clean = unicodedata.normalize("NFKC", display_name).strip().casefold()
    if len(display_clean) >= 4:
        forbidden.add(display_clean)

    for token in re.findall(r"[^\W_]+", display_clean):
        if len(token) >= 4:
            forbidden.add(token)

    return forbidden


def check_password_policy(
    password: str,
    *,
    email: str = "",
    display_name: str = "",
) -> str | None:
    """
    Проверяет пароль на соответствие требованиям политики безопасности NIST SP 800-63B-4.
    Возвращает текст первого обнаруженного нарушения на русском языке (без включения
    самого пароля) либо None, если пароль полностью соответствует правилам.
    """
    # 1. Каноническая нормализация NFKC и подготовка регистронезависимой формы
    normalized = normalize_password(password)
    length = len(normalized)
    lowered = normalized.casefold()

    # 2. Проверка допустимых границ длины в символах после нормализации
    if length < PASSWORD_MIN_LENGTH or length > PASSWORD_MAX_LENGTH:
        return (
            f"Длина пароля должна составлять от {PASSWORD_MIN_LENGTH} "
            f"до {PASSWORD_MAX_LENGTH} символов."
        )

    # 3. Запрет управляющих символов и разделителей строк/абзацев Unicode
    if _has_control_characters(password, normalized):
        return "Пароль не должен содержать управляющие символы или переводы строк."

    # 4. Сверка со словарем скомпрометированных паролей
    if is_password_compromised(password):
        return (
            "Выбранный пароль входит в список распространенных или "
            "скомпрометированных паролей. Укажите другой пароль."
        )

    # 5. Блокировка строки из одного повторяющегося символа
    if len(set(lowered)) == 1:
        return "Пароль не может состоять из одного повторяющегося символа."

    # 6. Блокировка сплошных возрастающих, убывающих и циклических цифровых последовательностей
    if _is_monotonic_sequence(lowered) or _is_monotonic_sequence(normalized):
        return "Пароль не может представлять собой сплошную последовательность символов."

    # 7. Проверка на вхождение контекстных слов пользователя и названия сервиса
    forbidden_terms = _build_contextual_forbidden_terms(email, display_name)
    if any(term in lowered for term in forbidden_terms):
        return (
            "Пароль не должен содержать адрес электронной почты, "
            "отображаемое имя пользователя или название сервиса."
        )

    return None


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "check_password_policy",
    "get_password_blocklist_size",
    "hash_password",
    "hash_password_async",
    "is_password_compromised",
    "normalize_password",
    "password_needs_rehash",
    "shutdown_password_executor",
    "verify_dummy_password",
    "verify_dummy_password_async",
    "verify_password",
    "verify_password_async",
]
