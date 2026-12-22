/**
 * Единый клиентский справочник стран и исторических территорий платформы History Timeline.
 * Синхронизирован с серверным перечислением EventCountry (195 суверенных государств ООН
 * по стандарту ISO 3166-1 alpha-2 и условный код древнего мира XA, итого 196 кодов).
 * Реализован как чистый ES-модуль без зависимостей от DOM и Web Storage.
 */

/**
 * Код страны по умолчанию (Россия, ISO 3166-1 alpha-2) для новых событий
 * и начального состояния клиентского фильтра.
 * @type {string}
 */
export const DEFAULT_COUNTRY_CODE = "RU";

/**
 * Пользовательский код из зарезервированного стандартом ISO 3166-1 диапазона XA-XZ
 * для обозначения древних и глобальных событий вне современных государственных границ.
 * @type {string}
 */
export const ANCIENT_COUNTRY_CODE = "XA";

/**
 * Глубоко замороженный реестр из 196 стран и территорий.
 * Канонический порядок: приоритетные коды RU и XA, далее 194 государства ООН
 * в строгом алфавитном порядке кодов ISO 3166-1 alpha-2.
 * @type {ReadonlyArray<Readonly<{ code: string, label: string }>>}
 */
export const COUNTRY_REGISTRY = Object.freeze([
  // Приоритетные коды: Россия и древний мир / вне современных границ
  Object.freeze({ code: "RU", label: "Россия" }),
  Object.freeze({ code: "XA", label: "Древний мир / вне современных границ" }),

  // Буква A (11 государств)
  Object.freeze({ code: "AD", label: "Андорра" }),
  Object.freeze({ code: "AE", label: "Объединённые Арабские Эмираты" }),
  Object.freeze({ code: "AF", label: "Афганистан" }),
  Object.freeze({ code: "AG", label: "Антигуа и Барбуда" }),
  Object.freeze({ code: "AL", label: "Албания" }),
  Object.freeze({ code: "AM", label: "Армения" }),
  Object.freeze({ code: "AO", label: "Ангола" }),
  Object.freeze({ code: "AR", label: "Аргентина" }),
  Object.freeze({ code: "AT", label: "Австрия" }),
  Object.freeze({ code: "AU", label: "Австралия" }),
  Object.freeze({ code: "AZ", label: "Азербайджан" }),

  // Буква B (17 государств)
  Object.freeze({ code: "BA", label: "Босния и Герцеговина" }),
  Object.freeze({ code: "BB", label: "Барбадос" }),
  Object.freeze({ code: "BD", label: "Бангладеш" }),
  Object.freeze({ code: "BE", label: "Бельгия" }),
  Object.freeze({ code: "BF", label: "Буркина-Фасо" }),
  Object.freeze({ code: "BG", label: "Болгария" }),
  Object.freeze({ code: "BH", label: "Бахрейн" }),
  Object.freeze({ code: "BI", label: "Бурунди" }),
  Object.freeze({ code: "BJ", label: "Бенин" }),
  Object.freeze({ code: "BN", label: "Бруней" }),
  Object.freeze({ code: "BO", label: "Боливия" }),
  Object.freeze({ code: "BR", label: "Бразилия" }),
  Object.freeze({ code: "BS", label: "Багамские Острова" }),
  Object.freeze({ code: "BT", label: "Бутан" }),
  Object.freeze({ code: "BW", label: "Ботсвана" }),
  Object.freeze({ code: "BY", label: "Беларусь" }),
  Object.freeze({ code: "BZ", label: "Белиз" }),

  // Буква C (15 государств)
  Object.freeze({ code: "CA", label: "Канада" }),
  Object.freeze({ code: "CD", label: "Демократическая Республика Конго" }),
  Object.freeze({ code: "CF", label: "Центральноафриканская Республика" }),
  Object.freeze({ code: "CG", label: "Республика Конго" }),
  Object.freeze({ code: "CH", label: "Швейцария" }),
  Object.freeze({ code: "CI", label: "Кот-д’Ивуар" }),
  Object.freeze({ code: "CL", label: "Чили" }),
  Object.freeze({ code: "CM", label: "Камерун" }),
  Object.freeze({ code: "CN", label: "Китай" }),
  Object.freeze({ code: "CO", label: "Колумбия" }),
  Object.freeze({ code: "CR", label: "Коста-Рика" }),
  Object.freeze({ code: "CU", label: "Куба" }),
  Object.freeze({ code: "CV", label: "Кабо-Верде" }),
  Object.freeze({ code: "CY", label: "Кипр" }),
  Object.freeze({ code: "CZ", label: "Чехия" }),

  // Буква D (6 государств)
  Object.freeze({ code: "DE", label: "Германия" }),
  Object.freeze({ code: "DJ", label: "Джибути" }),
  Object.freeze({ code: "DK", label: "Дания" }),
  Object.freeze({ code: "DM", label: "Доминика" }),
  Object.freeze({ code: "DO", label: "Доминиканская Республика" }),
  Object.freeze({ code: "DZ", label: "Алжир" }),

  // Буква E (6 государств)
  Object.freeze({ code: "EC", label: "Эквадор" }),
  Object.freeze({ code: "EE", label: "Эстония" }),
  Object.freeze({ code: "EG", label: "Египет" }),
  Object.freeze({ code: "ER", label: "Эритрея" }),
  Object.freeze({ code: "ES", label: "Испания" }),
  Object.freeze({ code: "ET", label: "Эфиопия" }),

  // Буква F (4 государства)
  Object.freeze({ code: "FI", label: "Финляндия" }),
  Object.freeze({ code: "FJ", label: "Фиджи" }),
  Object.freeze({ code: "FM", label: "Федеративные Штаты Микронезии" }),
  Object.freeze({ code: "FR", label: "Франция" }),

  // Буква G (12 государств)
  Object.freeze({ code: "GA", label: "Габон" }),
  Object.freeze({ code: "GB", label: "Великобритания" }),
  Object.freeze({ code: "GD", label: "Гренада" }),
  Object.freeze({ code: "GE", label: "Грузия" }),
  Object.freeze({ code: "GH", label: "Гана" }),
  Object.freeze({ code: "GM", label: "Гамбия" }),
  Object.freeze({ code: "GN", label: "Гвинея" }),
  Object.freeze({ code: "GQ", label: "Экваториальная Гвинея" }),
  Object.freeze({ code: "GR", label: "Греция" }),
  Object.freeze({ code: "GT", label: "Гватемала" }),
  Object.freeze({ code: "GW", label: "Гвинея-Бисау" }),
  Object.freeze({ code: "GY", label: "Гайана" }),

  // Буква H (4 государства)
  Object.freeze({ code: "HN", label: "Гондурас" }),
  Object.freeze({ code: "HR", label: "Хорватия" }),
  Object.freeze({ code: "HT", label: "Гаити" }),
  Object.freeze({ code: "HU", label: "Венгрия" }),

  // Буква I (8 государств)
  Object.freeze({ code: "ID", label: "Индонезия" }),
  Object.freeze({ code: "IE", label: "Ирландия" }),
  Object.freeze({ code: "IL", label: "Израиль" }),
  Object.freeze({ code: "IN", label: "Индия" }),
  Object.freeze({ code: "IQ", label: "Ирак" }),
  Object.freeze({ code: "IR", label: "Иран" }),
  Object.freeze({ code: "IS", label: "Исландия" }),
  Object.freeze({ code: "IT", label: "Италия" }),

  // Буква J (3 государства)
  Object.freeze({ code: "JM", label: "Ямайка" }),
  Object.freeze({ code: "JO", label: "Иордания" }),
  Object.freeze({ code: "JP", label: "Япония" }),

  // Буква K (10 государств)
  Object.freeze({ code: "KE", label: "Кения" }),
  Object.freeze({ code: "KG", label: "Киргизия" }),
  Object.freeze({ code: "KH", label: "Камбоджа" }),
  Object.freeze({ code: "KI", label: "Кирибати" }),
  Object.freeze({ code: "KM", label: "Коморы" }),
  Object.freeze({ code: "KN", label: "Сент-Китс и Невис" }),
  Object.freeze({ code: "KP", label: "КНДР" }),
  Object.freeze({ code: "KR", label: "Республика Корея" }),
  Object.freeze({ code: "KW", label: "Кувейт" }),
  Object.freeze({ code: "KZ", label: "Казахстан" }),

  // Буква L (11 государств)
  Object.freeze({ code: "LA", label: "Лаос" }),
  Object.freeze({ code: "LB", label: "Ливан" }),
  Object.freeze({ code: "LC", label: "Сент-Люсия" }),
  Object.freeze({ code: "LI", label: "Лихтенштейн" }),
  Object.freeze({ code: "LK", label: "Шри-Ланка" }),
  Object.freeze({ code: "LR", label: "Либерия" }),
  Object.freeze({ code: "LS", label: "Лесото" }),
  Object.freeze({ code: "LT", label: "Литва" }),
  Object.freeze({ code: "LU", label: "Люксембург" }),
  Object.freeze({ code: "LV", label: "Латвия" }),
  Object.freeze({ code: "LY", label: "Ливия" }),

  // Буква M (18 государств)
  Object.freeze({ code: "MA", label: "Марокко" }),
  Object.freeze({ code: "MC", label: "Монако" }),
  Object.freeze({ code: "MD", label: "Молдова" }),
  Object.freeze({ code: "ME", label: "Черногория" }),
  Object.freeze({ code: "MG", label: "Мадагаскар" }),
  Object.freeze({ code: "MH", label: "Маршалловы Острова" }),
  Object.freeze({ code: "MK", label: "Северная Македония" }),
  Object.freeze({ code: "ML", label: "Мали" }),
  Object.freeze({ code: "MM", label: "Мьянма" }),
  Object.freeze({ code: "MN", label: "Монголия" }),
  Object.freeze({ code: "MR", label: "Мавритания" }),
  Object.freeze({ code: "MT", label: "Мальта" }),
  Object.freeze({ code: "MU", label: "Маврикий" }),
  Object.freeze({ code: "MV", label: "Мальдивы" }),
  Object.freeze({ code: "MW", label: "Малави" }),
  Object.freeze({ code: "MX", label: "Мексика" }),
  Object.freeze({ code: "MY", label: "Малайзия" }),
  Object.freeze({ code: "MZ", label: "Мозамбик" }),

  // Буква N (9 государств)
  Object.freeze({ code: "NA", label: "Намибия" }),
  Object.freeze({ code: "NE", label: "Нигер" }),
  Object.freeze({ code: "NG", label: "Нигерия" }),
  Object.freeze({ code: "NI", label: "Никарагуа" }),
  Object.freeze({ code: "NL", label: "Нидерланды" }),
  Object.freeze({ code: "NO", label: "Норвегия" }),
  Object.freeze({ code: "NP", label: "Непал" }),
  Object.freeze({ code: "NR", label: "Науру" }),
  Object.freeze({ code: "NZ", label: "Новая Зеландия" }),

  // Буква O (1 государство)
  Object.freeze({ code: "OM", label: "Оман" }),

  // Буква P (10 государств)
  Object.freeze({ code: "PA", label: "Панама" }),
  Object.freeze({ code: "PE", label: "Перу" }),
  Object.freeze({ code: "PG", label: "Папуа — Новая Гвинея" }),
  Object.freeze({ code: "PH", label: "Филиппины" }),
  Object.freeze({ code: "PK", label: "Пакистан" }),
  Object.freeze({ code: "PL", label: "Польша" }),
  Object.freeze({ code: "PS", label: "Государство Палестина" }),
  Object.freeze({ code: "PT", label: "Португалия" }),
  Object.freeze({ code: "PW", label: "Палау" }),
  Object.freeze({ code: "PY", label: "Парагвай" }),

  // Буква Q (1 государство)
  Object.freeze({ code: "QA", label: "Катар" }),

  // Буква R (3 государства в алфавитной секции, RU объявлен первым)
  Object.freeze({ code: "RO", label: "Румыния" }),
  Object.freeze({ code: "RS", label: "Сербия" }),
  Object.freeze({ code: "RW", label: "Руанда" }),

  // Буква S (18 государств)
  Object.freeze({ code: "SA", label: "Саудовская Аравия" }),
  Object.freeze({ code: "SB", label: "Соломоновы Острова" }),
  Object.freeze({ code: "SC", label: "Сейшельские Острова" }),
  Object.freeze({ code: "SD", label: "Судан" }),
  Object.freeze({ code: "SE", label: "Швеция" }),
  Object.freeze({ code: "SG", label: "Сингапур" }),
  Object.freeze({ code: "SI", label: "Словения" }),
  Object.freeze({ code: "SK", label: "Словакия" }),
  Object.freeze({ code: "SL", label: "Сьерра-Леоне" }),
  Object.freeze({ code: "SM", label: "Сан-Марино" }),
  Object.freeze({ code: "SN", label: "Сенегал" }),
  Object.freeze({ code: "SO", label: "Сомали" }),
  Object.freeze({ code: "SR", label: "Суринам" }),
  Object.freeze({ code: "SS", label: "Южный Судан" }),
  Object.freeze({ code: "ST", label: "Сан-Томе и Принсипи" }),
  Object.freeze({ code: "SV", label: "Сальвадор" }),
  Object.freeze({ code: "SY", label: "Сирия" }),
  Object.freeze({ code: "SZ", label: "Эсватини" }),

  // Буква T (12 государств)
  Object.freeze({ code: "TD", label: "Чад" }),
  Object.freeze({ code: "TG", label: "Того" }),
  Object.freeze({ code: "TH", label: "Таиланд" }),
  Object.freeze({ code: "TJ", label: "Таджикистан" }),
  Object.freeze({ code: "TL", label: "Восточный Тимор" }),
  Object.freeze({ code: "TM", label: "Туркменистан" }),
  Object.freeze({ code: "TN", label: "Тунис" }),
  Object.freeze({ code: "TO", label: "Тонга" }),
  Object.freeze({ code: "TR", label: "Турция" }),
  Object.freeze({ code: "TT", label: "Тринидад и Тобаго" }),
  Object.freeze({ code: "TV", label: "Тувалу" }),
  Object.freeze({ code: "TZ", label: "Танзания" }),

  // Буква U (5 государств)
  Object.freeze({ code: "UA", label: "Украина" }),
  Object.freeze({ code: "UG", label: "Уганда" }),
  Object.freeze({ code: "US", label: "США" }),
  Object.freeze({ code: "UY", label: "Уругвай" }),
  Object.freeze({ code: "UZ", label: "Узбекистан" }),

  // Буква V (5 государств)
  Object.freeze({ code: "VA", label: "Ватикан" }),
  Object.freeze({ code: "VC", label: "Сент-Винсент и Гренадины" }),
  Object.freeze({ code: "VE", label: "Венесуэла" }),
  Object.freeze({ code: "VN", label: "Вьетнам" }),
  Object.freeze({ code: "VU", label: "Вануату" }),

  // Буква W (1 государство)
  Object.freeze({ code: "WS", label: "Самоа" }),

  // Буква Y (1 государство)
  Object.freeze({ code: "YE", label: "Йемен" }),

  // Буква Z (3 государства)
  Object.freeze({ code: "ZA", label: "ЮАР" }),
  Object.freeze({ code: "ZM", label: "Замбия" }),
  Object.freeze({ code: "ZW", label: "Зимбабве" }),
]);

