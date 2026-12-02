"""
Доменные перечисления (Enums) сущностей, статусов модерации,
категорий, календарных систем, ролей доступа, заявок и стран проекта History Timeline.
"""

from enum import StrEnum


class EventRank(StrEnum):
    """
    Ранг (уровень детализации) исторического события на оси времени.
    Определяет минимальный масштаб отображения маркера события на таймлайне.
    """

    CENTURY = "century"
    DECADE = "decade"
    YEAR = "year"
    MONTH = "month"
    DAY = "day"
    HOUR = "hour"
    MINUTE = "minute"
    SECOND = "second"

    def depth_level(self) -> int:
        """
        Возвращает порядковый номер глубины детализации от крупного к мелкому.
        Используется для проверки корректности иерархических связей родитель-потомок:
        century=0, decade=1, year=2, month=3, day=4, hour=5, minute=6, second=7.
        """
        # Фиксация строгой числовой иерархии для математического сравнения масштабов
        depth_mapping: dict[EventRank, int] = {
            EventRank.CENTURY: 0,
            EventRank.DECADE: 1,
            EventRank.YEAR: 2,
            EventRank.MONTH: 3,
            EventRank.DAY: 4,
            EventRank.HOUR: 5,
            EventRank.MINUTE: 6,
            EventRank.SECOND: 7,
        }
        return depth_mapping[self]


class EventStatus(StrEnum):
    """
    Жизненный цикл и статус модерации исторического события в системе.
    """

    # Событие создано пользователем и ожидает проверки модератором
    PENDING = "pending"

    # Событие одобрено модератором и доступно в публичном таймлайне
    APPROVED = "approved"

    # Заявка на добавление или изменение события отклонена
    REJECTED = "rejected"


class EventCategory(StrEnum):
    """
    Тематическая категория исторического события для визуальной фильтрации
    и цветового кодирования слоев таймлайна.
    """

    # Культура, искусство, религия, архитектура
    CULTURE = "culture"

    # Политика, войны, революции, государственные институты
    POLITICS = "politics"

    # Экономика, торговля, промышленность, финансы
    ECONOMY = "economy"

    # Наука, образование, технологии, географические открытия
    SCIENCE = "science"


