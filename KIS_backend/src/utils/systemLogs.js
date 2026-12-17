const crypto = require('crypto');
const { query } = require('../config/database');
const { sanitize } = require('../middleware/audit');

const LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const SOURCES = new Set(['server', 'api', 'client', 'security', 'system']);
const MAX_DETAILS_JSON = 60000;

function cleanIp(value) {
    const ip = String(value || '').trim();
    if (!ip || ip.length > 64) return null;
    return /^[0-9a-fA-F:.]+$/.test(ip) ? ip : null;
}

function cleanUserId(value) {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeDetails(details) {
    if (details === null || details === undefined) return null;
    let sanitized;
    try {
        sanitized = sanitize(details);
    } catch (_) {
        return null;
    }
    let json;
    try {
        json = JSON.stringify(sanitized);
    } catch (_) {
        return null;
    }
    if (json && json.length > MAX_DETAILS_JSON) {
        json = JSON.stringify({
            truncated: true,
            preview: json.slice(0, 4000)
        });
    }
    return json;
}

// Пишет запись в общий системный журнал. Никогда не бросает ошибку наружу:
// журналирование не должно ломать основной сценарий.
async function writeSystemLog(entry = {}) {
    try {
        const level = LEVELS.has(entry.level) ? entry.level : 'info';
        const source = SOURCES.has(entry.source) ? entry.source : 'server';
        const event = String(entry.event || 'event').slice(0, 120);
        const message = entry.message === null || entry.message === undefined
            ? null
            : String(entry.message).slice(0, 4000);
        const details = normalizeDetails(entry.details);

        await query(
            `INSERT INTO system_logs
                (level, source, event, message, details, user_id, request_id,
                 method, path, status_code, ip_address, user_agent)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12)`,
            [
                level,
                source,
                event,
                message,
                details,
                cleanUserId(entry.userId),
                entry.requestId ? String(entry.requestId).slice(0, 64) : null,
                entry.method ? String(entry.method).slice(0, 10) : null,
                entry.path ? String(entry.path).slice(0, 2000) : null,
                Number.isInteger(Number(entry.statusCode)) ? Number(entry.statusCode) : null,
                cleanIp(entry.ip),
                entry.userAgent ? String(entry.userAgent).slice(0, 500) : null
            ]
        );
    } catch (error) {
        console.error('System log write error:', error.message);
    }
}

// Идентификатор запроса помогает связать репорт тестировщика с записями журнала.
function requestIdMiddleware(req, res, next) {
    const incoming = req.headers['x-request-id'];
    const validIncoming = typeof incoming === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(incoming);
    req.requestId = validIncoming ? incoming : crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
}

const SKIP_LOG_PATH = /^\/api\/system-logs\/client$/i;

// Автоматический журнал: фиксируем отклонённые и неуспешные API-запросы.
function systemLogMiddleware(req, res, next) {
    const startedAt = Date.now();

    res.on('finish', () => {
        try {
            const path = (req.originalUrl || req.url || '').split('?')[0];
            if (!path.startsWith('/api/')) return;
            if (SKIP_LOG_PATH.test(path)) return;
            if (res.statusCode < 400) return;
            if (req.systemLogWritten) return;

            const status = res.statusCode;
            const securityStatus = status === 401 || status === 403 || status === 429;
            const level = status >= 500 ? 'error' : (securityStatus ? 'warn' : 'info');
            const source = securityStatus ? 'security' : 'api';

            writeSystemLog({
                level,
                source,
                event: `http_${status}`,
                message: `${req.method} ${path} → ${status}`,
                userId: req.userId,
                requestId: req.requestId,
                method: req.method,
                path,
                statusCode: status,
                ip: req.ip,
                userAgent: req.headers['user-agent'],
                details: { duration_ms: Date.now() - startedAt }
            }).catch(() => {});
        } catch (_) {
            // журнал не должен влиять на ответ
        }
    });

    next();
}

module.exports = {
    writeSystemLog,
    requestIdMiddleware,
    systemLogMiddleware
};
