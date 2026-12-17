const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { query } = require('../config/database');
const { sanitizeTemplateData } = require('../utils/inputSafety');
const {
    TEMPLATE_SCOPE_SET,
    loadTemplateContext,
    canCreateScope,
    canViewTemplate,
    canManageTemplate,
    validateScope
} = require('../utils/templateAccess');

function parsePositiveInt(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeTemplateData(value) {
    if (value === undefined || value === null) return null;
    let parsed = value;
    if (typeof value === 'string') {
        try {
            parsed = JSON.parse(value);
        } catch (error) {
            const err = new Error('Некорректные данные шаблона');
            err.statusCode = 400;
            throw err;
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        const err = new Error('Некорректные данные шаблона');
        err.statusCode = 400;
        throw err;
    }
    return sanitizeTemplateData(parsed);
}

function resolveDepartmentId(ctx, requested, scope) {
    const departmentId = parsePositiveInt(requested);
    if (scope !== 'department') return departmentId || ctx.departmentId || null;
    if (departmentId && (ctx.manageAll || departmentId === ctx.departmentId)) return departmentId;
    return ctx.departmentId || null;
}

// В task_templates исторически нет поля scope: оно вычисляется из type/is_shared/department_id.
function templateSelectSql() {
    return `
        SELECT tt.*,
               tt.user_id AS owner_user_id,
               CASE
                   WHEN tt.type = 'system' THEN 'all'
                   WHEN tt.is_shared = true AND tt.department_id IS NOT NULL THEN 'department'
                   ELSE 'personal'
               END AS scope,
               u.surname AS owner_surname,
               u.name AS owner_name,
               d.name AS department_name
        FROM task_templates tt
        LEFT JOIN users u ON tt.user_id = u.id
        LEFT JOIN departments d ON tt.department_id = d.id
    `;
}

function taskVisibilityWhere(ctx, startIndex) {
    if (ctx.viewAll) return { clause: 'TRUE', params: [] };
    const params = [ctx.userId, ctx.departmentId != null ? ctx.departmentId : -1];
    return {
        clause: `(tt.user_id = $${startIndex} OR (tt.is_shared = true AND tt.department_id = $${startIndex + 1}) OR tt.type = 'system')`,
        params
    };
}

// Получение доступных шаблонов
router.get('/task-templates', authMiddleware, async (req, res) => {
    try {
        const ctx = await loadTemplateContext(req.userId);
        const { search = '', scope = '' } = req.query;
        const limit = Math.min(Math.max(parsePositiveInt(req.query.limit) || 200, 1), 500);
        const offset = Math.min(Math.max(Number(req.query.offset) || 0, 0), 1000000);

        const params = [];
        let idx = 1;
        let where = 'WHERE 1=1';

        const visibility = taskVisibilityWhere(ctx, idx);
        where += ` AND ${visibility.clause}`;
        params.push(...visibility.params);
        idx += visibility.params.length;

        if (scope && TEMPLATE_SCOPE_SET.has(scope) && scope !== 'restricted') {
            if (scope === 'all') {
                where += ` AND tt.type = 'system'`;
            } else if (scope === 'department') {
                where += ` AND tt.is_shared = true AND tt.department_id IS NOT NULL AND tt.type <> 'system'`;
            } else {
                where += ` AND tt.user_id = $${idx++} AND tt.type <> 'system'`;
                params.push(ctx.userId);
            }
        }

        if (search) {
            where += ` AND (tt.name ILIKE $${idx} OR tt.description ILIKE $${idx})`;
            params.push(`%${search}%`);
            idx++;
        }

        const sql = `${templateSelectSql()} ${where}
            ORDER BY CASE
                WHEN tt.type = 'system' THEN 0
                WHEN tt.is_shared = true THEN 1
                ELSE 2
            END, tt.updated_at DESC
            LIMIT $${idx++} OFFSET $${idx++}`;
        params.push(limit, offset);

        const result = await query(sql, params);
        const templates = result.rows.map(row => ({
            ...row,
            owner_name: row.owner_surname
                ? `${row.owner_surname} ${row.owner_name || ''}`.trim()
                : null,
            can_edit: canManageTemplate(ctx, row, 'tasks'),
            can_manage: canManageTemplate(ctx, row, 'tasks')
        }));

        res.json({
            templates,
            total: templates.length,
            scopes: ['personal', 'department', 'all'],
            capabilities: {
                create_department: ctx.createDepartmentTasks === true,
                create_all: ctx.createAllTasks === true
            }
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Get templates error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получение одного шаблона
router.get('/task-templates/:id', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const ctx = await loadTemplateContext(req.userId);
        const result = await query(`${templateSelectSql()} WHERE tt.id = $1`, [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const template = result.rows[0];
        if (!canViewTemplate(ctx, template)) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        template.owner_name = template.owner_surname
            ? `${template.owner_surname} ${template.owner_name || ''}`.trim()
            : null;

        res.json({ template });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Get template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Создание шаблона
router.post('/task-templates', authMiddleware, async (req, res) => {
    try {
        const ctx = await loadTemplateContext(req.userId);
        const { name, description = '', templateData, isShared } = req.body;

        if (!name || !String(name).trim() || String(name).trim().length > 200) {
            return res.status(400).json({ error: 'Укажите название шаблона (до 200 символов)' });
        }
        if (description && String(description).length > 5000) {
            return res.status(400).json({ error: 'Описание слишком длинное' });
        }

        const normalizedTemplateData = normalizeTemplateData(templateData);
        if (!normalizedTemplateData) {
            return res.status(400).json({ error: 'Укажите данные шаблона' });
        }

        let scope = validateScope(req.body.scope || (isShared === true ? 'department' : 'personal'));
        if (isShared === true && scope === 'personal') scope = 'department';
        if (scope === 'restricted') scope = 'personal';

        if (!canCreateScope(ctx, scope, 'tasks')) {
            return res.status(403).json({ error: 'Недостаточно прав для создания такого шаблона' });
        }

        const departmentId = resolveDepartmentId(ctx, req.body.departmentId, scope);
        if (scope === 'department' && !departmentId) {
            return res.status(400).json({ error: 'У пользователя не указан отдел' });
        }

        const isSharedValue = scope === 'department' || scope === 'all';
        const type = scope === 'all' ? 'system' : 'custom';

        const result = await query(`
            INSERT INTO task_templates (name, description, template_data, user_id, department_id, is_shared, type)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *
        `, [
            String(name).trim(),
            String(description || ''),
            JSON.stringify(normalizedTemplateData),
            ctx.userId,
            departmentId,
            isSharedValue,
            type
        ]);

        res.status(201).json({ template: { ...result.rows[0], scope } });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Create template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Обновление шаблона
router.put('/task-templates/:id', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const ctx = await loadTemplateContext(req.userId);
        const existing = await query(`SELECT * FROM task_templates WHERE id = $1`, [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const template = existing.rows[0];
        if (!canManageTemplate(ctx, template, 'tasks')) {
            return res.status(403).json({ error: 'Нет прав на изменение шаблона' });
        }

        const { name, description, templateData, isShared } = req.body;
        const updates = [];
        const values = [];
        let idx = 1;

        if (name !== undefined) {
            if (!String(name).trim() || String(name).trim().length > 200) {
                return res.status(400).json({ error: 'Название должно быть от 1 до 200 символов' });
            }
            updates.push(`name = $${idx++}`);
            values.push(String(name).trim());
        }
        if (description !== undefined) {
            if (String(description).length > 5000) {
                return res.status(400).json({ error: 'Описание слишком длинное' });
            }
            updates.push(`description = $${idx++}`);
            values.push(String(description));
        }
        if (templateData !== undefined) {
            const normalized = normalizeTemplateData(templateData);
            if (!normalized) return res.status(400).json({ error: 'Некорректные данные шаблона' });
            updates.push(`template_data = $${idx++}`);
            values.push(JSON.stringify(normalized));
        }

        if (req.body.scope !== undefined || isShared !== undefined) {
            const currentScope = template.type === 'system'
                ? 'all'
                : (template.is_shared === true && template.department_id ? 'department' : 'personal');
            let nextScope = validateScope(
                req.body.scope || (isShared === true ? 'department' : 'personal'),
                currentScope
            );
            if (nextScope === 'restricted') nextScope = 'personal';
            if (!canCreateScope(ctx, nextScope, 'tasks')) {
                return res.status(403).json({ error: 'Недостаточно прав для выбранной области шаблона' });
            }
            const departmentId = resolveDepartmentId(ctx, req.body.departmentId, nextScope);
            if (nextScope === 'department' && !departmentId) {
                return res.status(400).json({ error: 'Для шаблона отдела нужен отдел' });
            }
            updates.push(`is_shared = $${idx++}`);
            values.push(nextScope === 'department' || nextScope === 'all');
            updates.push(`department_id = $${idx++}`);
            values.push(departmentId);
            updates.push(`type = $${idx++}`);
            values.push(nextScope === 'all' ? 'system' : 'custom');
        }

        updates.push(`updated_at = CURRENT_TIMESTAMP`);
        values.push(id);

        const result = await query(
            `UPDATE task_templates SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
            values
        );

        res.json({ template: result.rows[0] });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Update template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Удаление шаблона
router.delete('/task-templates/:id', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const ctx = await loadTemplateContext(req.userId);
        const existing = await query(`SELECT * FROM task_templates WHERE id = $1`, [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const template = existing.rows[0];
        if (template.type === 'system' && !ctx.manageAll) {
            return res.status(403).json({ error: 'Системный шаблон нельзя удалить' });
        }
        if (!canManageTemplate(ctx, template, 'tasks')) {
            return res.status(403).json({ error: 'Нет прав на удаление шаблона' });
        }

        await query(`DELETE FROM task_templates WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Delete template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Применение шаблона (увеличиваем счётчик использования)
router.post('/task-templates/:id/use', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const ctx = await loadTemplateContext(req.userId);
        const existing = await query(`SELECT * FROM task_templates WHERE id = $1`, [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const template = existing.rows[0];
        if (template.type !== 'system' && !canViewTemplate(ctx, template)) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        await query(`UPDATE task_templates SET usage_count = usage_count + 1 WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Use template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

module.exports = router;
