const express = require('express');
const router = express.Router();
const { query } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { checkPermission, adminPanelAccess } = require('../middleware/permissions');
const {
    ValidationError,
    parseDateOnly,
    parseIsoDateTime,
    safePagination,
    handleValidation
} = require('../utils/validation');
const { sendCsv } = require('../utils/csv');

const SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);
const STATUSES = new Set(['new', 'in_progress', 'fixed', 'rejected']);
const MAX_TEXT = 5000;
const MAX_ENVIRONMENT_JSON = 100000;

const SEVERITY_LABELS = {
    low: 'Низкая',
    medium: 'Средняя',
    high: 'Высокая',
    critical: 'Критическая'
};

const STATUS_LABELS = {
    new: 'Новый',
    in_progress: 'В работе',
    fixed: 'Исправлен',
    rejected: 'Отклонён'
};

function text(value, field, { required = false, max = MAX_TEXT, min = 1 } = {}) {
    if (value === undefined || value === null || String(value).trim() === '') {
        if (required) throw new ValidationError(`Укажите ${field}`);
        return null;
    }
    const result = String(value).trim();
    if (result.length < min) {
        throw new ValidationError(`Поле «${field}» слишком короткое`);
    }
    if (result.length > max) {
        throw new ValidationError(`Поле «${field}» не должно превышать ${max} символов`);
    }
    return result;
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
            row.author_name = row.username || 'Пользователь удалён';
        }
    }
    return row;
}

function buildFilters(req) {
    const conditions = [];
    const params = [];

    const status = String(req.query.status || '').trim();
    if (status) {
        if (!STATUSES.has(status)) throw new ValidationError('Некорректный статус репорта');
        params.push(status);
        conditions.push(`b.status = $${params.length}`);
    }

    const severity = String(req.query.severity || '').trim();
    if (severity) {
        if (!SEVERITIES.has(severity)) throw new ValidationError('Некорректная важность репорта');
        params.push(severity);
        conditions.push(`b.severity = $${params.length}`);
    }

    const search = String(req.query.search || '').trim();
    if (search) {
        params.push(`%${search.slice(0, 100)}%`);
        conditions.push(`(b.title ILIKE $${params.length}
            OR b.description ILIKE $${params.length}
            OR COALESCE(b.steps, '') ILIKE $${params.length}
            OR COALESCE(u.username, '') ILIKE $${params.length}
            OR COALESCE(u.surname, '') ILIKE $${params.length}
            OR COALESCE(u.name, '') ILIKE $${params.length})`);
    }

    const from = parseDateOnly(req.query.from, 'начало периода', { allowNull: true });
    if (from) {
        params.push(from);
        conditions.push(`b.created_at >= $${params.length}::date`);
    }

    const to = parseDateOnly(req.query.to, 'окончание периода', { allowNull: true });
    if (to) {
        params.push(to);
        conditions.push(`b.created_at < ($${params.length}::date + INTERVAL '1 day')`);
    }

    return { conditions, params };
}

const REPORT_SELECT = `
    SELECT b.id, b.title, b.description, b.steps, b.expected_result, b.actual_result,
           b.severity, b.status, b.page_url, b.bug_started_at, b.bug_ended_at,
           b.environment, b.request_id, b.admin_comment, b.resolved_at, b.resolved_by,
           b.created_at, b.updated_at, b.user_id,
           u.username, u.is_super_admin AS user_is_super_admin,
           NULLIF(TRIM(COALESCE(u.surname, '') || ' ' || COALESCE(u.name, '') || ' ' ||
                       COALESCE(u.patronymic, '')), '') AS author_name
    FROM bug_reports b
    LEFT JOIN users u ON u.id = b.user_id`;

