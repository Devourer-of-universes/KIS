// Генерация уникального логина.
// Логин строится как «фамилия.первая_буква_имени»; при совпадении добавляется цифровой суффикс.

const USERNAME_MAX_LENGTH = 50;

const TRANSLIT = Object.freeze({
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
    'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
    'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
    'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch',
    'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya'
});

function transliterate(value) {
    let result = '';
    for (const char of String(value ?? '')) {
        const lower = char.toLowerCase();
        result += Object.prototype.hasOwnProperty.call(TRANSLIT, lower) ? TRANSLIT[lower] : lower;
    }
    return result;
}

function normalizeUsername(value) {
    return String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '')
        .replace(/^[._-]+|[._-]+$/g, '')
        .slice(0, USERNAME_MAX_LENGTH);
}

function buildBaseUsername(surname, name) {
    const surnamePart = transliterate(surname).replace(/[^a-z0-9]/g, '');
    const namePart = transliterate(name).replace(/[^a-z0-9]/g, '');
    if (!surnamePart || !namePart) return '';
    return normalizeUsername(`${surnamePart}.${namePart.charAt(0)}`);
}

async function isUsernameTaken(query, username, excludeUserId = null) {
    const params = [username];
    let sql = `SELECT 1 FROM users WHERE lower(username) = lower($1)`;
    if (excludeUserId) {
        params.push(excludeUserId);
        sql += ` AND id <> $2`;
    }
    const result = await query(`${sql} LIMIT 1`, params);
    return result.rows.length > 0;
}

async function makeUniqueUsername(query, desired, options = {}) {
    const base = normalizeUsername(desired) || buildBaseUsername(options.surname, options.name);
    if (!base) return '';

    if (!(await isUsernameTaken(query, base, options.excludeUserId))) {
        return base;
    }

    for (let index = 2; index <= 9999; index++) {
        const suffix = String(index);
        const candidate = `${base.slice(0, USERNAME_MAX_LENGTH - suffix.length)}${suffix}`;
        if (!(await isUsernameTaken(query, candidate, options.excludeUserId))) {
            return candidate;
        }
    }

    const randomSuffix = Date.now().toString(36).slice(-5);
    return `${base.slice(0, USERNAME_MAX_LENGTH - randomSuffix.length - 1)}-${randomSuffix}`;
}

module.exports = {
    USERNAME_MAX_LENGTH,
    transliterate,
    normalizeUsername,
    buildBaseUsername,
    isUsernameTaken,
    makeUniqueUsername
};