/**
 * Замороженный плоский список всех 196 допустимых кодов стран в каноническом порядке реестра.
 * @type {ReadonlyArray<string>}
 */
export const COUNTRY_CODES = Object.freeze(
  COUNTRY_REGISTRY.map((entry) => entry.code),
);

// Внутреннее множество допустимых кодов для проверки принадлежности за O(1)
const ALLOWED_COUNTRY_CODE_SET = new Set(COUNTRY_CODES);

// Внутренняя карта соответствия кода страны его русскому наименованию для поиска за O(1)
const COUNTRY_LABEL_BY_CODE = new Map(
  COUNTRY_REGISTRY.map((entry) => [entry.code, entry.label]),
);

/**
 * Проверяет и нормализует одиночный код страны по справочнику COUNTRY_REGISTRY.
 * Обрезает пробелы по краям, приводит строку к верхнему регистру и проверяет
 * наличие кода среди 196 допустимых значений.
 *
 * @param {unknown} value - Произвольное входное значение кода страны.
 * @returns {string | null} Канонический двухбуквенный код в верхнем регистре или null.
 */
export function normalizeCountryCode(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().toUpperCase();
  if (!ALLOWED_COUNTRY_CODE_SET.has(normalized)) {
    return null;
  }

  return normalized;
}

