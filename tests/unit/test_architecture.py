"""
Архитектурные тесты статического анализа кодовой базы History Timeline.
Использует модуль ast для контроля соблюдения принципов Clean Architecture,
строгой изоляции слоев и соблюдения паттерна Unit of Work.
"""

import ast
from pathlib import Path

import pytest

# Определение корневой директории приложения относительно текущего файла тестов
BASE_DIR = Path(__file__).resolve().parent.parent.parent
APP_DIR = BASE_DIR / "app"


def get_imported_modules(file_path: Path) -> set[str]:
    """
    Извлекает множество всех импортируемых модулей и полных путей импорта
    из переданного файла Python с использованием синтаксического анализатора AST.

    :param file_path: Путь к анализируемому файлу исходного кода .py.
    :return: Множество строковых идентификаторов модулей и импортируемых путей.
    """
    # Чтение исходного кода файла в кодировке UTF-8
    content = file_path.read_text(encoding="utf-8")

    # Построение абстрактного синтаксического дерева
    tree = ast.parse(content, filename=str(file_path))

    imported_modules: set[str] = set()

    # Рекурсивный обход всех узлов синтаксического дерева
    for node in ast.walk(tree):
        # Обработка инструкций вида: import foo, import foo.bar as baz
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported_modules.add(alias.name)

        # Обработка инструкций вида: from foo.bar import baz
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                # Добавление базового пути импортируемого модуля
                imported_modules.add(node.module)
                # Добавление полного квалифицированного пути импортируемого объекта
                for alias in node.names:
                    imported_modules.add(f"{node.module}.{alias.name}")

    return imported_modules


