/**
 * Единые правила «защиты от дурака» для дат, диапазонов и чисел.
 * Функции не зависят от Express: их можно использовать в роутах и в тестах.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const LOCAL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

class ValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ValidationError';
        this.status = 400;
    }
}

function isRealDate(value) {
    if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function todayIso() {
    return new Date().toISOString().slice(0, 10);
}

function parseDateOnly(value, field, { allowNull = true, maxToday = false } = {}) {
    if (value === undefined || value === null || value === '') {
        if (allowNull) return null;
        throw new ValidationError(`Укажите дату: ${field}`);
    }
    if (!isRealDate(value)) {
        throw new ValidationError(`Некорректная дата: ${field}`);
    }
    if (maxToday && value > todayIso()) {
        throw new ValidationError(`Дата ${field} не может быть в будущем`);
    }
    return value;
}

/** Проверяет пару дат задачи/события: начальная дата не позже конечной. */
function validateDateOrder(startValue, endValue, {
    fieldStart = 'дата начала',
    fieldEnd = 'дата окончания',
    allowNull = true
} = {}) {
    const start = parseDateOnly(startValue, fieldStart, { allowNull });
    const end = parseDateOnly(endValue, fieldEnd, { allowNull });
    if (start && end && start > end) {
        throw new ValidationError(`${fieldStart} не может быть позже ${fieldEnd}`);
    }
    return { start, end };
}

/** Проверяет диапазон отчёта/статистики. Перестановку дат не допускаем. */
function parseDateRange(from, to, { maxSpanDays = 3650, allowFuture = false } = {}) {
    const fromDate = parseDateOnly(from, 'дата начала периода', { allowNull: false });
    const toDate = parseDateOnly(to, 'дата окончания периода', { allowNull: false });
    if (fromDate > toDate) {
        throw new ValidationError('Дата начала периода не может быть позже даты окончания');
    }
    if (!allowFuture && toDate > todayIso()) {
        throw new ValidationError('Дата окончания периода не может быть в будущем');
    }
    const span = (new Date(`${toDate}T00:00:00Z`) - new Date(`${fromDate}T00:00:00Z`)) / 86400000;
    if (span > maxSpanDays) {
        throw new ValidationError(`Период не может превышать ${maxSpanDays} дней`);
    }
    return { from: fromDate, to: toDate };
}

function parseIsoDateTime(value, field, { allowNull = true, mustBeFuture = false, mustBePast = false } = {}) {
    if (value === undefined || value === null || value === '') {
        if (allowNull) return null;
        throw new ValidationError(`Укажите дату и время: ${field}`);
    }
    const raw = String(value).trim();
    // Принимаем и ISO с зоной, и значение из <input type="datetime-local">.
    let normalized = raw;
    if (LOCAL_DATETIME_RE.test(raw)) {
        normalized = raw.length === 16 ? `${raw}:00` : raw;
    } else if (!ISO_RE.test(raw)) {
        throw new ValidationError(`Некорректная дата и время: ${field}`);
    }
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) {
        throw new ValidationError(`Некорректная дата и время: ${field}`);
    }
    if (mustBeFuture && date.getTime() <= Date.now()) {
        throw new ValidationError(`Дата ${field} должна быть в будущем`);
    }
    if (mustBePast && date.getTime() >= Date.now()) {
        throw new ValidationError(`Дата ${field} не может быть в будущем`);
    }
    return normalized;
}

// Поля-даты, которые встречаются в field_values документов и попадают в SQL/::date.
const DOCUMENT_DATE_FIELDS = [
    'deadline', 'due_date', 'control_date', 'execution_date', 'term',
    'start_date', 'end_date', 'reg_date', 'birthday'
];
const DOCUMENT_DATE_PAIRS = [
    ['start_date', 'due_date', 'дата начала', 'срок исполнения'],
    ['start_date', 'end_date', 'дата начала', 'дата окончания'],
    ['start_date', 'deadline', 'дата начала', 'крайний срок'],
    ['reg_date', 'deadline', 'дата регистрации', 'крайний срок'],
    ['reg_date', 'execution_date', 'дата регистрации', 'дата исполнения']
];