/**
 * Нормализует массив кодов стран: отбрасывает невалидные элементы, удаляет дубликаты
 * и сортирует результат в строгом лексикографическом порядке ASCII, идентичном
 * серверной сортировке в Python.
 *
 * @param {unknown} values - Входной массив кодов стран.
 * @returns {string[]} Новый отсортированный массив уникальных валидных кодов стран.
 */
export function normalizeCountryCodes(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  const uniqueCodes = new Set();
  for (const item of values) {
    const normalized = normalizeCountryCode(item);
    if (normalized !== null) {
      uniqueCodes.add(normalized);
    }
  }

  return Array.from(uniqueCodes).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Возвращает человекочитаемое русское название страны или исторической территории
 * по ее двухбуквенному коду. Для неизвестного кода безопасно возвращает исходную
 * очищенную от пробелов строку без выброса исключений.
 *
 * @param {unknown} code - Код страны или территории.
 * @returns {string} Русское наименование страны из реестра либо исходный код.
 */
export function getCountryLabel(code) {
  if (code === null || code === undefined) {
    return "";
  }

  const rawCode = String(code).trim();
  const normalized = normalizeCountryCode(rawCode);
  if (normalized !== null) {
    return COUNTRY_LABEL_BY_CODE.get(normalized) ?? rawCode;
  }

  return rawCode;
}

/**
 * Выполняет регистронезависимый поиск стран и территорий по русскому названию
 * (с нормализацией буквы ё в е) и двухбуквенному коду ISO.
 *
 * @param {unknown} query - Поисковая строка пользователя.
 * @returns {ReadonlyArray<Readonly<{ code: string, label: string }>>} Отфильтрованный список записей реестра.
 */
export function searchCountries(query) {
  if (typeof query !== "string") {
    return COUNTRY_REGISTRY;
  }

  const normalizedQuery = query.trim().toLowerCase().replaceAll("ё", "е");
  if (normalizedQuery.length === 0) {
    return COUNTRY_REGISTRY;
  }

  return COUNTRY_REGISTRY.filter((entry) => {
    const codeLower = entry.code.toLowerCase();
    const labelNormalized = entry.label.toLowerCase().replaceAll("ё", "е");
    return codeLower.includes(normalizedQuery) || labelNormalized.includes(normalizedQuery);
  });
}
