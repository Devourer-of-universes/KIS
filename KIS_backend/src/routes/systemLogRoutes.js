const express = require('express');
const router = express.Router();
const { query } = require('../config/database');
const { authMiddleware, optionalAuthMiddleware } = require('../middleware/auth');
const { checkPermission, adminPanelAccess } = require('../middleware/permissions');
const {
    ValidationError,
    parseDateOnly,
    safePagination,
    handleValidation
} = require('../utils/validation');
const { writeSystemLog } = require('../utils/systemLogs');
const { sendCsv } = require('../utils/csv');

const LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const SOURCES = new Set(['server', 'api', 'client', 'security', 'system']);
const MAX_DETAILS_JSON = 60000;

const LEVEL_LABELS = {
    debug: 'Отладка',
    info: 'Информация',
    warn: 'Предупреждение',
    error: 'Ошибка'
};

const SOURCE_LABELS = {
    server: 'Сервер',
    api: 'API',
    client: 'Клиент',
    security: 'Безопасность',
    system: 'Система'
};

const EVENT_LABELS = {
    js_error: 'Ошибка JavaScript',
    unhandled_rejection: 'Необработанная ошибка',
    unhandled_error: 'Ошибка сервера',
    client_error: 'Клиентская ошибка'
};

function eventLabel(event) {
    const raw = String(event || '');
    const httpMatch = /^http_(\d{3})$/.exec(raw);
    if (httpMatch) return `HTTP-запрос ${httpMatch[1]}`;
    return EVENT_LABELS[raw] || raw;
}

function maskSuperAdmin(row, req) {
    if (!row) return row;
    const hidden = row.user_is_super_admin === true && req.user?.is_super_admin !== true;
    delete row.user_is_super_admin;
    if (hidden) {
        row.user_id = null;
        row.username = null;
        row.author_name = 'Скрытый пользователь';
        row.author_hidden = true;
    } else {
        row.author_hidden = false;
        if (!row.author_name) {
            row.author_name = row.username || (row.user_id ? 'Пользователь' : 'Система');
        }
    }
    return row;
}

function buildFilters(req) {
    const conditions = [];
    const params = [];

    const level = String(req.query.level || '').trim();
    if (level) {
        if (!LEVELS.has(level)) throw new ValidationError('Некорректный уровень журнала');
        params.push(level);
        conditions.push(`l.level = $${params.length}`);
    }

    const source = String(req.query.source || '').trim();
    if (source) {
        if (!SOURCES.has(source)) throw new ValidationError('Некорректный источник журнала');
        params.push(source);
        conditions.push(`l.source = $${params.length}`);
    }

    const search = String(req.query.search || '').trim();
    if (search) {
        params.push(`%${search.slice(0, 100)}%`);
        conditions.push(`(l.event ILIKE $${params.length}
            OR COALESCE(l.message, '') ILIKE $${params.length}
            OR COALESCE(l.path, '') ILIKE $${params.length}
            OR COALESCE(u.username, '') ILIKE $${params.length}
            OR COALESCE(u.surname, '') ILIKE $${params.length}
            OR COALESCE(u.name, '') ILIKE $${params.length})`);
    }

    const requestId = String(req.query.request_id || '').trim();
    if (requestId) {
        params.push(requestId.slice(0, 64));
        conditions.push(`l.request_id = $${params.length}`);
    }

    const from = parseDateOnly(req.query.from, 'начало периода', { allowNull: true });
    if (from) {
        params.push(from);
        conditions.push(`l.created_at >= $${params.length}::date`);
    }

    const to = parseDateOnly(req.query.to, 'окончание периода', { allowNull: true });
    if (to) {
        params.push(to);
        conditions.push(`l.created_at < ($${params.length}::date + INTERVAL '1 day')`);
    }

    return { conditions, params };
}

const LOG_SELECT = `
    SELECT l.id, l.level, l.source, l.event, l.message,
           l.user_id, l.request_id, l.method, l.path, l.status_code,
           l.ip_address, l.user_agent, l.created_at,
           u.username, u.is_super_admin AS user_is_super_admin,
           NULLIF(TRIM(COALESCE(u.surname, '') || ' ' || COALESCE(u.name, '') || ' ' ||
                       COALESCE(u.patronymic, '')), '') AS author_name
    FROM system_logs l
    LEFT JOIN users u ON u.id = l.user_id`;

function csvColumns() {
    return [
        { title: 'ID', key: 'id' },
        { title: 'Время', value: row => row.created_at ? new Date(row.created_at).toISOString() : '' },
        { title: 'Уровень', value: row => LEVEL_LABELS[row.level] || row.level },
        { title: 'Источник', value: row => SOURCE_LABELS[row.source] || row.source },
        { title: 'Событие', value: row => eventLabel(row.event) },
        { title: 'Сообщение', key: 'message' },
        { title: 'Пользователь', value: row => row.author_name || 'Система' },
        { title: 'Метод', key: 'method' },
        { title: 'Путь', key: 'path' },
        { title: 'Код', key: 'status_code' },
        { title: 'IP', key: 'ip_address' },
        { title: 'User-Agent', key: 'user_agent' },
        { title: 'ID запроса', key: 'request_id' },
        { title: 'Детали', value: row => row.details ? JSON.stringify(row.details).slice(0, 20000) : '' }
    ];
}

