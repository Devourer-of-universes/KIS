const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { query, transaction } = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const { VALID_ASSIGNEE_TYPES } = require('../services/assigneeResolver');
const {
    TEMPLATE_SCOPE_SET,
    loadTemplateContext,
    canCreateScope,
    canViewTemplate,
    canManageTemplate,
    templateVisibilityClause,
    validateScope
} = require('../utils/templateAccess');

function parsePositiveId(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function safeTemplateError(error) {
    const message = String(error.message || '');
    return /^(Шаг \d+|Маршрут|Укажите|Название|Для шаблона)/.test(message)
        ? message
        : 'Внутренняя ошибка сервера';
}

function resolveWorkflowDepartment(ctx, requested, scope) {
    const departmentId = parsePositiveId(requested);
    if (scope !== 'department') return departmentId || ctx.departmentId || null;
    if (departmentId && (ctx.manageAll || departmentId === ctx.departmentId)) return departmentId;
    return ctx.departmentId || null;
}

const VALID_STEP_TYPES = new Set(['approval', 'signature', 'review', 'visa', 'notification']);

function prepareTemplateSteps(steps) {
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > 100) {
        throw new Error('Маршрут должен содержать от 1 до 100 шагов');
    }
    return steps.map((s, i) => {
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
            throw new Error(`Шаг ${i + 1}: некорректные данные`);
        }
        const assigneeType = s.assignee_type || 'user';
        if (!VALID_ASSIGNEE_TYPES.includes(assigneeType)) {
            throw new Error(`Шаг ${i + 1}: некорректный тип назначения`);
        }
        const type = String(s.type || 'approval');
        if (!VALID_STEP_TYPES.has(type)) {
            throw new Error(`Шаг ${i + 1}: некорректный тип этапа`);
        }
        const positiveId = (value) => {
            const n = Number(value);
            return Number.isInteger(n) && n > 0 ? n : null;
        };
        const userId = positiveId(s.assignee_user_id);
        const postId = positiveId(s.assignee_post_id);
        const roleId = positiveId(s.assignee_role_id);
        if (assigneeType === 'user' && !userId) throw new Error(`Шаг ${i + 1}: не выбран пользователь`);
        if (assigneeType === 'post' && !postId) throw new Error(`Шаг ${i + 1}: не выбрана должность`);
        if (assigneeType === 'role' && !roleId) throw new Error(`Шаг ${i + 1}: не выбрана роль`);

        return {
            id: typeof s.id === 'string' && s.id.length <= 100 ? s.id : uuidv4(),
            order: i + 1,
            type,
            assignee_type: assigneeType,
            assignee_user_id: userId,
            assignee_post_id: postId,
            assignee_department_id: positiveId(s.assignee_department_id),
            assignee_role_id: roleId,
            role_label: String(s.role_label || s.role || '').slice(0, 200)
        };
    });
}

// =====================================================
// ШАБЛОНЫ ПРОЦЕССОВ (WORKFLOW TEMPLATES)
// =====================================================

