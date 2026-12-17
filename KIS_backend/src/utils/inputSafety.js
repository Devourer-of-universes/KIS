// =====================================================
// ОЧИСТКА ВХОДНЫХ ДАННЫХ ДЛЯ ШАБЛОНОВ И DOCX
// =====================================================

const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function cloneSafe(value, depth = 0) {
    if (value === null || value === undefined) return null;
    if (depth > 6) return '[длинно]';

    if (Array.isArray(value)) {
        return value.slice(0, 200).map(item => cloneSafe(item, depth + 1));
    }

    if (typeof value === 'object') {
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            if (DANGEROUS_KEYS.has(key)) continue;
            if (key.length > 200) continue;
            result[key] = cloneSafe(item, depth + 1);
        }
        return result;
    }

    if (typeof value === 'string') return value.slice(0, 10000);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    return String(value).slice(0, 1000);
}

function sanitizeDocValues(input) {
    if (input === undefined || input === null) return {};
    if (typeof input !== 'object' || Array.isArray(input)) return {};
    return cloneSafe(input);
}

function sanitizeTemplateData(input) {
    const data = sanitizeDocValues(input);
    if (!Array.isArray(data.fields)) data.fields = [];
    if (!data.placeholders || typeof data.placeholders !== 'object' || Array.isArray(data.placeholders)) {
        data.placeholders = {};
    }
    if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
        data.settings = {};
    }
    if (!Array.isArray(data.detectedPlaceholders)) data.detectedPlaceholders = [];

    data.fields = data.fields
        .filter(field => field && typeof field === 'object')
        .slice(0, 200)
        .map(field => ({
            key: String(field.key || '').slice(0, 200),
            label: String(field.label || '').slice(0, 200),
            type: String(field.type || 'text').slice(0, 40),
            required: field.required === true,
            options: Array.isArray(field.options) ? field.options.slice(0, 100).map(o => String(o).slice(0, 200)) : []
        }))
        .filter(field => field.key);

    return data;
}

// Минимальная санитизация HTML, который приходит из .docx (mammoth).
function sanitizeHtmlBasic(html) {
    if (!html) return '';
    return String(html)
        .replace(/<\s*(script|iframe|object|embed|style|link|meta|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
        .replace(/<\s*(script|iframe|object|embed|style|link|meta|form)\b[^>]*\/?>/gi, '')
        .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|\s*javascript:[^\s>]+)/gi, '$1="#"')
        .replace(/(href|src)\s*=\s*(?:"\s*data:(?!image\/)[^"]*"|'\s*data:(?!image\/)[^']*')/gi, '$1="#"');
}

module.exports = { sanitizeDocValues, sanitizeTemplateData, sanitizeHtmlBasic };
