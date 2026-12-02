"""
Консольная утилита (CLI) для создания новой учетной записи администратора
или повышения существующего зарегистрированного пользователя до роли admin.

Архитектурное правило безопасности:
Встроенные учетные записи и пароли администратора по умолчанию в коде приложения,
миграциях базы данных и хуках запуска строго запрещены. Назначение прав администратора
выполняется исключительно оператором сервера вручную через данный скрипт.
"""

import argparse
import asyncio
import getpass
import sys
from collections.abc import Sequence
from pathlib import Path

# Добавление корневой директории репозитория в sys.path для автономного запуска скрипта
PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from pydantic import ValidationError  # noqa: E402

from app.core.database.database import async_session_maker, engine  # noqa: E402
from app.core.exceptions import DomainError, EmailAlreadyRegisteredError  # noqa: E402
from app.core.security.passwords import shutdown_password_executor  # noqa: E402
from app.schemas.auth import RegisterRequest  # noqa: E402
from app.services.auth_service import (  # noqa: E402
    create_admin_account,
    promote_user_to_admin,
)


def build_parser() -> argparse.ArgumentParser:
    """
    Формирует парсер аргументов командной строки для управления учетными записями
    администраторов.

    Аргументы передачи пароля через командную строку намеренно отсутствуют,
    чтобы исключить компрометацию секрета через историю терминала и список процессов.
    """
    parser = argparse.ArgumentParser(
        prog="create_admin",
        description=(
            "Создание новой учетной записи администратора или повышение "
            "существующего пользователя до роли admin."
        ),
    )
    parser.add_argument(
        "--email",
        required=True,
        type=str,
        help="Адрес электронной почты администратора.",
    )
    parser.add_argument(
        "--display-name",
        default="Администратор",
        type=str,
        help=("Отображаемое имя для создаваемого администратора (по умолчанию «Администратор»)."),
    )
    parser.add_argument(
        "--promote",
        action="store_true",
        help="Повысить существующего пользователя до роли администратора без ввода пароля.",
    )
    return parser


def prompt_password() -> str:
    """
    Запрашивает у оператора интерактивный ввод пароля и его подтверждение
    в терминале без отображения вводимых символов.
    """
    first_password = getpass.getpass("Введите пароль администратора: ")
    second_password = getpass.getpass("Повторите пароль администратора: ")

    if not first_password:
        raise ValueError("Пароль не может быть пустым.")

    if first_password != second_password:
        raise ValueError("Введенные пароли не совпадают.")

    return first_password


async def run_cli(argv: Sequence[str] | None = None) -> int:
    """
    Основная асинхронная функция выполнения консольной утилиты.

    Поддерживает два режима работы:
    1. Повышение существующего пользователя (--promote) по email.
    2. Создание нового администратора с интерактивным запросом пароля,
       валидацией через схему RegisterRequest и хешированием Argon2id.
    """
    args = build_parser().parse_args(argv)

    try:
        # Режим 1: повышение существующей учетной записи до роли admin
        if args.promote:
            async with async_session_maker() as session:
                try:
                    user = await promote_user_to_admin(session, args.email)
                    await session.commit()
                except DomainError as exc:
                    await session.rollback()
                    print(f"Ошибка назначения прав администратора: {exc}", file=sys.stderr)
                    return 1

                print(
                    f"Пользователю успешно назначена роль администратора: "
                    f"id={user.id}, email={user.email}, "
                    f"display_name={user.display_name}, role={user.role}",
                    file=sys.stdout,
                )
                return 0

        # Режим 2: создание новой учетной записи администратора
        try:
            raw_password = prompt_password()
        except ValueError as exc:
            print(f"Ошибка ввода пароля: {exc}", file=sys.stderr)
            return 1
        except EOFError, KeyboardInterrupt:
            print("\nВвод пароля прерван пользователем.", file=sys.stderr)
            return 1

        try:
            payload = RegisterRequest(
                email=args.email,
                password=raw_password,
                display_name=args.display_name,
            )
        except ValidationError as exc:
            for err in exc.errors():
                msg = err.get("msg", "Ошибка валидации")
                print(f"Ошибка валидации входных данных: {msg}", file=sys.stderr)
            return 1

        async with async_session_maker() as session:
            try:
                user = await create_admin_account(session, payload)
                await session.commit()
            except (EmailAlreadyRegisteredError, DomainError) as exc:
                await session.rollback()
                print(f"Ошибка создания администратора: {exc}", file=sys.stderr)
                return 1

            print(
                f"Учетная запись администратора успешно создана: "
                f"id={user.id}, email={user.email}, "
                f"display_name={user.display_name}, role={user.role}",
                file=sys.stdout,
            )
            return 0
    finally:
        # Гарантированное освобождение пула потоков Argon2id и соединений с СУБД
        shutdown_password_executor()
        await engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    """
    Синхронная точка входа для запуска асинхронного сценария утилиты.
    """
    return asyncio.run(run_cli(argv))


# Явное декларирование публичного интерфейса модуля в алфавитном порядке
__all__: list[str] = [
    "build_parser",
    "main",
    "prompt_password",
    "run_cli",
]


if __name__ == "__main__":
    raise SystemExit(main())