function csvColumns() {
    return [
        { title: 'ID', key: 'id' },
        { title: 'Создан', value: row => row.created_at ? new Date(row.created_at).toISOString() : '' },
        { title: 'Автор', value: row => row.author_name || 'Скрытый пользователь' },
        { title: 'Заголовок', key: 'title' },
        { title: 'Описание', key: 'description' },
        { title: 'Шаги и условия', key: 'steps' },
        { title: 'Ожидаемый результат', key: 'expected_result' },
        { title: 'Фактический результат', key: 'actual_result' },
        { title: 'Важность', value: row => SEVERITY_LABELS[row.severity] || row.severity },
        { title: 'Статус', value: row => STATUS_LABELS[row.status] || row.status },
        { title: 'Начало бага', value: row => row.bug_started_at ? new Date(row.bug_started_at).toISOString() : '' },
        { title: 'Конец бага', value: row => row.bug_ended_at ? new Date(row.bug_ended_at).toISOString() : '' },
        { title: 'Страница', key: 'page_url' },
        { title: 'Окружение', value: row => row.environment ? JSON.stringify(row.environment) : '' },
        { title: 'Комментарий администратора', key: 'admin_comment' },
        { title: 'Решён', value: row => row.resolved_at ? new Date(row.resolved_at).toISOString() : '' }
    ];
}

// Любой авторизованный пользователь может отправить репорт.
router.post('/', authMiddleware, async (req, res) => {
    try {
        const body = req.body || {};
        const title = text(body.title, 'заголовок', { required: true, max: 200, min: 3 });
        const description = text(body.description, 'описание', { required: true, min: 3 });
        const steps = text(body.steps, 'шаги воспроизведения');
        const expected = text(body.expected_result, 'ожидаемый результат');
        const actual = text(body.actual_result, 'фактический результат');
        const pageUrl = text(body.page_url, 'страница', { max: 2000 });
        const requestId = text(body.request_id, 'идентификатор запроса', { max: 64 });

        const severity = String(body.severity || 'medium');
        if (!SEVERITIES.has(severity)) {
            throw new ValidationError('Некорректная важность репорта');
        }

        const startedAt = parseIsoDateTime(body.bug_started_at, 'начало периода бага', { allowNull: true });
        const endedAt = parseIsoDateTime(body.bug_ended_at, 'окончание периода бага', { allowNull: true });

        if (startedAt && endedAt) {
            const start = new Date(startedAt).getTime();
            const end = new Date(endedAt).getTime();
            if (end < start) {
                throw new ValidationError('Окончание периода не может быть раньше начала');
            }
            if (end - start > 30 * 24 * 60 * 60 * 1000) {
                throw new ValidationError('Период бага не может превышать 30 дней');
            }
        }
        if (endedAt && new Date(endedAt).getTime() > Date.now() + 5 * 60 * 1000) {
            throw new ValidationError('Окончание периода бага не может быть в будущем');
        }

        let environment = null;
        if (body.environment !== undefined && body.environment !== null) {
            if (typeof body.environment !== 'object' || Array.isArray(body.environment)) {
                throw new ValidationError('Некорректное окружение');
            }
            const serialized = JSON.stringify(body.environment);
            if (serialized.length > MAX_ENVIRONMENT_JSON) {
                throw new ValidationError('Слишком большой объём данных окружения');
            }
            environment = serialized;
        }

        const result = await query(
            `INSERT INTO bug_reports
                (user_id, title, description, steps, expected_result, actual_result,
                 severity, page_url, bug_started_at, bug_ended_at, environment, request_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
             RETURNING id, created_at`,
            [
                req.userId,
                title,
                description,
                steps,
                expected,
                actual,
                severity,
                pageUrl,
                startedAt,
                endedAt,
                environment,
                requestId
            ]
        );

        req.audit = {
            action: 'REPORT bug',
            entityType: 'bug_reports',
            entityId: result.rows[0].id,
            newData: { title, severity }
        };

        res.status(201).json({
            message: 'Спасибо! Репорт отправлен разработчику.',
            report: { id: result.rows[0].id, created_at: result.rows[0].created_at }
        });
    } catch (error) {
        handleValidation(error, res, 'Не удалось сохранить репорт');
    }
});