// Клиентские ошибки (JS) принимаются от авторизованных и гостевых страниц.
router.post('/client', optionalAuthMiddleware, async (req, res) => {
    try {
        const body = req.body || {};
        const level = String(body.level || 'error');
        if (!LEVELS.has(level)) {
            throw new ValidationError('Некорректный уровень журнала');
        }

        const event = String(body.event || 'client_error').trim().slice(0, 120) || 'client_error';
        const message = body.message ? String(body.message).slice(0, 4000) : null;
        const pagePath = body.page ? String(body.page).slice(0, 2000) : null;

        let details = null;
        if (body.details !== undefined && body.details !== null) {
            if (typeof body.details !== 'object' || Array.isArray(body.details)) {
                throw new ValidationError('Некорректные детали события');
            }
            const serialized = JSON.stringify(body.details);
            if (serialized.length > MAX_DETAILS_JSON) {
                throw new ValidationError('Слишком большой объём деталей события');
            }
            details = body.details;
        }

        await writeSystemLog({
            level,
            source: 'client',
            event,
            message,
            details,
            userId: req.userId,
            requestId: req.requestId,
            method: 'CLIENT',
            path: pagePath,
            ip: req.ip,
            userAgent: req.headers['user-agent']
        });

        res.status(201).json({ ok: true });
    } catch (error) {
        handleValidation(error, res, 'Не удалось сохранить запись журнала');
    }
});

router.get('/', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const { limit, offset } = safePagination(req.query.limit, req.query.offset, {
            maxLimit: 200,
            defaultLimit: 50
        });
        const { conditions, params } = buildFilters(req);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const countResult = await query(
            `SELECT COUNT(*)::int AS total
             FROM system_logs l
             LEFT JOIN users u ON u.id = l.user_id
             ${where}`,
            params
        );

        const result = await query(
            `${LOG_SELECT}
             ${where}
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, limit, offset]
        );

        const logs = result.rows.map(row => maskSuperAdmin(row, req));
        res.json({ logs, total: countResult.rows[0].total });
    } catch (error) {
        handleValidation(error, res, 'Не удалось загрузить системный журнал');
    }
});

router.get('/stats', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (_req, res) => {
    try {
        const byLevel = await query(
            `SELECT level, COUNT(*)::int AS count
             FROM system_logs
             WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
             GROUP BY level`
        );
        const bySource = await query(
            `SELECT source, COUNT(*)::int AS count
             FROM system_logs
             WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
             GROUP BY source`
        );
        const totals = await query(
            `SELECT
                COUNT(*) FILTER (WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours')::int AS day,
                COUNT(*) FILTER (WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '7 days')::int AS week,
                COUNT(*) FILTER (WHERE level = 'error' AND created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours')::int AS errors_day
             FROM system_logs`
        );
        const bugReports = await query(
            `SELECT
                COUNT(*) FILTER (WHERE status = 'new')::int AS new_count,
                COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress_count,
                COUNT(*) FILTER (WHERE status IN ('new', 'in_progress'))::int AS open_count,
                COUNT(*)::int AS total
             FROM bug_reports`
        );

        res.json({
            total_day: totals.rows[0].day,
            total_week: totals.rows[0].week,
            errors_day: totals.rows[0].errors_day,
            by_level: byLevel.rows,
            by_source: bySource.rows,
            bug_reports: bugReports.rows[0]
        });
    } catch (error) {
        handleValidation(error, res, 'Не удалось загрузить статистику журнала');
    }
});

router.get('/export', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const { conditions, params } = buildFilters(req);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const result = await query(
            `SELECT l.id, l.level, l.source, l.event, l.message,
                    l.user_id, l.request_id, l.method, l.path, l.status_code,
                    l.ip_address, l.user_agent, l.details, l.created_at,
                    u.username, u.is_super_admin AS user_is_super_admin,
                    NULLIF(TRIM(COALESCE(u.surname, '') || ' ' || COALESCE(u.name, '') || ' ' ||
                                COALESCE(u.patronymic, '')), '') AS author_name
             FROM system_logs l
             LEFT JOIN users u ON u.id = l.user_id
             ${where}
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT 20000`,
            params
        );

        const rows = result.rows.map(row => maskSuperAdmin(row, req));
        const stamp = new Date().toISOString().slice(0, 10);
        sendCsv(res, `system-logs-${stamp}.csv`, csvColumns(), rows);
    } catch (error) {
        handleValidation(error, res, 'Не удалось выгрузить системный журнал');
    }
});

router.get('/:id', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(404).json({ error: 'Запись журнала не найдена' });
        }

        const result = await query(
            `SELECT l.id, l.level, l.source, l.event, l.message, l.details,
                    l.user_id, l.request_id, l.method, l.path, l.status_code,
                    l.ip_address, l.user_agent, l.created_at,
                    u.username, u.is_super_admin AS user_is_super_admin,
                    NULLIF(TRIM(COALESCE(u.surname, '') || ' ' || COALESCE(u.name, '') || ' ' ||
                                COALESCE(u.patronymic, '')), '') AS author_name
             FROM system_logs l
             LEFT JOIN users u ON u.id = l.user_id
             WHERE l.id = $1`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Запись журнала не найдена' });
        }

        res.json({ log: maskSuperAdmin(result.rows[0], req) });
    } catch (error) {
        handleValidation(error, res, 'Не удалось загрузить запись журнала');
    }
});

module.exports = router;