// Получение списка шаблонов
router.get('/workflow-templates', authMiddleware, async (req, res) => {
    try {
        const { 
            search = '',
            active_only = 'true',
            limit = 50, 
            offset = 0,
            sort_by = 'updated_at',
            sort_dir = 'desc'
        } = req.query;
        
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
        const safeOffset = Math.min(Math.max(parseInt(offset, 10) || 0, 0), 1000000);
        if (String(search || '').length > 200) {
            return res.status(400).json({ error: 'Слишком длинный поисковый запрос' });
        }
        
        const allowedSortFields = ['name', 'created_at', 'updated_at', 'usage_count'];
        const safeSortBy = allowedSortFields.includes(sort_by) ? sort_by : 'updated_at';
        const safeSortDir = String(sort_dir || 'desc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
        
        let sql = `
            SELECT 
                wt.id, wt.name, wt.description, wt.steps,
                wt.usage_count, wt.version, wt.is_active,
                wt.scope, wt.owner_user_id, wt.department_id,
                wt.created_by, wt.created_at, wt.updated_at,
                u.surname as created_by_surname,
                u.name as created_by_name,
                jsonb_array_length(wt.steps) as steps_count
            FROM workflow_templates wt
            LEFT JOIN users u ON wt.created_by = u.id
            WHERE wt.deleted_at IS NULL
        `;
        
        const params = [];
        let idx = 1;
        
        if (active_only === 'true') {
            sql += ` AND wt.is_active = true`;
        }
        
        if (search) {
            sql += ` AND (wt.name ILIKE $${idx} OR wt.description ILIKE $${idx})`;
            params.push(`%${search}%`);
            idx++;
        }

        const ctx = await loadTemplateContext(req.userId);
        const visibility = templateVisibilityClause(ctx, 'wt', idx);
        sql += ` AND ${visibility.clause}`;
        params.push(...visibility.params);
        idx += visibility.params.length;
        
        sql += ` ORDER BY wt.${safeSortBy} ${safeSortDir}`;
        sql += ` LIMIT $${idx++} OFFSET $${idx++}`;
        params.push(safeLimit, safeOffset);
        
        const result = await query(sql, params);
        
        let countSql = `SELECT COUNT(*) FROM workflow_templates WHERE deleted_at IS NULL`;
        const countParams = [];
        let countIdx = 1;
        
        if (active_only === 'true') {
            countSql += ` AND is_active = true`;
        }
        if (search) {
            countSql += ` AND (name ILIKE $${countIdx} OR description ILIKE $${countIdx})`;
            countParams.push(`%${search}%`);
            countIdx++;
        }

        const countVisibility = templateVisibilityClause(ctx, 'workflow_templates', countIdx);
        countSql += ` AND ${countVisibility.clause}`;
        countParams.push(...countVisibility.params);
        
        const countResult = await query(countSql, countParams);
        
        const templates = result.rows.map(t => ({
            ...t,
            created_by_name: t.created_by_surname 
                ? `${t.created_by_surname} ${t.created_by_name || ''}`.trim() 
                : null,
            can_edit: canManageTemplate(ctx, t),
            can_manage: canManageTemplate(ctx, t)
        }));
        
        res.json({ 
            templates, 
            total: parseInt(countResult.rows[0].count),
            capabilities: {
                create_department: ctx.createDepartmentDocuments === true,
                create_all: ctx.createAllDocuments === true
            }
        });
    } catch (error) {
        console.error('Get workflow templates error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получение одного шаблона
router.get('/workflow-templates/:id', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        
        const result = await query(
            `SELECT wt.*, 
                    u.surname as created_by_surname,
                    u.name as created_by_name
             FROM workflow_templates wt
             LEFT JOIN users u ON wt.created_by = u.id
             WHERE wt.id = $1 AND wt.deleted_at IS NULL`,
            [id]
        );
        
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон процесса не найден' });
        }

        const ctx = await loadTemplateContext(req.userId);
        if (!canViewTemplate(ctx, result.rows[0])) {
            return res.status(404).json({ error: 'Шаблон процесса не найден' });
        }
        
        const template = result.rows[0];
        template.created_by_name = template.created_by_surname 
            ? `${template.created_by_surname} ${template.created_by_name || ''}`.trim() 
            : null;
        
        // Обогащаем шаги данными о пользователях
        const steps = template.steps || [];

        // Собираем ID пользователей + информацию о должностях/ролях/отделах
        const userIds = [...new Set(steps.filter(s => s.assignee_user_id).map(s => s.assignee_user_id))];
        const postIds = [...new Set(steps.filter(s => s.assignee_post_id).map(s => s.assignee_post_id))];
        const roleIds = [...new Set(steps.filter(s => s.assignee_role_id).map(s => s.assignee_role_id))];
        const deptIds = [...new Set(steps.filter(s => s.assignee_department_id).map(s => s.assignee_department_id))];

        const usersMap = {};
        const postsMap = {};
        const rolesMap = {};
        const deptsMap = {};

        if (userIds.length > 0) {
            const usersResult = await query(
                `SELECT u.id, u.surname, u.name, u.patronymic, u.avatar_uri,
                        p.name as post_name, d.name as department_name
                FROM users u
                LEFT JOIN posts p ON u.post_id = p.id
                LEFT JOIN departments d ON u.department_id = d.id
                WHERE u.id = ANY($1::int[])
                  AND u.is_super_admin = false`,
                [userIds]
            );
            usersResult.rows.forEach(u => {
                usersMap[u.id] = {
                    ...u,
                    full_name: `${u.surname} ${u.name} ${u.patronymic || ''}`.trim()
                };
            });
        }

        if (postIds.length > 0) {
            const postsResult = await query(
                `SELECT id, name FROM posts WHERE id = ANY($1::int[])`,
                [postIds]
            );
            postsResult.rows.forEach(p => { postsMap[p.id] = p; });
        }

        if (roleIds.length > 0) {
            const rolesResult = await query(
                `SELECT id, name FROM roles WHERE id = ANY($1::int[])`,
                [roleIds]
            );
            rolesResult.rows.forEach(r => { rolesMap[r.id] = r; });
        }

        if (deptIds.length > 0) {
            const deptsResult = await query(
                `SELECT id, name FROM departments WHERE id = ANY($1::int[])`,
                [deptIds]
            );
            deptsResult.rows.forEach(d => { deptsMap[d.id] = d; });
        }

        template.steps = steps.map(s => ({
            ...s,
            user: s.assignee_user_id ? usersMap[s.assignee_user_id] : null,
            post: s.assignee_post_id ? postsMap[s.assignee_post_id] : null,
            role: s.assignee_role_id ? rolesMap[s.assignee_role_id] : null,
            department: s.assignee_department_id ? deptsMap[s.assignee_department_id] : null
        }));
        
        res.json({ template });
    } catch (error) {
        console.error('Get workflow template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Создание шаблона процесса
router.post('/workflow-templates',
    authMiddleware,
    async (req, res) => {
    try {
        const {
            name,
            description = '',
            steps = []
        } = req.body;
        
        if (!name || name.trim() === '' || String(name).length > 200) {
            return res.status(400).json({ error: 'Укажите название шаблона (до 200 символов)' });
        }
        
        if (!Array.isArray(steps) || steps.length === 0) {
            return res.status(400).json({ error: 'Маршрут должен содержать хотя бы один шаг' });
        }

        const ctx = await loadTemplateContext(req.userId);
        const scope = validateScope(req.body.scope, '');
        if (!TEMPLATE_SCOPE_SET.has(scope) || !canCreateScope(ctx, scope)) {
            return res.status(403).json({ error: 'Недостаточно прав для создания такого шаблона' });
        }
        const departmentId = resolveWorkflowDepartment(ctx, req.body.departmentId, scope);
        if (scope === 'department' && !departmentId) {
            return res.status(400).json({ error: 'Для шаблона отдела нужен отдел' });
        }
        
        // Валидация и подготовка шагов
        const preparedSteps = prepareTemplateSteps(steps);
        
        const result = await query(
            `INSERT INTO workflow_templates (
                name, description, steps, created_by, owner_user_id, department_id, scope
             )
             VALUES ($1, $2, $3, $4, $4, $5, $6)
             RETURNING *`,
            [
                name.trim(),
                String(description || ''),
                JSON.stringify(preparedSteps),
                ctx.userId,
                departmentId,
                scope
            ]
        );
        
        res.status(201).json({ template: result.rows[0] });
    } catch (error) {
        console.error('Create workflow template error:', error);
        res.status(error.statusCode || 400).json({ error: safeTemplateError(error) });
    }
});

// Обновление шаблона
router.put('/workflow-templates/:id',
    authMiddleware,
    async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });
        const { name, description, steps, is_active } = req.body;
        
        // Проверяем существование
        const existing = await query(
            `SELECT * FROM workflow_templates WHERE id = $1 AND deleted_at IS NULL`,
            [id]
        );
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const current = existing.rows[0];
        const ctx = await loadTemplateContext(req.userId);
        if (!canManageTemplate(ctx, current)) {
            return res.status(403).json({ error: 'Нет прав на изменение шаблона' });
        }
        
        const updates = [];
        const values = [];
        let idx = 1;
        
        if (name !== undefined) {
            if (!name || name.trim() === '' || String(name).length > 200) {
                return res.status(400).json({ error: 'Название не может быть пустым или длиннее 200 символов' });
            }
            updates.push(`name = $${idx++}`);
            values.push(name.trim());
        }
        
        if (description !== undefined) {
            updates.push(`description = $${idx++}`);
            values.push(description);
        }
        
        if (steps !== undefined) {
            if (!Array.isArray(steps) || steps.length === 0) {
                return res.status(400).json({ error: 'Маршрут должен содержать хотя бы один шаг' });
            }
            
            const preparedSteps = prepareTemplateSteps(steps);
            
            updates.push(`steps = $${idx++}`);
            values.push(JSON.stringify(preparedSteps));
        }
        
        if (is_active !== undefined) {
            updates.push(`is_active = $${idx++}`);
            values.push(is_active);
        }

        if (req.body.scope !== undefined || req.body.departmentId !== undefined) {
            const nextScope = validateScope(req.body.scope, current.scope || 'personal');
            if (!TEMPLATE_SCOPE_SET.has(nextScope) || !canCreateScope(ctx, nextScope)) {
                return res.status(403).json({ error: 'Недостаточно прав для выбранной области шаблона' });
            }
            const departmentId = resolveWorkflowDepartment(ctx, req.body.departmentId, nextScope);
            if (nextScope === 'department' && !departmentId) {
                return res.status(400).json({ error: 'Для шаблона отдела нужен отдел' });
            }
            updates.push(`scope = $${idx++}`);
            values.push(nextScope);
            updates.push(`department_id = $${idx++}`);
            values.push(departmentId);
        }
        
        if (updates.length === 0) {
            return res.status(400).json({ error: 'Нет данных для обновления' });
        }
        
        updates.push(`updated_at = CURRENT_TIMESTAMP`);
        updates.push(`version = version + 1`);
        values.push(id);
        
        const result = await query(
            `UPDATE workflow_templates SET ${updates.join(', ')} 
             WHERE id = $${idx} RETURNING *`,
            values
        );
        
        res.json({ template: result.rows[0] });
    } catch (error) {
        console.error('Update workflow template error:', error);
        res.status(error.statusCode || 400).json({ error: safeTemplateError(error) });
    }
});

// Удаление шаблона
router.delete('/workflow-templates/:id',
    authMiddleware,
    async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const existing = await query(
            `SELECT * FROM workflow_templates WHERE id = $1 AND deleted_at IS NULL`,
            [id]
        );
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }
        const ctx = await loadTemplateContext(req.userId);
        if (!canManageTemplate(ctx, existing.rows[0])) {
            return res.status(403).json({ error: 'Нет прав на удаление шаблона' });
        }
        
        // Проверяем, используется ли шаблон в типах документов или шаблонах документов
        const usageCheck = await query(
            `SELECT 
                (SELECT COUNT(*) FROM document_types WHERE default_workflow_template_id = $1) +
                (SELECT COUNT(*) FROM document_templates WHERE default_workflow_template_id = $1) as usage_count`,
            [id]
        );
        
        const usageCount = parseInt(usageCheck.rows[0].usage_count);
        
        if (usageCount > 0) {
            // Деактивируем
            await query(
                `UPDATE workflow_templates SET is_active = false, updated_at = CURRENT_TIMESTAMP 
                 WHERE id = $1`,
                [id]
            );
            return res.json({ 
                success: true, 
                message: 'Шаблон деактивирован (используется)' 
            });
        }
        
        // Мягко удаляем
        await query(
            `UPDATE workflow_templates SET deleted_at = CURRENT_TIMESTAMP 
             WHERE id = $1`,
            [id]
        );
        
        res.json({ success: true, message: 'Шаблон удалён' });
    } catch (error) {
        console.error('Delete workflow template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Дублирование шаблона
router.post('/workflow-templates/:id/duplicate',
    authMiddleware,
    async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });
        const { name } = req.body;
        
        const existing = await query(
            `SELECT * FROM workflow_templates WHERE id = $1 AND deleted_at IS NULL`,
            [id]
        );
        
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const ctx = await loadTemplateContext(req.userId);
        if (!canViewTemplate(ctx, existing.rows[0])) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }
        
        const original = existing.rows[0];
        const newName = String(name || `${original.name} (копия)`).trim().slice(0, 200);
        
        // Генерируем новые ID для шагов
        const newSteps = (original.steps || []).map(s => ({
            ...s,
            id: uuidv4()
        }));
        
        const result = await query(
            `INSERT INTO workflow_templates (
                name, description, steps, created_by, owner_user_id, department_id, scope
             )
             VALUES ($1, $2, $3, $4, $4, $5, 'personal')
             RETURNING *`,
            [
                newName,
                original.description,
                JSON.stringify(newSteps),
                ctx.userId,
                ctx.departmentId
            ]
        );
        
        res.status(201).json({ template: result.rows[0] });
    } catch (error) {
        console.error('Duplicate workflow template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Увеличить счётчик использования
router.post('/workflow-templates/:id/use', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const ctx = await loadTemplateContext(req.userId);
        const existing = await query(
            `SELECT * FROM workflow_templates WHERE id = $1 AND deleted_at IS NULL`,
            [id]
        );
        if (existing.rows.length === 0 || !canViewTemplate(ctx, existing.rows[0])) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }
        
        await query(
            `UPDATE workflow_templates SET usage_count = usage_count + 1 WHERE id = $1`,
            [id]
        );
        
        res.json({ success: true });
    } catch (error) {
        console.error('Use workflow template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получить документы, использующие этот шаблон
router.get('/workflow-templates/:id/usage', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const ctx = await loadTemplateContext(req.userId);
        const existing = await query(
            `SELECT * FROM workflow_templates WHERE id = $1 AND deleted_at IS NULL`,
            [id]
        );
        if (existing.rows.length === 0 || !canViewTemplate(ctx, existing.rows[0])) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }
        
        // Типы документов
        const typesResult = await query(
            `SELECT id, name, code FROM document_types WHERE default_workflow_template_id = $1`,
            [id]
        );
        
        // Шаблоны документов
        const templatesResult = await query(
            `SELECT id, name FROM document_templates WHERE default_workflow_template_id = $1 AND deleted_at IS NULL`,
            [id]
        );
        
        // Документы с этим шаблоном в маршруте
        const docsResult = await query(
            `SELECT d.id, d.title, d.status, d.created_at
             FROM documents d
             JOIN document_routes dr ON dr.document_id = d.id
             WHERE dr.workflow_template_id = $1
               AND d.deleted_at IS NULL
             ORDER BY d.created_at DESC
             LIMIT 20`,
            [id]
        );
        
        res.json({
            document_types: typesResult.rows,
            document_templates: templatesResult.rows,
            documents: docsResult.rows
        });
    } catch (error) {
        console.error('Get workflow template usage error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

module.exports = router;