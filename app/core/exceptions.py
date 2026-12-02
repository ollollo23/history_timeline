"""
Иерархия доменных исключений платформы History Timeline.
Изолирована от фреймворка FastAPI, Pydantic и внешних библиотек.
"""

from typing import Literal


class DomainError(Exception):
    """
    Корневой базовый класс для всех исключений бизнес-логики и предметной области сервиса.
    Содержит человекочитаемое описание причины сбоя в атрибуте message.
    """

    def __init__(self, message: str = "Произошла ошибка доменной логики") -> None:
        # Сохранение текста сообщения в открытый атрибут для дальнейшей сериализации
        self.message: str = message
        # Инициализация стандартного базового класса Exception
        super().__init__(self.message)


class EventNotFoundError(DomainError):
    """
    Исключение, возникающее при попытке чтения, обновления или удаления
    исторического события по несуществующему первичному ключу.
    """

    def __init__(self, event_id: int) -> None:
        # Сохранение ID ненайденной сущности для контекста логирования
        self.event_id: int = event_id
        # Формирование информативного стандартизированного сообщения
        super().__init__(f"Историческое событие с ID {event_id} не найдено")


class InvalidDateRangeError(DomainError):
    """
    Исключение, возникающее при нарушении хронологических границ:
    дата окончания предшествует дате начала или переданные метки выходят
    за границы допустимой временной шкалы платформы.
    """

    def __init__(
        self,
        message: str = "Некорректный временной диапазон: дата окончания меньше даты начала или нарушены системные границы",
    ) -> None:
        super().__init__(message)


class InvalidParentRankError(DomainError):
    """
    Исключение, возникающее при нарушении иерархии рангов масштабирования событий:
    ранг родительского события должен быть строго более крупным по глубине детализации,
    чем ранг привязываемого дочернего события.
    """

    def __init__(
        self,
        message: str = "Нарушение иерархии рангов: родительское событие должно иметь строго более крупный масштаб детализации",
    ) -> None:
        super().__init__(message)


class AuthenticationError(DomainError):
    """
    Исключение, возникающее при отсутствии или недействительности учетных данных
    и токенов доступа (код ответа 401 Unauthorized).
    """

    def __init__(
        self,
        message: str = "Требуется аутентификация.",
        www_authenticate_error: Literal["invalid_token"] | None = None,
    ) -> None:
        # Сохранение дополнительного маркера ошибки для заголовка WWW-Authenticate
        self.www_authenticate_error: Literal["invalid_token"] | None = www_authenticate_error
        super().__init__(message)


class PermissionDeniedError(DomainError):
    """
    Исключение, возникающее при попытке выполнения операции без необходимых
    ролевых полномочий (код ответа 403 Forbidden).
    """

    def __init__(
        self,
        message: str = "Недостаточно прав для выполнения операции.",
    ) -> None:
        super().__init__(message)


class UntrustedOriginError(DomainError):
    """
    Исключение, возникающее при отклонении запроса с недоверенного или
    неподтвержденного источника происхождения (код ответа 403 Forbidden).
    """

    def __init__(
        self,
        message: str = "Запрос отклонен: недоверенный источник происхождения.",
    ) -> None:
        super().__init__(message)


class EmailAlreadyRegisteredError(DomainError):
    """
    Исключение, возникающее при попытке регистрации учетной записи с уже занятым
    адресом электронной почты (код ответа 409 Conflict).
    Не сохраняет и не раскрывает адрес email во избежание утечки персональных данных.
    """

    def __init__(
        self,
        message: str = "Указанный адрес электронной почты уже зарегистрирован.",
    ) -> None:
        super().__init__(message)


class SubmissionNotFoundError(DomainError):
    """
    Исключение, возникающее при обращении к несуществующей или недоступной для
    текущего пользователя заявке на публикацию или правку события (код ответа 404 Not Found).
    """

    def __init__(self, submission_id: int) -> None:
        # Сохранение идентификатора заявки для контекста обработки
        self.submission_id: int = submission_id
        super().__init__(f"Заявка с ID {submission_id} не найдена.")


class SubmissionStateError(DomainError):
    """
    Исключение, возникающее при попытке перевести заявку из недопустимого статуса
    или выполнить действие над уже обработанной или отозванной заявкой (код ответа 409 Conflict).
    """

    def __init__(
        self,
        message: str = "Недопустимый статус заявки для выполнения операции.",
    ) -> None:
        super().__init__(message)


class DuplicatePendingSubmissionError(DomainError):
    """
    Исключение, возникающее при попытке автора создать повторную ожидающую проверки
    заявку на редактирование того же исторического события (код ответа 409 Conflict).
    """

    def __init__(self, event_id: int) -> None:
        # Сохранение идентификатора события, для которого уже существует ожидающая правка
        self.event_id: int = event_id
        super().__init__(
            f"Ожидающая проверки заявка на изменение события с ID {event_id} уже существует."
        )


class SubmissionLimitExceededError(DomainError):
    """
    Исключение, возникающее при превышении максимально допустимого количества
    одновременно ожидающих проверки заявок одного пользователя (код ответа 409 Conflict).
    """

    def __init__(self, limit: int) -> None:
        # Сохранение установленного порога ожидающих заявок
        self.limit: int = limit
        super().__init__(f"Превышен лимит ожидающих модерации заявок ({limit}).")


class StaleEventVersionError(DomainError):
    """
    Исключение оптимистической блокировки, возникающее при несовпадении версии
    события с актуальным состоянием в базе данных (код ответа 409 Conflict).
    """

    def __init__(self, event_id: int) -> None:
        # Сохранение идентификатора устаревшего события
        self.event_id: int = event_id
        super().__init__(
            f"Событие с ID {event_id} было изменено. Обновите данные перед повторной отправкой."
        )


class NoChangesProposedError(DomainError):
    """
    Исключение, возникающее при подаче заявки на редактирование события без фактического
    изменения ни одного из его полей (код ответа 400 Bad Request через обработчик DomainError).
    """

    def __init__(
        self,
        message: str = "Не предложено ни одного изменения события.",
    ) -> None:
        super().__init__(message)


# Явное декларирование экспортируемых классов предметной области в алфавитном порядке
__all__: list[str] = [
    "AuthenticationError",
    "DomainError",
    "DuplicatePendingSubmissionError",
    "EmailAlreadyRegisteredError",
    "EventNotFoundError",
    "InvalidDateRangeError",
    "InvalidParentRankError",
    "NoChangesProposedError",
    "PermissionDeniedError",
    "StaleEventVersionError",
    "SubmissionLimitExceededError",
    "SubmissionNotFoundError",
    "SubmissionStateError",
    "UntrustedOriginError",
]
