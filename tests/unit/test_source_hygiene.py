"""
Модульный тест проверки чистоты и гигиены исходного кода проекта (Source Code Hygiene).
Сканирует текстовые файлы кодовой базы (Python, JavaScript, CSS, HTML) на предмет
отсутствия паразитных текстовых меток цитирования нейросетевых моделей, проверяет
отсутствие небезопасных DOM API в клиентской подсистеме Markdown и контролирует
запрет хранения токенов в localStorage, sessionStorage и document.cookie в сервисах.
"""

import re
from pathlib import Path

import pytest

# Целевые корневые директории репозитория для рекурсивного сканирования
TARGET_DIRS = ("app", "migrations", "frontend", "tests", "scripts")

# Проверяемые расширения текстовых файлов исходного кода и разметки
TARGET_EXTENSIONS = (".py", ".js", ".css", ".html")

# Служебные каталоги и виртуальные окружения, исключаемые из проверки
EXCLUDED_DIRS = {
    "node_modules",
    ".venv",
    "__pycache__",
    ".git",
    ".pytest_cache",
    ".idea",
}

# Перечень небезопасных DOM API, запрещенных к использованию в подсистеме Markdown
FORBIDDEN_MARKDOWN_DOM_APIS = (
    "innerHTML",
    "outerHTML",
    "insertAdjacentHTML",
)

# Перечень запрещенных браузерных хранилищ и cookie API в клиентских сервисах
FORBIDDEN_BROWSER_STORAGE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("localStorage", re.compile(r"\blocalStorage\b")),
    ("sessionStorage", re.compile(r"\bsessionStorage\b")),
    ("document.cookie", re.compile(r"\bdocument\s*\.\s*cookie\b")),
)


@pytest.mark.unit
def test_no_citation_artifacts_in_source_code():
    """
    Проверка отсутствия паразитных артефактов цитирования во всех исходных файлах проекта.
    Сканирует кодовую базу и завершается сбоем при обнаружении синтаксических меток цитирования.
    """
    # Определение абсолютного пути к корню репозитория относительно tests/unit/
    project_root = Path(__file__).resolve().parents[2]
    current_file = Path(__file__).resolve()

    # Динамическая сборка регулярных выражений для предотвращения ложного срабатывания на себе
    citation_prefix = r"\[" + r"cite:"
    artifact_pattern = re.compile(r"\[" + r"cite:\s*[^\]]+\]")

    violations: list[str] = []

    for dir_name in TARGET_DIRS:
        target_dir = project_root / dir_name
        if not target_dir.exists():
            continue

        for file_path in target_dir.rglob("*"):
            # Пропуск каталогов и ссылок на директории
            if not file_path.is_file():
                continue

            # Фильтрация только целевых типов файлов
            if file_path.suffix not in TARGET_EXTENSIONS:
                continue

            # Пропуск служебных и виртуальных папок
            if any(part in EXCLUDED_DIRS for part in file_path.parts):
                continue

            # Исключение самого исполняемого тестового файла
            if file_path.resolve() == current_file:
                continue

            rel_path = file_path.relative_to(project_root)

            try:
                with open(file_path, encoding="utf-8", errors="ignore") as f:
                    for line_no, line in enumerate(f, start=1):
                        # Проверка на наличие полного шаблона либо открывающего префикса
                        if artifact_pattern.search(line) or citation_prefix in line:
                            violations.append(f"{rel_path}:{line_no}: {line.strip()}")
            except OSError as err:
                violations.append(f"{rel_path}:0: Ошибка доступа к файлу ({err})")

    if violations:
        pytest.fail(
            f"Обнаружены паразитные артефакты цитирования в исходных файлах ({len(violations)}):\n"
            + "\n".join(violations)
        )


