"""
Служебный скрипт детерминированной генерации блоклиста скомпрометированных паролей
из исходного словаря SecLists с учетом политики паролей NIST SP 800-63B-4.

Пример запуска из корневой директории проекта:
    python scripts/build_password_blocklist.py --source C:/temp/xato-net-10-million-passwords-1000000.txt
"""

import argparse
import sys
import unicodedata
from datetime import UTC, datetime
from pathlib import Path

# Определение корня репозитория и настройка sys.path для прямого запуска скрипта
ROOT_DIR: Path = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.core.constants import PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH  # noqa: E402

# Путь сохранения итогового словаря блоклиста по умолчанию
DEFAULT_OUTPUT_PATH: Path = (
    ROOT_DIR / "app" / "core" / "security" / "data" / "password_blocklist.txt"
)

# Юникодные разделители строк, способные разорвать запись при чтении через splitlines()
UNICODE_LINE_BREAKS: frozenset[str] = frozenset({"\x85", "\u2028", "\u2029"})


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """
    Разбор аргументов командной строки для генератора блоклиста паролей.
    """
    parser = argparse.ArgumentParser(
        description=(
            "Генерация нормализованного словаря скомпрометированных паролей "
            "из исходного корпуса SecLists."
        )
    )
    parser.add_argument(
        "--source",
        required=True,
        type=Path,
        help="Путь к скачанному исходному файлу словаря SecLists.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help=(
            f"Путь для сохранения итогового файла блоклиста (по умолчанию: {DEFAULT_OUTPUT_PATH})."
        ),
    )
    return parser.parse_args(argv)


def normalize_candidate(raw_line: str) -> str | None:
    """
    Нормализует и фильтрует отдельную строку-кандидат из исходного словаря.

    Удаляет только хвостовые переводы строк без усечения значимых пробелов,
    применяет нормализацию NFKC и регистронезависимое приведение casefold,
    отбрасывает пустые строки, префикс комментария '#', управляющие символы,
    юникодные разделители строк и записи вне диапазона допустимой длины пароля.
    """
    # Удаление только хвостовых символов перевода строки с сохранением значимых пробелов
    line = raw_line.rstrip("\r\n")

    # Каноническая нормализация NFKC и приведение к регистронезависимому виду
    normalized = unicodedata.normalize("NFKC", line).casefold()

    # Отклонение пустых строк и строк с префиксом комментария загрузчика блоклиста
    if not normalized or normalized.startswith("#"):
        return None

    # Отклонение управляющих ASCII-символов и юникодных разделителей строк
    if any(ord(ch) < 32 or ord(ch) == 127 or ch in UNICODE_LINE_BREAKS for ch in normalized):
        return None

    # Фильтрация по допустимой длине пароля в символах после нормализации
    if PASSWORD_MIN_LENGTH <= len(normalized) <= PASSWORD_MAX_LENGTH:
        return normalized

    return None


def build_blocklist(source_path: Path, output_path: Path) -> tuple[int, int, int]:
    """
    Читает исходный файл словаря в бинарном режиме, фильтрует и дедуплицирует записи,
    затем сохраняет отсортированный блоклист в UTF-8 с окончаниями строк LF.

    Возвращает кортеж (total_lines, decoded_errors, written_entries).
    """
    # Проверка существования исходного файла и защита от передачи директории
    if not source_path.is_file():
        raise FileNotFoundError(
            f"Исходный файл словаря не найден или является директорией: {source_path}"
        )

    total_lines = 0
    decoded_errors = 0
    unique_entries: set[str] = set()

    # Построчное чтение в бинарном режиме для безопасного пропуска поврежденной кодировки
    with source_path.open("rb") as source_file:
        for raw_bytes in source_file:
            total_lines += 1
            try:
                decoded_line = raw_bytes.decode("utf-8")
            except UnicodeDecodeError:
                decoded_errors += 1
                continue

            candidate = normalize_candidate(decoded_line)
            if candidate is not None:
                unique_entries.add(candidate)

    # Лексикографическая сортировка для детерминированного вывода и чистого diff в Git
    sorted_entries = sorted(unique_entries)

    # Гарантированное создание цепочки целевых каталогов перед записью
    output_path.parent.mkdir(parents=True, exist_ok=True)

    # Формирование заголовка-комментария с метаданными источника, датой UTC и лицензией
    generated_date = datetime.now(UTC).date().isoformat()
    header_line = (
        f"# Source: SecLists ({source_path.name}) | Generated: {generated_date} | License: MIT"
    )

    # Запись файла строго в UTF-8 с Unix-переносами строк LF
    with output_path.open("w", encoding="utf-8", newline="\n") as output_file:
        output_file.write(f"{header_line}\n")
        for entry in sorted_entries:
            output_file.write(f"{entry}\n")

    return total_lines, decoded_errors, len(sorted_entries)


def main(argv: list[str] | None = None) -> int:
    """
    Точка входа консольного скрипта сборки блоклиста паролей.
    """
    args = parse_args(argv)

    try:
        total_lines, decoded_errors, written_entries = build_blocklist(
            source_path=args.source,
            output_path=args.output,
        )
    except FileNotFoundError as error:
        print(f"Ошибка: {error}", file=sys.stderr)
        return 1
    except OSError as error:
        print(
            f"Ошибка ввода-вывода при формировании блоклиста: {error}",
            file=sys.stderr,
        )
        return 1

    # Вывод краткой сводной статистики без раскрытия содержимого паролей
    print("Генерация блоклиста паролей успешно завершена.")
    print(f"Источник                   : {args.source}")
    print(f"Выходной файл              : {args.output}")
    print(f"Прочитано строк            : {total_lines}")
    print(f"Пропущено (ошибка UTF-8)   : {decoded_errors}")
    print(f"Сохранено уникальных строк : {written_entries}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
