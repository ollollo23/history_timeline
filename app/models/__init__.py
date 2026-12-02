"""
Пакет декларативных ORM-моделей базы данных платформы History Timeline.
Агрегирует все модели сущностей проекта и обеспечивает их автоматическую
регистрацию в реестре метаданных Base.metadata при импорте пакета для Alembic.
"""

from app.models.base import Base
from app.models.event import Event
from app.models.event_submission import EventSubmission
from app.models.refresh_token import RefreshToken
from app.models.user import User

# Явное декларирование публичного интерфейса пакета моделей в алфавитном порядке
__all__: list[str] = [
    "Base",
    "Event",
    "EventSubmission",
    "RefreshToken",
    "User",
]