class EventCountry(StrEnum):
    """
    Справочник допустимых кодов стран и исторических регионов для привязки событий.

    Включает все 195 суверенных государств мира по стандарту ООН (193 государства-члена ООН,
    Ватикан VA и Палестина PS) в двухбуквенных кодах ISO 3166-1 alpha-2 верхнего регистра,
    а также пользовательский код XA (из официально зарезервированного стандартом ISO 3166-1
    диапазона XA–XZ) для обозначения древних и глобальных событий вне современных границ.

    Канонический порядок объявления: сначала приоритетные коды RU и XA, далее остальные
    194 кода в строгом алфавитном порядке ISO.
    """

    # Приоритетные коды: Россия и древний мир / вне современных границ
    RU = "RU"
    XA = "XA"

    # Государства мира по стандарту ООН в алфавитном порядке кодов ISO 3166-1 alpha-2
    AD = "AD"
    AE = "AE"
    AF = "AF"
    AG = "AG"
    AL = "AL"
    AM = "AM"
    AO = "AO"
    AR = "AR"
    AT = "AT"
    AU = "AU"
    AZ = "AZ"

    BA = "BA"
    BB = "BB"
    BD = "BD"
    BE = "BE"
    BF = "BF"
    BG = "BG"
    BH = "BH"
    BI = "BI"
    BJ = "BJ"
    BN = "BN"
    BO = "BO"
    BR = "BR"
    BS = "BS"
    BT = "BT"
    BW = "BW"
    BY = "BY"
    BZ = "BZ"

    CA = "CA"
    CD = "CD"
    CF = "CF"
    CG = "CG"
    CH = "CH"
    CI = "CI"
    CL = "CL"
    CM = "CM"
    CN = "CN"
    CO = "CO"
    CR = "CR"
    CU = "CU"
    CV = "CV"
    CY = "CY"
    CZ = "CZ"

    DE = "DE"
    DJ = "DJ"
    DK = "DK"
    DM = "DM"
    DO = "DO"
    DZ = "DZ"

    EC = "EC"
    EE = "EE"
    EG = "EG"
    ER = "ER"
    ES = "ES"
    ET = "ET"

    FI = "FI"
    FJ = "FJ"
    FM = "FM"
    FR = "FR"

    GA = "GA"
    GB = "GB"
    GD = "GD"
    GE = "GE"
    GH = "GH"
    GM = "GM"
    GN = "GN"
    GQ = "GQ"
    GR = "GR"
    GT = "GT"
    GW = "GW"
    GY = "GY"

    HN = "HN"
    HR = "HR"
    HT = "HT"
    HU = "HU"

    ID = "ID"
    IE = "IE"
    IL = "IL"
    IN = "IN"
    IQ = "IQ"
    IR = "IR"
    IS = "IS"
    IT = "IT"

    JM = "JM"
    JO = "JO"
    JP = "JP"

    KE = "KE"
    KG = "KG"
    KH = "KH"
    KI = "KI"
    KM = "KM"
    KN = "KN"
    KP = "KP"
    KR = "KR"
    KW = "KW"
    KZ = "KZ"

    LA = "LA"
    LB = "LB"
    LC = "LC"
    LI = "LI"
    LK = "LK"
    LR = "LR"
    LS = "LS"
    LT = "LT"
    LU = "LU"
    LV = "LV"
    LY = "LY"

    MA = "MA"
    MC = "MC"
    MD = "MD"
    ME = "ME"
    MG = "MG"
    MH = "MH"
    MK = "MK"
    ML = "ML"
    MM = "MM"
    MN = "MN"
    MR = "MR"
    MT = "MT"
    MU = "MU"
    MV = "MV"
    MW = "MW"
    MX = "MX"
    MY = "MY"
    MZ = "MZ"

    NA = "NA"
    NE = "NE"
    NG = "NG"
    NI = "NI"
    NL = "NL"
    NO = "NO"
    NP = "NP"
    NR = "NR"
    NZ = "NZ"

    OM = "OM"

    PA = "PA"
    PE = "PE"
    PG = "PG"
    PH = "PH"
    PK = "PK"
    PL = "PL"
    PS = "PS"
    PT = "PT"
    PW = "PW"
    PY = "PY"

    QA = "QA"

    RO = "RO"
    RS = "RS"
    RW = "RW"

    SA = "SA"
    SB = "SB"
    SC = "SC"
    SD = "SD"
    SE = "SE"
    SG = "SG"
    SI = "SI"
    SK = "SK"
    SL = "SL"
    SM = "SM"
    SN = "SN"
    SO = "SO"
    SR = "SR"
    SS = "SS"
    ST = "ST"
    SV = "SV"
    SY = "SY"
    SZ = "SZ"

    TD = "TD"
    TG = "TG"
    TH = "TH"
    TJ = "TJ"
    TL = "TL"
    TM = "TM"
    TN = "TN"
    TO = "TO"
    TR = "TR"
    TT = "TT"
    TV = "TV"
    TZ = "TZ"

    UA = "UA"
    UG = "UG"
    US = "US"
    UY = "UY"
    UZ = "UZ"

    VA = "VA"
    VC = "VC"
    VE = "VE"
    VN = "VN"
    VU = "VU"

    WS = "WS"

    YE = "YE"

    ZA = "ZA"
    ZM = "ZM"
    ZW = "ZW"


class CalendarSystem(StrEnum):
    """
    Система летоисчисления, используемая для пересчета исторических дат.
    """

    # Пролептический григорианский календарь (базовый стандарт ISO 8601)
    GREGORIAN_PROLEPTIC = "gregorian_proleptic"

    # Юлианский календарь (старый стиль, актуален для истории до реформ)
    JULIAN = "julian"


class UserRole(StrEnum):
    """
    Роль субъекта в модели разграничения прав доступа платформы.
    Роль guest используется только в рантайме для неаутентифицированных запросов,
    а в базе данных (таблица users) хранятся исключительно значения user и admin.
    """

    # Неаутентифицированный посетитель публичных маршрутов (не сохраняется в БД)
    GUEST = "guest"

    # Зарегистрированный пользователь с правом подачи и отзыва заявок
    USER = "user"

    # Администратор платформы с полным доступом к управлению событиями
    ADMIN = "admin"


class SubmissionOperation(StrEnum):
    """
    Тип операции над историческим событием в буферной таблице заявок event_submissions.
    """

    # Заявка на создание нового исторического события
    CREATE = "create"

    # Заявка на редактирование существующего одобренного события
    UPDATE = "update"


class SubmissionStatus(StrEnum):
    """
    Статус жизненного цикла заявки на публикацию или изменение исторического события.
    """

    # Заявка ожидает проверки модератором
    PENDING = "pending"

    # Заявка одобрена и перенесена в основную таблицу событий
    APPROVED = "approved"

    # Заявка отклонена модератором
    REJECTED = "rejected"

    # Заявка самостоятельно отозвана автором до завершения проверки
    WITHDRAWN = "withdrawn"


# Декларирование публичного интерфейса модуля ядра в строгом алфавитном порядке
__all__: list[str] = [
    "CalendarSystem",
    "EventCategory",
    "EventCountry",
    "EventRank",
    "EventStatus",
    "SubmissionOperation",
    "SubmissionStatus",
    "UserRole",
]