@pytest.mark.unit
def test_no_inner_html_in_markdown_subsystem():
    """
    Проверка полного отсутствия небезопасных DOM API (innerHTML, outerHTML, insertAdjacentHTML)
    в модулях клиентской подсистемы Markdown (frontend/js/markdown/).
    Исключает строки комментариев во избежание ложных срабатываний на документацию запрета.
    """
    project_root = Path(__file__).resolve().parents[2]
    markdown_dir = project_root / "frontend" / "js" / "markdown"

    assert markdown_dir.exists(), f"Директория {markdown_dir} не найдена."
    assert markdown_dir.is_dir(), f"Путь {markdown_dir} не является каталогом."

    js_files = sorted(markdown_dir.glob("*.js"))
    assert js_files, f"В каталоге {markdown_dir} не найдено файлов с расширением .js."

    violations: list[str] = []

    for js_file in js_files:
        rel_path = js_file.relative_to(project_root)
        try:
            with open(js_file, encoding="utf-8", errors="ignore") as f:
                for line_no, line in enumerate(f, start=1):
                    stripped = line.strip()

                    # Пропуск строк комментариев (JSDoc, блочные и однострочные)
                    if stripped.startswith(("*", "//", "/*", "*/")):
                        continue

                    # Отсекаем строчные комментарии и инлайн-блоки /* ... */ для проверки тела кода
                    code_part = line.split("//")[0]
                    code_part = re.sub(r"/\*.*?\*/", "", code_part)

                    for forbidden_api in FORBIDDEN_MARKDOWN_DOM_APIS:
                        if forbidden_api in code_part:
                            violations.append(
                                f"{rel_path}:{line_no}: обнаружен запрещенный DOM API '{forbidden_api}': {stripped}"
                            )
        except OSError as err:
            violations.append(f"{rel_path}:0: Ошибка доступа к файлу ({err})")

    if violations:
        pytest.fail(
            f"Обнаружено использование запрещенных DOM API в подсистеме Markdown ({len(violations)}):\n"
            + "\n".join(violations)
        )


def _strip_js_comments_preserve_lines(source_text: str) -> list[str]:
    """
    Удаляет многострочные блочные (/* ... */) и однострочные (// ...) комментарии
    из исходного кода JavaScript с сохранением исходной нумерации строк.
    """
    without_block_comments = re.sub(
        r"/\*[\s\S]*?\*/",
        lambda match: "\n" * match.group(0).count("\n"),
        source_text,
    )
    return [line.split("//", maxsplit=1)[0] for line in without_block_comments.splitlines()]


@pytest.mark.unit
def test_no_browser_storage_or_cookies_in_frontend_services() -> None:
    """
    Проверка полного отсутствия обращений к localStorage, sessionStorage и document.cookie
    в клиентских сервисных модулях (frontend/js/services/*.js).

    Закрепляет архитектурный инвариант безопасности: access-токен хранится исключительно
    в оперативной памяти JavaScript-модуля, а сессионный refresh-токен изолирован
    в защищенной HttpOnly-cookie на стороне сервера.
    """
    project_root = Path(__file__).resolve().parents[2]
    services_dir = project_root / "frontend" / "js" / "services"

    assert services_dir.exists(), f"Директория {services_dir} не найдена."
    assert services_dir.is_dir(), f"Путь {services_dir} не является каталогом."

    js_files = sorted(services_dir.glob("*.js"))
    assert js_files, f"В каталоге {services_dir} не найдено файлов с расширением .js."

    violations: list[str] = []

    for js_file in js_files:
        rel_path = js_file.relative_to(project_root)
        try:
            content = js_file.read_text(encoding="utf-8")
        except OSError as err:
            violations.append(f"{rel_path}:0: Ошибка доступа к файлу ({err})")
            continue

        cleaned_lines = _strip_js_comments_preserve_lines(content)
        for line_no, code_line in enumerate(cleaned_lines, start=1):
            for api_name, pattern in FORBIDDEN_BROWSER_STORAGE_PATTERNS:
                if pattern.search(code_line):
                    violations.append(
                        f"{rel_path}:{line_no}: обнаружен запрещенный API "
                        f"'{api_name}': {code_line.strip()}"
                    )

    if violations:
        pytest.fail(
            "Обнаружено использование запрещенных браузерных хранилищ или cookie "
            f"в клиентских сервисах ({len(violations)}). Токены аутентификации должны "
            "храниться исключительно в оперативной памяти:\n" + "\n".join(violations)
        )
