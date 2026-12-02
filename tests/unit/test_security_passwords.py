"""
Модульные тесты криптографического ядра парольной защиты (app/core/security/passwords.py).
Проверяют хеширование и верификацию Argon2id, эквивалентность канонической нормализации
Unicode NFKC, детекцию ослабленных параметров хеша, неблокирующее выполнение в выделенном
пуле потоков password-hash и соблюдение правил парольной политики NIST SP 800-63B-4.
"""

import asyncio
import threading
from unittest.mock import patch

import pytest
from argon2 import PasswordHasher

import app.core.security.passwords as passwords_mod
from app.core.constants import (
    PASSWORD_EXECUTOR_THREAD_PREFIX,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
)
from app.core.security.passwords import (
    check_password_policy,
    get_password_blocklist_size,
    hash_password,
    hash_password_async,
    is_password_compromised,
    normalize_password,
    password_needs_rehash,
    shutdown_password_executor,
    verify_dummy_password,
    verify_dummy_password_async,
    verify_password,
    verify_password_async,
)


def test_hash_and_verify_password_roundtrip() -> None:
    """
    Проверяет штатный цикл хеширования пароля алгоритмом Argon2id и последующей верификации:
    формируется строка формата $argon2id$, верный пароль подтверждается, а неверный отклоняется.
    """
    raw_password = "K9#mP2$vL7@qR4!_Valid"
    wrong_password = "K9#mP2$vL7@qR4!_Wrong"

    password_hash = hash_password(raw_password)

    assert password_hash.startswith("$argon2id$")
    assert verify_password(password_hash, raw_password) is True
    assert verify_password(password_hash, wrong_password) is False


@pytest.mark.parametrize(
    "corrupted_hash",
    [
        "",
        "not-a-hash",
        "$argon2id$v=19$m=65536,t=3,p=4$bad",
        "$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHQ$invalidsignature",
    ],
)
def test_verify_password_returns_false_on_corrupted_hash(corrupted_hash: str) -> None:
    """
    Проверяет, что передача пустого или синтаксически поврежденного хеша в verify_password
    безопасно возвращает False без возбуждения необработанных исключений.
    """
    assert verify_password(corrupted_hash, "K9#mP2$vL7@qR4!_Valid") is False


def test_nfkc_equivalent_passwords_verify_against_same_hash() -> None:
    """
    Проверяет, что канонически и совместимо эквивалентные по стандарту Unicode NFKC строки
    приводятся к единому представлению и успешно проходят взаимную верификацию по одному хешу.
    """
    # Монолитная форма U+00E9 и декомпозированная форма 'e' + U+0301
    composed_password = "Caf\u00e9_Secure_Pass_2026!"
    decomposed_password = "Cafe\u0301_Secure_Pass_2026!"

    assert composed_password != decomposed_password
    assert normalize_password(composed_password) == normalize_password(decomposed_password)

    composed_hash = hash_password(composed_password)
    assert verify_password(composed_hash, decomposed_password) is True

    # Полноширинные латинские символы и стандартные ASCII-символы
    fullwidth_password = "\uff21\uff22\uff23_Secure_Pass_2026!"
    ascii_password = "ABC_Secure_Pass_2026!"

    assert normalize_password(fullwidth_password) == normalize_password(ascii_password)
    fullwidth_hash = hash_password(fullwidth_password)
    assert verify_password(fullwidth_hash, ascii_password) is True


def test_password_needs_rehash_detects_weaker_parameters() -> None:
    """
    Проверяет, что свежий хеш с актуальными параметрами конфигурации не требует пересчета,
    а хеш с заниженными параметрами памяти и итераций помечается для прозрачного обновления.
    """
    raw_password = "K9#mP2$vL7@qR4!_Rehash"
    current_hash = hash_password(raw_password)
    assert password_needs_rehash(current_hash) is False

    weak_hasher = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1)
    weak_hash = weak_hasher.hash(normalize_password(raw_password))
    assert password_needs_rehash(weak_hash) is True


def test_verify_dummy_password_always_returns_false() -> None:
    """
    Проверяет, что холостая проверка пароля для выравнивания времени ответа
    всегда возвращает False.
    """
    assert verify_dummy_password("K9#mP2$vL7@qR4!_Dummy") is False