// Список репортов — только для админ-панели с правом logs.view.
router.get('/', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const { limit, offset } = safePagination(req.query.limit, req.query.offset, {
            maxLimit: 100,
            defaultLimit: 50
        });
        const { conditions, params } = buildFilters(req);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const countResult = await query(
            `SELECT COUNT(*)::int AS total
             FROM bug_reports b
             LEFT JOIN users u ON u.id = b.user_id
             ${where}`,
            params
        );

        const listParams = [...params, limit, offset];
        const result = await query(
            `${REPORT_SELECT}
             ${where}
             ORDER BY b.created_at DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            listParams
        );

        const reports = result.rows.map(row => maskSuperAdmin(row, req));
        res.json({ reports, total: countResult.rows[0].total });
    } catch (error) {
        handleValidation(error, res, 'Не удалось загрузить репорты');
    }
});

// Выгрузка репортов в CSV с учётом текущих фильтров.
router.get('/export', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const { conditions, params } = buildFilters(req);
        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const result = await query(
            `${REPORT_SELECT}
             ${where}
             ORDER BY b.created_at DESC
             LIMIT 10000`,
            params
        );

        const rows = result.rows.map(row => maskSuperAdmin(row, req));
        const stamp = new Date().toISOString().slice(0, 10);
        sendCsv(res, `bug-reports-${stamp}.csv`, csvColumns(), rows);
    } catch (error) {
        handleValidation(error, res, 'Не удалось выгрузить репорты');
    }
});

// Детали репорта + связанные записи системного журнала за период бага.
router.get('/:id', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(404).json({ error: 'Репорт не найден' });
        }

        const result = await query(`${REPORT_SELECT} WHERE b.id = $1`, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Репорт не найден' });
        }

        const report = maskSuperAdmin(result.rows[0], req);
        let relatedLogs = [];

        const canSeeAuthor = !report.author_hidden && report.user_id;
        if (canSeeAuthor) {
            const start = report.bug_started_at || new Date(new Date(report.created_at).getTime() - 15 * 60 * 1000);
            const end = report.bug_ended_at || new Date(new Date(report.created_at).getTime() + 5 * 60 * 1000);
            const logs = await query(
                `SELECT id, level, source, event, message, method, path, status_code, created_at
                 FROM system_logs
                 WHERE created_at >= $1 AND created_at <= $2
                   AND (user_id = $3 OR ($4::text IS NOT NULL AND request_id = $4))
                 ORDER BY created_at ASC
                 LIMIT 100`,
                [start, end, report.user_id, report.request_id]
            );
            relatedLogs = logs.rows;
        }

        res.json({ report, related_logs: relatedLogs });
    } catch (error) {
        handleValidation(error, res, 'Не удалось загрузить репорт');
    }
});

// Разбор репорта: статус и комментарий администратора.
router.patch('/:id', authMiddleware, adminPanelAccess, checkPermission('logs', 'view'), async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(404).json({ error: 'Репорт не найден' });
        }

        const existing = await query(`SELECT id, status, admin_comment FROM bug_reports WHERE id = $1`, [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Репорт не найден' });
        }

        const body = req.body || {};
        const status = body.status === undefined ? existing.rows[0].status : String(body.status);
        if (!STATUSES.has(status)) {
            throw new ValidationError('Некорректный статус репорта');
        }
        const adminComment = body.admin_comment === undefined
            ? existing.rows[0].admin_comment
            : text(body.admin_comment, 'комментарий', { max: 4000 });

        const resolved = status === 'fixed' || status === 'rejected';
        const result = await query(
            `UPDATE bug_reports
             SET status = $1,
                 admin_comment = $2,
                 resolved_at = CASE WHEN $3::boolean THEN CURRENT_TIMESTAMP ELSE NULL END,
                 resolved_by = CASE WHEN $3::boolean THEN $4::integer ELSE NULL END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $5
             RETURNING id, status, admin_comment, resolved_at, updated_at`,
            [status, adminComment, resolved, req.userId, id]
        );

        res.json({ message: 'Репорт обновлён', report: result.rows[0] });
    } catch (error) {
        handleValidation(error, res, 'Не удалось обновить репорт');
    }
});

module.exports = router;