/** Проверяет даты внутри field_values до записи в БД, чтобы не ловить ошибку ::date. */
function validateDocumentFieldDates(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return values;
    for (const key of DOCUMENT_DATE_FIELDS) {
        if (values[key] === undefined || values[key] === null || values[key] === '') continue;
        values[key] = parseDateOnly(String(values[key]), `поле «${key}»`);
    }
    for (const [startKey, endKey, startLabel, endLabel] of DOCUMENT_DATE_PAIRS) {
        const start = values[startKey];
        const end = values[endKey];
        if (start && end && start > end) {
            throw new ValidationError(`${startLabel} не может быть позже: ${endLabel}`);
        }
    }
    return values;
}

/** Проверяет обязательные поля, описанные в шаблоне документа. */
function validateRequiredTemplateFields(fields, values) {
    if (!Array.isArray(fields)) return;
    const missing = [];
    for (const field of fields) {
        if (!field || field.required !== true) continue;
        const key = String(field.key || '').trim();
        if (!key) continue;
        const value = values[key];
        if (value === undefined || value === null || String(value).trim() === '') {
            missing.push(String(field.label || key));
        }
    }
    if (missing.length > 0) {
        throw new ValidationError(`Заполните обязательные поля: ${missing.join(', ')}`);
    }
}

function safePagination(limit, offset, { maxLimit = 100, defaultLimit = 50 } = {}) {
    const parsedLimit = limit === undefined || limit === null || limit === ''
        ? defaultLimit
        : Number(limit);
    const parsedOffset = offset === undefined || offset === null || offset === ''
        ? 0
        : Number(offset);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > maxLimit) {
        throw new ValidationError(`Параметр limit должен быть от 1 до ${maxLimit}`);
    }
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > 1000000) {
        throw new ValidationError('Параметр offset должен быть от 0 до 1000000');
    }
    return { limit: parsedLimit, offset: parsedOffset };
}

function validateProgress(value, { allowNull = false } = {}) {
    if (value === undefined || value === null || value === '') {
        if (allowNull) return null;
        throw new ValidationError('Укажите прогресс');
    }
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 100) {
        throw new ValidationError('Прогресс должен быть целым числом от 0 до 100');
    }
    return number;
}

function validateBirthday(value, { required = false } = {}) {
    if (!value) {
        if (required) throw new ValidationError('Укажите дату рождения');
        return null;
    }
    const date = parseDateOnly(value, 'дата рождения', { allowNull: false, maxToday: true });
    const age = (new Date(`${todayIso()}T00:00:00Z`) - new Date(`${date}T00:00:00Z`)) / 86400000 / 365.2425;
    if (age < 14 || age > 120) {
        throw new ValidationError('Возраст должен быть от 14 до 120 лет');
    }
    return date;
}

function validateEmail(value, { required = false } = {}) {
    if (!value) {
        if (required) throw new ValidationError('Укажите email');
        return null;
    }
    const email = String(value).trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        throw new ValidationError('Некорректный email');
    }
    return email;
}

function validatePhone(value, { required = false } = {}) {
    if (!value) {
        if (required) throw new ValidationError('Укажите телефон');
        return null;
    }
    const digits = String(value).replace(/[^\d]/g, '');
    if (digits.length < 10 || digits.length > 15) {
        throw new ValidationError('Некорректный номер телефона');
    }
    return String(value).trim();
}

/** Перехват ValidationError в роутах: единый ответ 400 без утечки деталей SQL. */
function handleValidation(error, res, fallbackMessage = 'Внутренняя ошибка сервера') {
    if (error && error.name === 'ValidationError') {
        return res.status(error.status).json({ error: error.message });
    }
    console.error(error);
    return res.status(500).json({ error: fallbackMessage });
}

module.exports = {
    ValidationError,
    DATE_RE,
    ISO_RE,
    isRealDate,
    todayIso,
    parseDateOnly,
    validateDateOrder,
    parseDateRange,
    parseIsoDateTime,
    DOCUMENT_DATE_FIELDS,
    validateDocumentFieldDates,
    validateRequiredTemplateFields,
    safePagination,
    validateProgress,
    validateBirthday,
    validateEmail,
    validatePhone,
    handleValidation
};