@pytest.mark.asyncio
async def test_async_password_wrappers_do_not_block_event_loop_and_use_named_threads() -> None:
    """
    Проверяет, что асинхронные обертки выгружают вычисления Argon2id в выделенный пул потоков
    с префиксом имени password-hash, не блокируют переключение задач в цикле событий asyncio
    и корректно пересоздают пул после вызова shutdown_password_executor.
    """
    recorded_threads: list[str] = []
    original_hash_password = passwords_mod.hash_password

    def _recording_hash_password(password: str) -> str:
        recorded_threads.append(threading.current_thread().name)
        return original_hash_password(password)

    running = True
    ticks = 0

    async def _event_loop_ticker() -> None:
        nonlocal ticks
        while running:
            await asyncio.sleep(0.001)
            ticks += 1

    ticker_task = asyncio.create_task(_event_loop_ticker())
    sample_password = "K9#mP2$vL7@qR4!_Async"

    try:
        with patch.object(
            passwords_mod,
            "hash_password",
            side_effect=_recording_hash_password,
        ):
            hashes = await asyncio.gather(
                hash_password_async(sample_password),
                hash_password_async(sample_password),
                hash_password_async(sample_password),
            )
    finally:
        running = False
        await ticker_task

    # Цикл событий обязан продолжать переключать фоновую корутину во время хеширования
    assert ticks > 0
    assert len(recorded_threads) == 3

    main_thread_name = threading.main_thread().name
    for thread_name in recorded_threads:
        assert thread_name.startswith(PASSWORD_EXECUTOR_THREAD_PREFIX)
        assert thread_name != main_thread_name

    # Проверка асинхронной верификации и холостой проверки
    generated_hash = hashes[0]
    assert await verify_password_async(generated_hash, sample_password) is True
    assert await verify_password_async(generated_hash, "Wrong_Password_2026!") is False
    assert await verify_dummy_password_async(sample_password) is False

    # Проверка безопасной остановки пула потоков и его автоматического пересоздания
    shutdown_password_executor()
    post_shutdown_threads: list[str] = []

    def _recording_post_shutdown(password: str) -> str:
        post_shutdown_threads.append(threading.current_thread().name)
        return original_hash_password(password)

    with patch.object(
        passwords_mod,
        "hash_password",
        side_effect=_recording_post_shutdown,
    ):
        recreated_hash = await hash_password_async(sample_password)

    assert recreated_hash.startswith("$argon2id$")
    assert len(post_shutdown_threads) == 1
    assert post_shutdown_threads[0].startswith(PASSWORD_EXECUTOR_THREAD_PREFIX)


def test_password_policy_length_boundaries() -> None:
    """
    Проверяет строгие граничные значения длины пароля после NFKC-нормализации:
    14 символов отклоняются, 15 и 128 символов допускаются, 129 символов отклоняются.
    """
    base_pattern = "K9#mP2$vL7@qR4!"
    repeated_stream = base_pattern * 10

    pwd_14 = repeated_stream[: PASSWORD_MIN_LENGTH - 1]
    pwd_15 = repeated_stream[:PASSWORD_MIN_LENGTH]
    pwd_128 = repeated_stream[:PASSWORD_MAX_LENGTH]
    pwd_129 = repeated_stream[: PASSWORD_MAX_LENGTH + 1]

    assert len(pwd_14) == 14
    assert len(pwd_15) == 15
    assert len(pwd_128) == 128
    assert len(pwd_129) == 129

    violation_14 = check_password_policy(pwd_14)
    assert violation_14 is not None
    assert pwd_14 not in violation_14

    assert check_password_policy(pwd_15) is None
    assert check_password_policy(pwd_128) is None

    violation_129 = check_password_policy(pwd_129)
    assert violation_129 is not None
    assert pwd_129 not in violation_129


def test_password_policy_rejects_blocklist_entry() -> None:
    """
    Проверяет загрузку словаря скомпрометированных паролей и отклонение известных
    записей из блоклиста без включения самого пароля в текст ошибки.
    """
    assert get_password_blocklist_size() > 0

    compromised_sample = "qwertyuiopasdfg"
    assert is_password_compromised(compromised_sample) is True
    assert is_password_compromised("123456789012345") is True

    violation = check_password_policy(compromised_sample)
    assert violation is not None
    assert compromised_sample not in violation


def test_password_policy_rejects_repeated_characters() -> None:
    """
    Проверяет отклонение паролей, состоящих из повторяющихся символов,
    и отсутствие проверяемого секрета в диагностическом сообщении.
    """
    for repeated_pwd in ("A" * 15, "7" * 15):
        violation = check_password_policy(repeated_pwd)
        assert violation is not None
        assert repeated_pwd not in violation


@pytest.mark.parametrize(
    "seq_password",
    [
        "abcdefghijklmno",
        "zyxwvutsrqponml",
        "012345678901234",
        "987654321098765",
    ],
)
def test_password_policy_rejects_monotonic_sequences(seq_password: str) -> None:
    """
    Проверяет отклонение возрастающих и убывающих алфавитно-цифровых последовательностей
    длиной 15 символов без раскрытия пароля в тексте ошибки.
    """
    violation = check_password_policy(seq_password)
    assert violation is not None
    assert seq_password not in violation


def test_password_policy_rejects_email_local_part_and_display_name() -> None:
    """
    Проверяет регистронезависимое отклонение паролей, содержащих локальную часть
    адреса электронной почты или значимые токены отображаемого имени пользователя.
    """
    email = "Artur.Yunusov@example.com"
    display_name = "Артур Юнусов"

    email_passwords = (
        "My_artur.yunusov_2026!",
        "My_ArturYunusov_2026!",
    )
    for pwd in email_passwords:
        violation = check_password_policy(pwd, email=email, display_name=display_name)
        assert violation is not None
        assert pwd not in violation

    name_passwords = (
        "Секрет_Артур_2026#",
        "Секрет_юнусов_2026#",
    )
    for pwd in name_passwords:
        violation = check_password_policy(pwd, email=email, display_name=display_name)
        assert violation is not None
        assert pwd not in violation


def test_password_policy_rejects_control_characters() -> None:
    """
    Проверяет отклонение паролей, содержащих управляющие ASCII-символы
    или юникодные разделители строк.
    """
    for invalid_pwd in (
        "Valid_Pass_2026!\x00",
        "Valid_Pass_2026!\n",
        "Valid_Pass_2026!\u2028",
    ):
        violation = check_password_policy(invalid_pwd)
        assert violation is not None
        assert invalid_pwd not in violation
