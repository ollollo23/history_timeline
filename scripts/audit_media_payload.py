"""
Скрипт автономного аудита JSONB-колонки media_payload таблицы events.
Выполняет выгрузку записей в режиме только для чтения, валидирует каждый элемент
через строгую Pydantic-схему MediaItem, сохраняет отчет в project_info/media_payload_audit.txt
и завершает процесс с кодом 0 (нарушений нет) или 1 (обнаружены дефекты).
"""

import asyncio
import sys
from dataclasses import dataclass
from pathlib import Path

# Добавление корневой директории репозитория в sys.path для запуска скрипта из любого каталога
BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from pydantic import ValidationError  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.core.database.database import engine  # noqa: E402
from app.schemas.media import MediaItem  # noqa: E402


@dataclass(frozen=True, slots=True)
class MediaViolation:
    """Описание зафиксированного несоответствия элемента media_payload строгой схеме."""

    event_id: int
    item_index: int | str
    error_message: str


@dataclass(frozen=True, slots=True)
class AuditSummary:
    """Сводные результаты проверки массива media_payload в базе данных."""

    events_checked: int
    items_checked: int
    items_with_violations: int
    violations: list[MediaViolation]


async def run_media_payload_audit() -> AuditSummary:
    """
    Асинхронное чтение записей таблицы events и построчная валидация медиа-вложений.
    Использует режим только для чтения и освобождает пул соединений в блоке finally.
    """
    events_checked = 0
    items_checked = 0
    items_with_violations = 0
    violations: list[MediaViolation] = []

    try:
        # Открытие сессии чтения без фиксации транзакции
        async with engine.connect() as connection:
            statement = text(
                "SELECT id, media_payload FROM events "
                "WHERE media_payload IS NOT NULL "
                "ORDER BY id ASC"
            )
            result = await connection.execute(statement)
            rows = result.fetchall()

            for row in rows:
                event_id: int = row[0]
                payload = row[1]
                events_checked += 1

                # Проверка базового типа данных колонки (ожидается JSON-массив)
                if not isinstance(payload, list):
                    items_checked += 1
                    items_with_violations += 1
                    violations.append(
                        MediaViolation(
                            event_id=event_id,
                            item_index="root",
                            error_message="Ожидался JSON-массив, получен иной тип данных",
                        )
                    )
                    continue

                # Поэлементная проверка через строгую валидационную схему MediaItem
                for index, raw_item in enumerate(payload):
                    items_checked += 1
                    try:
                        MediaItem.model_validate(raw_item)
                    except ValidationError as exc:
                        formatted_err = "; ".join(
                            f"{'.'.join(str(loc) for loc in err['loc'])}: {err['msg']}"
                            for err in exc.errors()
                        )
                        items_with_violations += 1
                        violations.append(
                            MediaViolation(
                                event_id=event_id,
                                item_index=index,
                                error_message=formatted_err,
                            )
                        )
    finally:
        # Гарантированное закрытие пула соединений asyncpg
        await engine.dispose()

    return AuditSummary(
        events_checked=events_checked,
        items_checked=items_checked,
        items_with_violations=items_with_violations,
        violations=violations,
    )


def format_audit_report(summary: AuditSummary) -> str:
    """
    Формирование текстового отчета аудита для вывода в консоль и записи в файл.
    """
    lines: list[str] = [
        "=" * 72,
        "ОТЧЕТ АУДИТА МЕДИА-ВЛОЖЕНИЙ (media_payload)",
        "=" * 72,
        "",
    ]

    if summary.violations:
        lines.append("Список зафиксированных нарушений:")
        for v in summary.violations:
            lines.append(
                f"Событие ID={v.event_id} | Индекс элемента={v.item_index} | Ошибка: {v.error_message}"
            )
        lines.append("")
    else:
        lines.append("Все проверенные элементы полностью соответствуют строгой схеме MediaItem.")
        lines.append("")

    status_str = (
        "FAILED (обнаружены несовместимые данные)"
        if summary.items_with_violations > 0
        else "PASSED (нарушений не обнаружено)"
    )

    lines.extend(
        [
            "-" * 72,
            f"Событий проверено: {summary.events_checked}",
            f"Элементов проверено: {summary.items_checked}",
            f"Элементов с нарушениями: {summary.items_with_violations}",
            f"Статус аудита: {status_str}",
            "-" * 72,
        ]
    )

    return "\n".join(lines)


def main() -> int:
    """
    Главная функция запуска консольного аудита.
    """
    # Безопасная настройка кодировки вывода для терминала Windows 11
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    summary = asyncio.run(run_media_payload_audit())
    report_text = format_audit_report(summary)

    # Вывод отчета в стандартный поток
    print(report_text)

    # Запись отчета в директорию project_info
    report_dir = BASE_DIR / "project_info"
    report_dir.mkdir(parents=True, exist_ok=True)
    report_file = report_dir / "media_payload_audit.txt"
    report_file.write_text(report_text, encoding="utf-8")

    return 1 if summary.items_with_violations > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