@pytest.mark.unit
def test_service_layer_has_no_web_framework_dependencies() -> None:
    """
    Проверка отсутствия зависимостей сервисного слоя от веб-фреймворка и контроллеров.
    Сервисный слой не должен зависеть от fastapi, starlette или модулей app.api.
    """
    services_dir = APP_DIR / "services"
    if not services_dir.exists():
        pytest.skip("Каталог app/services еще не создан.")

    # Сбор всех файлов сервисного слоя исключая служебные директории кэша
    service_files = [
        file
        for file in services_dir.rglob("*.py")
        if "__pycache__" not in file.parts and file.name != "__init__.py"
    ]

    forbidden_frameworks = ("fastapi", "starlette", "app.api")

    for file_path in service_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            for forbidden in forbidden_frameworks:
                if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                    pytest.fail(
                        f"Нарушение Clean Architecture в файле {file_path.name}: "
                        f"сервисный слой не должен зависеть от веб-фреймворка или транспортного слоя. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_service_layer_dependencies_contract() -> None:
    """
    Проверка контракта внутренних зависимостей сервисного слоя.
    Сервисный слой имеет право импортировать только подпакеты app.core,
    app.crud, app.schemas, app.models и смежные сервисы app.services.
    """
    services_dir = APP_DIR / "services"
    if not services_dir.exists():
        pytest.skip("Каталог app/services еще не создан.")

    service_files = [
        file
        for file in services_dir.rglob("*.py")
        if "__pycache__" not in file.parts and file.name != "__init__.py"
    ]

    allowed_internal_prefixes = (
        "app.core",
        "app.crud",
        "app.schemas",
        "app.models",
        "app.services",
    )

    for file_path in service_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            # Проверка только внутренних проектных импортов пакета app
            if imported_module.startswith("app."):
                is_allowed = any(
                    imported_module == prefix or imported_module.startswith(f"{prefix}.")
                    for prefix in allowed_internal_prefixes
                )
                if not is_allowed:
                    pytest.fail(
                        f"Нарушение контракта зависимостей в файле {file_path.name}: "
                        f"сервисный слой может импортировать только модули из "
                        f"app.core, app.crud, app.schemas, app.models. "
                        f"Обнаружен недопустимый внутренний импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_crud_layer_dependencies_contract() -> None:
    """
    Проверка контракта зависимостей слоя прямого доступа к данным (CRUD).
    CRUD-слой не должен импортировать app.services, app.api, fastapi, starlette.
    Разрешены зависимости от app.models, app.core, app.schemas и библиотек СУБД.
    """
    crud_dir = APP_DIR / "crud"
    if not crud_dir.exists():
        pytest.skip("Каталог app/crud еще не создан.")

    crud_files = [
        file
        for file in crud_dir.rglob("*.py")
        if "__pycache__" not in file.parts and file.name != "__init__.py"
    ]

    forbidden_prefixes = ("app.services", "app.api", "fastapi", "starlette")
    allowed_internal_prefixes = ("app.models", "app.core", "app.schemas", "app.crud")

    for file_path in crud_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            # Проверка запрещенных модулей веб-транспорта и верхних слоев
            for forbidden in forbidden_prefixes:
                if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                    pytest.fail(
                        f"Нарушение Clean Architecture в слое CRUD ({file_path.name}): "
                        f"CRUD-слой не должен зависеть от сервисов или веб-транспорта. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )

            # Проверка допустимости внутренних зависимостей приложения
            if imported_module.startswith("app."):
                is_allowed = any(
                    imported_module == prefix or imported_module.startswith(f"{prefix}.")
                    for prefix in allowed_internal_prefixes
                )
                if not is_allowed:
                    pytest.fail(
                        f"Нарушение контракта зависимостей в слое CRUD ({file_path.name}): "
                        f"обнаружен недопустимый внутренний импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_core_layer_isolation() -> None:
    """
    Проверка абсолютной изоляции доменного ядра приложения (app/core).
    Модули ядра, включая файлы __init__.py и вложенный пакет media, не должны
    иметь зависимостей от app.models, app.schemas, app.crud, app.services, app.api.
    """
    core_dir = APP_DIR / "core"
    if not core_dir.exists():
        pytest.fail("Каталог app/core не обнаружен в проекте.")

    # Сбор всех файлов ядра с включением пакетов __init__.py для полной проверки
    core_files = [file for file in core_dir.rglob("*.py") if "__pycache__" not in file.parts]

    forbidden_core_dependencies = (
        "app.models",
        "app.schemas",
        "app.crud",
        "app.services",
        "app.api",
    )

    for file_path in core_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            for forbidden in forbidden_core_dependencies:
                if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                    pytest.fail(
                        f"Нарушение изоляции ядра в файле {file_path.name}: "
                        f"модуль ядра app.core не должен импортировать внешние бизнес-слои. "
                        f"Обнаружен недопустимый восходящий импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_crud_layer_does_not_manage_transactions() -> None:
    """
    Архитектурный тест синтаксического анализа AST для паттерна Unit of Work.
    Проверяет, что слой app/crud/ не вызывает commit, rollback или refresh,
    делегируя управление транзакционными границами генератору get_db.
    """
    # Определение пути к каталогу слоя CRUD относительно корня проекта
    crud_dir = APP_DIR / "crud"
    if not crud_dir.exists():
        pytest.skip("Каталог app/crud не обнаружен в проекте.")

    # Поиск всех файлов .py в каталоге app/crud исключая __init__.py и каталоги кэша
    crud_files = [
        file
        for file in crud_dir.rglob("*.py")
        if "__pycache__" not in file.parts and file.name != "__init__.py"
    ]

    # Набор запрещенных методов управления транзакциями для слоя CRUD
    forbidden_methods = {"commit", "rollback", "refresh"}

    for file_path in crud_files:
        # Чтение содержимого файла и построение абстрактного синтаксического дерева
        content = file_path.read_text(encoding="utf-8")
        tree = ast.parse(content, filename=str(file_path))

        # Обход всех синтаксических узлов в поисках вызовов запрещенных методов
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in forbidden_methods
            ):
                pytest.fail(
                    f"Нарушение паттерна Unit of Work в файле {file_path.name}: "
                    f"слой CRUD не должен управлять транзакциями (обнаружен вызов '{node.func.attr}'). "
                    f"Разрешено использовать только 'session.flush()'."
                )


@pytest.mark.unit
def test_media_parser_service_strict_isolation() -> None:
    """
    Проверка абсолютной архитектурной изоляции модуля app/core/media/parser.py.
    Модуль парсинга медиа-ресурсов является чистым компонентом ядра без состояния
    и не должен зависеть от веб-фреймворков (fastapi, starlette), ORM SQLAlchemy,
    библиотеки Pydantic, а также слоев app.crud, app.models, app.schemas, app.services и app.api.
    Единственным разрешенным внутренним импортом является пространство имен app.core.
    """
    media_parser_file = APP_DIR / "core" / "media" / "parser.py"
    if not media_parser_file.exists():
        pytest.fail("Файл app/core/media/parser.py не обнаружен в структуре ядра.")

    imports = get_imported_modules(media_parser_file)

    forbidden_dependencies = (
        "fastapi",
        "starlette",
        "sqlalchemy",
        "pydantic",
        "app.crud",
        "crud",
        "app.models",
        "app.schemas",
        "app.services",
        "app.api",
    )

    for imported_module in imports:
        # Проверка блокировки внешних фреймворков и недопустимых слоев
        for forbidden in forbidden_dependencies:
            if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                pytest.fail(
                    f"Нарушение строгой изоляции в модуле ядра parser.py: "
                    f"модуль не должен зависеть от веб-фреймворков, ORM, Pydantic или внешних слоев. "
                    f"Обнаружен запрещенный импорт '{imported_module}'."
                )

        # Контроль внутренних проектных зависимостей: разрешен строго подпакет app.core
        if imported_module.startswith("app."):
            if not (imported_module == "app.core" or imported_module.startswith("app.core.")):
                pytest.fail(
                    f"Нарушение контракта внутренних зависимостей в parser.py: "
                    f"модуль ядра может импортировать только компоненты из 'app.core'. "
                    f"Обнаружен недопустимый внутренний импорт '{imported_module}'."
                )


@pytest.mark.unit
def test_schemas_layer_dependencies_contract() -> None:
    """
    Проверка контракта зависимостей слоя схем валидации (app/schemas).
    Слой схем валидации не имеет права импортировать модули из сервисного слоя app.services,
    транспортного слоя app.api, слоя прямого доступа к данным app.crud,
    ORM-моделей app.models, а также веб-фреймворков fastapi и starlette.
    """
    schemas_dir = APP_DIR / "schemas"
    if not schemas_dir.exists():
        pytest.fail("Каталог app/schemas не обнаружен в проекте.")

    # Сбор всех файлов схем валидации включая вложенные модули и исключая кэш
    schema_files = [file for file in schemas_dir.rglob("*.py") if "__pycache__" not in file.parts]

    forbidden_schema_dependencies = (
        "app.services",
        "app.api",
        "app.crud",
        "app.models",
        "fastapi",
        "starlette",
    )

    for file_path in schema_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            for forbidden in forbidden_schema_dependencies:
                if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                    pytest.fail(
                        f"Нарушение Clean Architecture в слое схем ({file_path.name}): "
                        f"слой app/schemas не должен зависеть от сервисов, ORM или веб-транспорта. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_app_directory_has_no_unittest_or_mock_dependencies() -> None:
    """
    Архитектурный тест AST, подтверждающий полное отсутствие импортов
    unittest, unittest.mock и mock в продакшен-коде пакета app
    для защиты принципа разделения ответственности Clean Architecture.
    """
    if not APP_DIR.exists():
        pytest.fail("Каталог app не обнаружен в проекте.")

    # Рекурсивный сбор всех файлов исходного кода приложения без каталогов кэша
    app_files = [file for file in APP_DIR.rglob("*.py") if "__pycache__" not in file.parts]

    forbidden_test_modules = ("unittest", "mock")

    for file_path in app_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            for forbidden in forbidden_test_modules:
                if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                    pytest.fail(
                        f"Нарушение чистоты промышленного кода в файле {file_path.name}: "
                        f"в каталоге app запрещено использовать тестовые фреймворки и моки. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_jwt_and_argon2_imported_only_in_security_modules() -> None:
    """
    Проверка строгой локализации криптографических библиотек jwt и argon2.
    Пакет jwt разрешается импортировать исключительно в app/core/security/tokens.py,
    а пакет argon2 — исключительно в app/core/security/passwords.py.
    """
    allowed_tokens_file = (APP_DIR / "core" / "security" / "tokens.py").resolve()
    allowed_passwords_file = (APP_DIR / "core" / "security" / "passwords.py").resolve()

    if not allowed_tokens_file.exists():
        pytest.fail("Эталонный модуль app/core/security/tokens.py не обнаружен в проекте.")

    if not allowed_passwords_file.exists():
        pytest.fail("Эталонный модуль app/core/security/passwords.py не обнаружен в проекте.")

    app_files = [file for file in APP_DIR.rglob("*.py") if "__pycache__" not in file.parts]

    for file_path in app_files:
        imports = get_imported_modules(file_path)
        resolved_file = file_path.resolve()
        relative_path = file_path.relative_to(BASE_DIR)

        for imported_module in imports:
            if imported_module == "jwt" or imported_module.startswith("jwt."):
                if resolved_file != allowed_tokens_file:
                    pytest.fail(
                        f"Нарушение инкапсуляции криптографии в файле {relative_path}: "
                        f"библиотека jwt разрешена только в app/core/security/tokens.py. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )

            if imported_module == "argon2" or imported_module.startswith("argon2."):
                if resolved_file != allowed_passwords_file:
                    pytest.fail(
                        f"Нарушение инкапсуляции криптографии в файле {relative_path}: "
                        f"библиотека argon2 разрешена только в app/core/security/passwords.py. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )


@pytest.mark.unit
def test_core_security_has_no_web_framework_dependencies() -> None:
    """
    Проверка отсутствия зависимостей пакета безопасности app/core/security
    от веб-фреймворков fastapi и starlette (включая __init__.py и все подмодули).
    """
    security_dir = APP_DIR / "core" / "security"
    if not security_dir.exists():
        pytest.fail("Каталог app/core/security не обнаружен в проекте.")

    security_files = [
        file for file in security_dir.rglob("*.py") if "__pycache__" not in file.parts
    ]
    forbidden_frameworks = ("fastapi", "starlette")

    for file_path in security_files:
        imports = get_imported_modules(file_path)
        for imported_module in imports:
            for forbidden in forbidden_frameworks:
                if imported_module == forbidden or imported_module.startswith(f"{forbidden}."):
                    pytest.fail(
                        f"Нарушение изоляции пакета безопасности в файле {file_path.name}: "
                        f"модули app/core/security не должны зависеть от веб-фреймворков. "
                        f"Обнаружен запрещенный импорт '{imported_module}'."
                    )
