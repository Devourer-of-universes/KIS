const path = require('path');

// Безопасный резолвинг URI вида /uploads/... внутри заданной папки.
// Запрещает ../, абсолютные диски и любые выходы за baseDir.
function resolvePublicUri(baseDir, uri) {
    if (typeof uri !== 'string' || !uri.startsWith('/')) {
        throw new Error('Недопустимый путь файла');
    }

    let decoded;
    try {
        decoded = decodeURIComponent(uri);
    } catch (error) {
        throw new Error('Недопустимый путь файла');
    }

    if (decoded.includes('\0')) throw new Error('Недопустимый путь файла');

    // Явно запрещаем обход каталогов, обратные слеши и диски Windows
    // (не полагаемся на поведение path.resolve конкретной ОС).
    const withoutRoot = decoded.replace(/^\/+/, '');
    if (/(^|[\\/])\.\.([\\/]|$)/.test(decoded) ||
        decoded.includes('\\') ||
        /^[a-zA-Z]:/.test(withoutRoot)) {
        throw new Error('Недопустимый путь файла');
    }

    const normalized = path.normalize(withoutRoot).replace(/^([/\\])+/, '');
    const base = path.resolve(baseDir);
    const full = path.resolve(base, normalized);

    if (full !== base && !full.startsWith(base + path.sep)) {
        throw new Error('Недопустимый путь файла');
    }

    return full;
}

module.exports = { resolvePublicUri };
