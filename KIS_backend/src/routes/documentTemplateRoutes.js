const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { authMiddleware } = require('../middleware/auth');
const { query } = require('../config/database');
const docxService = require('../services/docxService');
const { sanitizeTemplateData } = require('../utils/inputSafety');
const { resolvePublicUri } = require('../utils/safePaths');
const {
    TEMPLATE_SCOPE_SET,
    loadTemplateContext,
    canCreateScope,
    canViewTemplate,
    canManageTemplate,
    templateVisibilityClause,
    scopeFromAccessMode,
    accessModeFromScope,
    validateScope
} = require('../utils/templateAccess');

// =====================================================
// НАСТРОЙКА MULTER ДЛЯ .DOCX-ШАБЛОНОВ
// =====================================================

const docTemplatesDir = path.join(__dirname, '../../public/uploads/doc-templates');
if (!fs.existsSync(docTemplatesDir)) {
    fs.mkdirSync(docTemplatesDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, docTemplatesDir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const uniqueName = `${uuidv4()}${ext}`;
        cb(null, uniqueName);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (ext !== '.docx') {
            return cb(new Error('Разрешены только .docx файлы'));
        }
        cb(null, true);
    }
});

const ACCESS_MODES = new Set(['all', 'department', 'role', 'users']);

function parseIdArray(value) {
    if (!value) return [];
    const raw = Array.isArray(value) ? value : (() => {
        try { return JSON.parse(value); } catch (error) { return String(value).split(','); }
    })();
    if (!Array.isArray(raw)) return [];
    return raw
        .map(item => Number(item))
        .filter(n => Number.isInteger(n) && n > 0)
        .slice(0, 500);
}

function parseTemplateData(value) {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return sanitizeTemplateData(parsed);
}

function validateRestrictedAccess(accessMode, userIds, departmentIds, roleIds) {
    if (accessMode === 'all' || !['department', 'role', 'users'].includes(accessMode)) {
        return 'Выберите, кому доступен шаблон';
    }
    if (accessMode === 'department' && departmentIds.length === 0) {
        return 'Выберите хотя бы один отдел';
    }
    if (accessMode === 'role' && roleIds.length === 0) {
        return 'Выберите хотя бы одну роль';
    }
    if (accessMode === 'users' && userIds.length === 0) {
        return 'Выберите хотя бы одного сотрудника';
    }
    return null;
}

// Режим доступа определяет один тип получателей. Остальные списки очищаем,
// чтобы старые скрытые значения не расширяли доступ.
function normalizeRestrictedTargets(accessMode, userIds, departmentIds, roleIds) {
    if (accessMode === 'department') {
        return { userIds: [], departmentIds, roleIds: [] };
    }
    if (accessMode === 'role') {
        return { userIds: [], departmentIds: [], roleIds };
    }
    if (accessMode === 'users') {
        return { userIds, departmentIds: [], roleIds: [] };
    }
    return { userIds: [], departmentIds: [], roleIds: [] };
}

function canTargetAnyRecipient(ctx) {
    return ctx.manageAll === true || ctx.viewAll === true || ctx.createAllDocuments === true;
}

// Получатели ограниченного шаблона должны существовать. Автор без общего
// доступа к шаблонам не может раздавать шаблон чужим отделам, ролям и сотрудникам.
async function validateRestrictedTargets(ctx, userIds, departmentIds, roleIds) {
    const unique = (list) => Array.from(new Set(list.map(Number)));
    const users = unique(userIds);
    const departments = unique(departmentIds);
    const roles = unique(roleIds);
    const broad = canTargetAnyRecipient(ctx);

    if (departments.length > 0) {
        const found = await query(
            `SELECT id FROM departments WHERE id = ANY($1::int[])`,
            [departments]
        );
        if (found.rows.length !== departments.length) {
            return 'Некоторые отделы не найдены';
        }
        if (!broad && departments.some(id => ctx.departmentId == null || id !== ctx.departmentId)) {
            return 'Недостаточно прав для выбора этих отделов';
        }
    }

    if (roles.length > 0) {
        const found = await query(
            `SELECT id FROM roles WHERE id = ANY($1::int[])`,
            [roles]
        );
        if (found.rows.length !== roles.length) {
            return 'Некоторые роли не найдены';
        }
        if (!broad && roles.some(id => ctx.roleId == null || id !== ctx.roleId)) {
            return 'Недостаточно прав для выбора этих ролей';
        }
    }

    if (users.length > 0) {
        const found = await query(
            `SELECT id, department_id FROM users
             WHERE deleted_at IS NULL AND id = ANY($1::int[])`,
            [users]
        );
        if (found.rows.length !== users.length) {
            return 'Некоторые сотрудники не найдены';
        }
        if (!broad) {
            const allowed = new Set([ctx.userId]);
            if (ctx.departmentId != null) {
                found.rows.forEach(row => {
                    if (Number(row.department_id) === ctx.departmentId) allowed.add(Number(row.id));
                });
            }
            if (users.some(id => !allowed.has(id))) {
                return 'Недостаточно прав для выбора этих сотрудников';
            }
        }
    }

    return null;
}

function parsePositiveId(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

async function loadVisibleTemplate(userId, id, columns = 'dt.*', joins = '') {
    const templateId = parsePositiveId(id);
    if (!templateId) return null;
    const ctx = await loadTemplateContext(userId);
    // Поля доступа нужны для canViewTemplate даже если маршрут запрашивает только файл.
    const accessColumns = `dt.scope, dt.owner_user_id, dt.department_id, dt.created_by,
        dt.access_user_ids, dt.access_department_ids, dt.access_role_ids`;
    const result = await query(
        `SELECT ${columns}, ${accessColumns} FROM document_templates dt ${joins}
         WHERE dt.id = $1 AND dt.deleted_at IS NULL`,
        [templateId]
    );
    if (result.rows.length === 0) return null;
    if (!canViewTemplate(ctx, result.rows[0], { restricted: true })) return null;
    return { template: result.rows[0], ctx, id: templateId };
}

function resolveDocumentScope(body, existingScope = null) {
    if (body.scope !== undefined) {
        return validateScope(body.scope, '');
    }
    const fromAccessMode = scopeFromAccessMode(body.access_mode);
    if (fromAccessMode) return fromAccessMode;
    return existingScope || 'personal';
}

function resolveDocumentDepartment(ctx, body, scope, fallback = null) {
    const requested = parseIdArray(body.access_department_ids)[0] || parsePositiveId(body.department_id || body.departmentId);
    if (scope === 'department') {
        if (requested && (ctx.manageAll || requested === ctx.departmentId)) return requested;
        return ctx.departmentId || fallback;
    }
    return fallback || ctx.departmentId || null;
}

// =====================================================
// CRUD ШАБЛОНОВ ДОКУМЕНТОВ
// =====================================================

// Получение списка шаблонов (для всех авторизованных)
router.get('/document-templates', authMiddleware, async (req, res) => {
    try {
        const { 
            document_type_id, 
            search = '',
            active_only = 'true',
            limit = 50, 
            offset = 0
        } = req.query;
        
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
        const safeOffset = Math.min(Math.max(parseInt(offset, 10) || 0, 0), 1000000);
        const typeId = document_type_id ? Number(document_type_id) : null;
        if (typeId !== null && (!Number.isInteger(typeId) || typeId < 1)) {
            return res.status(400).json({ error: 'Некорректный идентификатор типа документа' });
        }
        if (String(search || '').length > 200) {
            return res.status(400).json({ error: 'Слишком длинный поисковый запрос' });
        }
        
        let sql = `
            SELECT 
                dt.id, dt.name, dt.description, dt.document_type_id,
                dt.template_file_uri, dt.template_file_name, dt.template_file_size,
                dt.access_mode, dt.usage_count, dt.version,
                dt.scope, dt.owner_user_id,
                dt.is_active, dt.created_by, dt.department_id,
                dt.created_at, dt.updated_at,
                dt.default_workflow_template_id,
                doctype.name as document_type_name,
                doctype.code as document_type_code,
                u.surname as created_by_surname,
                u.name as created_by_name,
                wt.name as default_workflow_name
            FROM document_templates dt
            LEFT JOIN document_types doctype ON dt.document_type_id = doctype.id
            LEFT JOIN users u ON dt.created_by = u.id
            LEFT JOIN workflow_templates wt ON dt.default_workflow_template_id = wt.id
            WHERE dt.deleted_at IS NULL
        `;
        
        const params = [];
        let idx = 1;
        
        if (active_only === 'true') {
            sql += ` AND dt.is_active = true`;
        }
        
        if (typeId !== null) {
            sql += ` AND dt.document_type_id = $${idx++}`;
            params.push(typeId);
        }
        
        if (search) {
            sql += ` AND (dt.name ILIKE $${idx} OR dt.description ILIKE $${idx})`;
            params.push(`%${search}%`);
            idx++;
        }

        const ctx = await loadTemplateContext(req.userId);
        const visibility = templateVisibilityClause(ctx, 'dt', idx, { restricted: true });
        sql += ` AND ${visibility.clause}`;
        params.push(...visibility.params);
        idx += visibility.params.length;

        sql += ` ORDER BY dt.updated_at DESC`;
        sql += ` LIMIT $${idx++} OFFSET $${idx++}`;
        params.push(safeLimit, safeOffset);
        
        const result = await query(sql, params);
        
        // Считаем общее количество
        let countSql = `SELECT COUNT(*) FROM document_templates WHERE deleted_at IS NULL`;
        const countParams = [];
        let countIdx = 1;
        
        if (active_only === 'true') {
            countSql += ` AND is_active = true`;
        }
        if (typeId !== null) {
            countSql += ` AND document_type_id = $${countIdx++}`;
            countParams.push(typeId);
        }
        if (search) {
            countSql += ` AND (name ILIKE $${countIdx} OR description ILIKE $${countIdx})`;
            countParams.push(`%${search}%`);
            countIdx++;
        }

        const countVisibility = templateVisibilityClause(ctx, 'document_templates', countIdx, { restricted: true });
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
        console.error('Get document templates error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Справочники для ограниченного доступа к шаблону (отделы, роли, сотрудники).
// Доступно авторам/редакторам шаблонов, в том числе делопроизводителю без панели администратора.
router.get('/document-templates/access-options', authMiddleware, async (req, res) => {
    try {
        const ctx = await loadTemplateContext(req.userId);
        if (!ctx.canCreate && !ctx.viewAll) {
            return res.status(403).json({ error: 'Недостаточно прав для настройки доступа' });
        }

        // Автор без общего доступа к шаблонам может выбирать только свой отдел,
        // свою роль и сотрудников своего отдела — то же ограничение проверяет сервер при сохранении.
        const broad = canTargetAnyRecipient(ctx);
        const departmentsPromise = broad
            ? query(`SELECT id, name, parent_department_id FROM departments ORDER BY name`)
            : query(
                `SELECT id, name, parent_department_id FROM departments
                 WHERE id = $1 ORDER BY name`,
                [ctx.departmentId]
            ).then(result => (ctx.departmentId == null ? { rows: [] } : result));
        const rolesPromise = broad
            ? query(`SELECT id, name FROM roles ORDER BY id`)
            : query(`SELECT id, name FROM roles WHERE id = $1 ORDER BY id`, [ctx.roleId])
                .then(result => (ctx.roleId == null ? { rows: [] } : result));
        const usersPromise = broad
            ? query(
                `SELECT u.id, u.username, u.surname, u.name, u.patronymic, u.email,
                        u.avatar_uri, u.status, u.department_id, u.role_id,
                        d.name AS department_name,
                        r.name AS role_name,
                        p.name AS post_name
                 FROM users u
                 LEFT JOIN departments d ON u.department_id = d.id
                 LEFT JOIN roles r ON u.role_id = r.id
                 LEFT JOIN posts p ON u.post_id = p.id
                 WHERE u.deleted_at IS NULL
                   AND u.is_super_admin = false
                 ORDER BY u.surname, u.name, u.patronymic`
            )
            : query(
                `SELECT u.id, u.username, u.surname, u.name, u.patronymic, u.email,
                        u.avatar_uri, u.status, u.department_id, u.role_id,
                        d.name AS department_name,
                        r.name AS role_name,
                        p.name AS post_name
                 FROM users u
                 LEFT JOIN departments d ON u.department_id = d.id
                 LEFT JOIN roles r ON u.role_id = r.id
                 LEFT JOIN posts p ON u.post_id = p.id
                 WHERE u.deleted_at IS NULL
                   AND u.is_super_admin = false
                   AND (u.id = $1 OR ($2::int IS NOT NULL AND u.department_id = $2))
                 ORDER BY u.surname, u.name, u.patronymic`,
                [ctx.userId, ctx.departmentId]
            );

        const [departmentsResult, rolesResult, usersResult] = await Promise.all([
            departmentsPromise,
            rolesPromise,
            usersPromise
        ]);

        res.json({
            departments: departmentsResult.rows,
            roles: rolesResult.rows,
            users: usersResult.rows,
            current_user: {
                id: ctx.userId,
                department_id: ctx.departmentId,
                role_id: ctx.roleId
            }
        });
    } catch (error) {
        console.error('Get template access options error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получение одного шаблона (с полным template_data)
router.get('/document-templates/:id', authMiddleware, async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const visible = await loadVisibleTemplate(
            req.userId,
            id,
            `dt.*,
             doctype.name as document_type_name,
             doctype.code as document_type_code,
             u.surname as created_by_surname,
             u.name as created_by_name`,
            `LEFT JOIN document_types doctype ON dt.document_type_id = doctype.id
             LEFT JOIN users u ON dt.created_by = u.id`
        );
        if (!visible) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }

        const template = visible.template;
        template.created_by_name = template.created_by_surname
            ? `${template.created_by_surname} ${template.created_by_name || ''}`.trim()
            : null;

        res.json({ template });
    } catch (error) {
        console.error('Get document template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Создание шаблона (личный — всем, общий — по правам)
router.post('/document-templates',
    authMiddleware,
    upload.single('template_file'),
    async (req, res) => {
    try {
        const {
            name,
            description,
            document_type_id,
            template_data,
            default_workflow_template_id,
            access_mode,
            access_user_ids,
            access_department_ids,
            access_role_ids
        } = req.body;

        // Валидация
        if (!name || !document_type_id) {
            return res.status(400).json({ 
                error: 'Укажите название и тип документа' 
            });
        }
        const documentTypeId = Number(document_type_id);
        if (!Number.isInteger(documentTypeId) || documentTypeId < 1) {
            return res.status(400).json({ error: 'Некорректный тип документа' });
        }

        const ctx = await loadTemplateContext(req.userId);
        const scope = resolveDocumentScope(req.body);
        if (!TEMPLATE_SCOPE_SET.has(scope) || !canCreateScope(ctx, scope)) {
            return res.status(403).json({ error: 'Недостаточно прав для создания такого шаблона' });
        }

        const departmentId = resolveDocumentDepartment(ctx, req.body, scope);
        if (scope === 'department' && !departmentId) {
            return res.status(400).json({ error: 'Для шаблона отдела нужен отдел' });
        }
        
        // Проверяем тип
        const typeCheck = await query(
            `SELECT id FROM document_types WHERE id = $1`,
            [documentTypeId]
        );
        if (typeCheck.rows.length === 0) {
            return res.status(400).json({ error: 'Тип документа не найден' });
        }
        
        // Парсим и нормализуем template_data
        let parsedTemplateData = { fields: [], placeholders: {}, settings: {}, detectedPlaceholders: [] };
        if (template_data) {
            try {
                parsedTemplateData = parseTemplateData(template_data);
            } catch (e) {
                return res.status(400).json({ error: 'Некорректный template_data' });
            }
        }

        let normalizedAccessMode;
        if (scope === 'restricted') {
            normalizedAccessMode = ACCESS_MODES.has(access_mode) ? access_mode : 'users';
        } else {
            normalizedAccessMode = accessModeFromScope(scope);
        }

        let normalizedUserIds = scope === 'personal'
            ? [ctx.userId]
            : (scope === 'restricted' ? parseIdArray(access_user_ids) : []);
        let normalizedDepartmentIds = scope === 'department'
            ? [departmentId]
            : (scope === 'restricted' ? parseIdArray(access_department_ids) : []);
        let normalizedRoleIds = scope === 'restricted' ? parseIdArray(access_role_ids) : [];

        if (scope === 'restricted') {
            const restrictedError = validateRestrictedAccess(
                normalizedAccessMode,
                normalizedUserIds,
                normalizedDepartmentIds,
                normalizedRoleIds
            );
            if (restrictedError) {
                return res.status(400).json({ error: restrictedError });
            }
            const normalizedTargets = normalizeRestrictedTargets(
                normalizedAccessMode,
                normalizedUserIds,
                normalizedDepartmentIds,
                normalizedRoleIds
            );
            normalizedUserIds = normalizedTargets.userIds;
            normalizedDepartmentIds = normalizedTargets.departmentIds;
            normalizedRoleIds = normalizedTargets.roleIds;

            const targetsError = await validateRestrictedTargets(
                ctx,
                normalizedUserIds,
                normalizedDepartmentIds,
                normalizedRoleIds
            );
            if (targetsError) {
                return res.status(400).json({ error: targetsError });
            }
        }

        // Файл шаблона
        let fileUri = null;
        let fileName = null;
        let fileSize = null;
        
        if (req.file) {
            fileUri = `/uploads/doc-templates/${req.file.filename}`;
            fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
            fileSize = req.file.size;
            
            // Валидируем .docx и извлекаем плейсхолдеры
            const filePath = req.file.path;
            const validation = await docxService.validateDocx(filePath);
            
            if (!validation.valid) {
                fs.unlinkSync(filePath);
                return res.status(400).json({ 
                    error: 'Некорректный .docx: ' + validation.error 
                });
            }
            
            try {
                const placeholders = await docxService.extractPlaceholders(filePath);
                parsedTemplateData.detectedPlaceholders = placeholders;
            } catch (e) {
                console.warn('Could not extract placeholders:', e.message);
            }
        }
        
        const result = await query(
            `INSERT INTO document_templates (
                name, description, document_type_id,
                template_file_uri, template_file_name, template_file_size,
                template_data, default_workflow_template_id,
                access_mode, access_user_ids, access_department_ids, access_role_ids,
                created_by, owner_user_id, department_id, scope
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            RETURNING *`,
            [
                name.trim(), description, documentTypeId,
                fileUri, fileName, fileSize,
                JSON.stringify(parsedTemplateData),
                default_workflow_template_id || null,
                normalizedAccessMode,
                normalizedUserIds,
                normalizedDepartmentIds,
                normalizedRoleIds,
                ctx.userId, ctx.userId, departmentId, scope
            ]
        );
        
        res.status(201).json({ template: result.rows[0] });
    } catch (error) {
        console.error('Create document template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Парсинг плейсхолдеров из .docx БЕЗ сохранения шаблона
// Используется при выборе файла в UI
router.post('/document-templates/parse-docx',
    authMiddleware,
    upload.single('template_file'),
    async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'Файл не загружен' });
        }
        
        const filePath = req.file.path;
        
        // Валидация
        const validation = await docxService.validateDocx(filePath);
        if (!validation.valid) {
            fs.unlinkSync(filePath);
            return res.status(400).json({ 
                error: 'Некорректный .docx: ' + validation.error 
            });
        }
        
        // Парсинг плейсхолдеров
        const placeholders = await docxService.extractPlaceholders(filePath);
        
        // Удаляем временный файл — он нужен только для парсинга
        // Финальный файл загрузится заново при сохранении шаблона
        fs.unlinkSync(filePath);
        
        res.json({ 
            placeholders,
            file_name: Buffer.from(req.file.originalname, 'latin1').toString('utf8')
        });
    } catch (error) {
        console.error('Parse docx error:', error);
        if (req.file && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Обновление шаблона
router.put('/document-templates/:id',
    authMiddleware,
    upload.single('template_file'),
    async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });
        const {
            name, description, document_type_id,
            template_data, default_workflow_template_id,
            access_mode, access_user_ids, access_department_ids, access_role_ids,
            is_active
        } = req.body;
        
        // Проверяем существование
        const existing = await query(
            `SELECT * FROM document_templates WHERE id = $1 AND deleted_at IS NULL`,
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
        
        if (name !== undefined) { updates.push(`name = $${idx++}`); values.push(name); }
        if (description !== undefined) { updates.push(`description = $${idx++}`); values.push(description); }
        if (document_type_id !== undefined) {
            const typeId = Number(document_type_id);
            if (!Number.isInteger(typeId) || typeId < 1) {
                return res.status(400).json({ error: 'Некорректный тип документа' });
            }
            updates.push(`document_type_id = $${idx++}`);
            values.push(typeId);
        }
        if (default_workflow_template_id !== undefined) { 
            updates.push(`default_workflow_template_id = $${idx++}`); 
            values.push(default_workflow_template_id || null); 
        }
        const scopeProvided = req.body.scope !== undefined || access_mode !== undefined;
        if (scopeProvided) {
            const nextScope = resolveDocumentScope(req.body, current.scope || 'personal');
            if (!TEMPLATE_SCOPE_SET.has(nextScope) || !canCreateScope(ctx, nextScope)) {
                return res.status(403).json({ error: 'Недостаточно прав для выбранной области шаблона' });
            }
            const departmentId = resolveDocumentDepartment(ctx, req.body, nextScope, current.department_id);
            if (nextScope === 'department' && !departmentId) {
                return res.status(400).json({ error: 'Для шаблона отдела нужен отдел' });
            }

            updates.push(`scope = $${idx++}`);
            values.push(nextScope);
            updates.push(`department_id = $${idx++}`);
            values.push(departmentId);
            const nextAccessMode = nextScope === 'restricted'
                ? (ACCESS_MODES.has(access_mode) ? access_mode : (ACCESS_MODES.has(current.access_mode) ? current.access_mode : 'users'))
                : accessModeFromScope(nextScope);
            let nextUserIds = nextScope === 'personal'
                ? [Number(current.owner_user_id || current.created_by || ctx.userId)]
                : (nextScope === 'restricted' ? parseIdArray(access_user_ids !== undefined ? access_user_ids : current.access_user_ids) : []);
            let nextDepartmentIds = nextScope === 'department'
                ? [departmentId]
                : (nextScope === 'restricted' ? parseIdArray(access_department_ids !== undefined ? access_department_ids : current.access_department_ids) : []);
            let nextRoleIds = nextScope === 'restricted'
                ? parseIdArray(access_role_ids !== undefined ? access_role_ids : current.access_role_ids)
                : [];

            if (nextScope === 'restricted') {
                const restrictedError = validateRestrictedAccess(
                    nextAccessMode,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                if (restrictedError) {
                    return res.status(400).json({ error: restrictedError });
                }
                const normalizedTargets = normalizeRestrictedTargets(
                    nextAccessMode,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                nextUserIds = normalizedTargets.userIds;
                nextDepartmentIds = normalizedTargets.departmentIds;
                nextRoleIds = normalizedTargets.roleIds;

                const targetsError = await validateRestrictedTargets(
                    ctx,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                if (targetsError) {
                    return res.status(400).json({ error: targetsError });
                }
            }

            updates.push(`access_mode = $${idx++}`);
            values.push(nextAccessMode);
            updates.push(`access_user_ids = $${idx++}`);
            values.push(nextUserIds);
            updates.push(`access_department_ids = $${idx++}`);
            values.push(nextDepartmentIds);
            updates.push(`access_role_ids = $${idx++}`);
            values.push(nextRoleIds);
        } else if (access_mode !== undefined) {
            if (!ACCESS_MODES.has(access_mode)) {
                return res.status(400).json({ error: 'Недопустимый режим доступа' });
            }
            if ((current.scope || 'personal') === 'restricted') {
                let nextUserIds = parseIdArray(access_user_ids !== undefined ? access_user_ids : current.access_user_ids);
                let nextDepartmentIds = parseIdArray(access_department_ids !== undefined ? access_department_ids : current.access_department_ids);
                let nextRoleIds = parseIdArray(access_role_ids !== undefined ? access_role_ids : current.access_role_ids);

                const restrictedError = validateRestrictedAccess(
                    access_mode,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                if (restrictedError) {
                    return res.status(400).json({ error: restrictedError });
                }
                const normalizedTargets = normalizeRestrictedTargets(
                    access_mode,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                nextUserIds = normalizedTargets.userIds;
                nextDepartmentIds = normalizedTargets.departmentIds;
                nextRoleIds = normalizedTargets.roleIds;

                const targetsError = await validateRestrictedTargets(
                    ctx,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                if (targetsError) {
                    return res.status(400).json({ error: targetsError });
                }

                updates.push(`access_mode = $${idx++}`);
                values.push(access_mode);
                updates.push(`access_user_ids = $${idx++}`);
                values.push(nextUserIds);
                updates.push(`access_department_ids = $${idx++}`);
                values.push(nextDepartmentIds);
                updates.push(`access_role_ids = $${idx++}`);
                values.push(nextRoleIds);
            } else {
                updates.push(`access_mode = $${idx++}`);
                values.push(access_mode);
            }
        }
        if (is_active !== undefined) { updates.push(`is_active = $${idx++}`); values.push(is_active === true || is_active === 'true'); }
        
        // Массивы получателей без смены области шаблона.
        // У не-restricted шаблонов списки доступа не имеют смысла — игнорируем их.
        if (!scopeProvided) {
            const currentScope = current.scope || 'personal';
            const targetsProvided = access_user_ids !== undefined
                || access_department_ids !== undefined
                || access_role_ids !== undefined;
            if (currentScope === 'restricted' && targetsProvided) {
                const currentAccessMode = ACCESS_MODES.has(current.access_mode) ? current.access_mode : 'users';
                let nextUserIds = parseIdArray(access_user_ids !== undefined ? access_user_ids : current.access_user_ids);
                let nextDepartmentIds = parseIdArray(access_department_ids !== undefined ? access_department_ids : current.access_department_ids);
                let nextRoleIds = parseIdArray(access_role_ids !== undefined ? access_role_ids : current.access_role_ids);

                const restrictedError = validateRestrictedAccess(
                    currentAccessMode,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                if (restrictedError) {
                    return res.status(400).json({ error: restrictedError });
                }
                const normalizedTargets = normalizeRestrictedTargets(
                    currentAccessMode,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                nextUserIds = normalizedTargets.userIds;
                nextDepartmentIds = normalizedTargets.departmentIds;
                nextRoleIds = normalizedTargets.roleIds;

                const targetsError = await validateRestrictedTargets(
                    ctx,
                    nextUserIds,
                    nextDepartmentIds,
                    nextRoleIds
                );
                if (targetsError) {
                    return res.status(400).json({ error: targetsError });
                }

                updates.push(`access_user_ids = $${idx++}`);
                values.push(nextUserIds);
                updates.push(`access_department_ids = $${idx++}`);
                values.push(nextDepartmentIds);
                updates.push(`access_role_ids = $${idx++}`);
                values.push(nextRoleIds);
            }
        }
        
        // template_data
        let normalizedTemplateData;
        if (template_data !== undefined) {
            try {
                normalizedTemplateData = parseTemplateData(template_data);
            } catch (e) {
                return res.status(400).json({ error: 'Некорректный template_data' });
            }
            updates.push(`template_data = $${idx++}`);
            values.push(JSON.stringify(normalizedTemplateData));
        }
        
        // Новый файл
        if (req.file) {
            // Удаляем старый
            if (existing.rows[0].template_file_uri) {
                try {
                    const oldPath = resolvePublicUri(path.join(__dirname, '../../public'), existing.rows[0].template_file_uri);
                    if (fs.existsSync(oldPath)) {
                        fs.unlinkSync(oldPath);
                    }
                } catch (e) {
                    console.warn('Пропущена удалённая запись шаблона с некорректным путём:', e.message);
                }
            }
            
            const fileUri = `/uploads/doc-templates/${req.file.filename}`;
            const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
            const fileSize = req.file.size;
            
            // Валидация
            const validation = await docxService.validateDocx(req.file.path);
            if (!validation.valid) {
                fs.unlinkSync(req.file.path);
                return res.status(400).json({ 
                    error: 'Некорректный .docx: ' + validation.error 
                });
            }
            
            updates.push(`template_file_uri = $${idx++}`);
            values.push(fileUri);
            updates.push(`template_file_name = $${idx++}`);
            values.push(fileName);
            updates.push(`template_file_size = $${idx++}`);
            values.push(fileSize);
            
            // Извлекаем плейсхолдеры
            try {
                const placeholders = await docxService.extractPlaceholders(req.file.path);
                // Обновляем template_data.detectedPlaceholders
                let tData = normalizedTemplateData || sanitizeTemplateData(existing.rows[0].template_data);
                tData.detectedPlaceholders = placeholders;
                // Заменяем template_data в updates (если ещё не добавлен)
                const tDataIdx = updates.findIndex(u => u.startsWith('template_data ='));
                if (tDataIdx !== -1) {
                    values[tDataIdx] = JSON.stringify(tData);
                } else {
                    updates.push(`template_data = $${idx++}`);
                    values.push(JSON.stringify(tData));
                }
            } catch (e) {
                console.warn('Could not extract placeholders:', e.message);
            }
        }
        
        if (updates.length === 0) {
            return res.status(400).json({ error: 'Нет данных для обновления' });
        }
        
        updates.push(`updated_at = CURRENT_TIMESTAMP`);
        updates.push(`version = version + 1`);
        values.push(id);
        
        const result = await query(
            `UPDATE document_templates SET ${updates.join(', ')} 
             WHERE id = $${idx} RETURNING *`,
            values
        );
        
        res.json({ template: result.rows[0] });
    } catch (error) {
        console.error('Update document template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Удаление шаблона (мягкое)
router.delete('/document-templates/:id',
    authMiddleware,
    async (req, res) => {
    try {
        const id = parsePositiveId(req.params.id);
        if (!id) return res.status(404).json({ error: 'Шаблон не найден' });

        const existing = await query(
            `SELECT * FROM document_templates WHERE id = $1 AND deleted_at IS NULL`,
            [id]
        );
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }
        const ctx = await loadTemplateContext(req.userId);
        if (!canManageTemplate(ctx, existing.rows[0])) {
            return res.status(403).json({ error: 'Нет прав на удаление шаблона' });
        }
        
        // Проверяем, есть ли документы по этому шаблону
        const docsCount = await query(
            `SELECT COUNT(*) FROM documents 
             WHERE template_id = $1 AND deleted_at IS NULL`,
            [id]
        );
        
        if (parseInt(docsCount.rows[0].count) > 0) {
            // Деактивируем
            await query(
                `UPDATE document_templates SET is_active = false, updated_at = CURRENT_TIMESTAMP 
                 WHERE id = $1`,
                [id]
            );
            return res.json({ 
                success: true, 
                message: 'Шаблон деактивирован (по нему есть документы)' 
            });
        }
        
        // Мягко удаляем
        await query(
            `UPDATE document_templates SET deleted_at = CURRENT_TIMESTAMP 
             WHERE id = $1`,
            [id]
        );
        
        res.json({ success: true, message: 'Шаблон удалён' });
    } catch (error) {
        console.error('Delete document template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// РАБОТА С .DOCX
// =====================================================

// Парсинг плейсхолдеров из .docx-файла шаблона
router.get('/document-templates/:id/placeholders', authMiddleware, async (req, res) => {
    try {
        const visible = await loadVisibleTemplate(req.userId, req.params.id, 'template_file_uri');
        if (!visible || !visible.template.template_file_uri) {
            return res.status(404).json({ error: 'Файл шаблона не найден' });
        }
        
        const filePath = path.join(__dirname, '../../public', visible.template.template_file_uri);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Файл шаблона не найден на диске' });
        }
        
        const placeholders = await docxService.extractPlaceholders(filePath);
        res.json({ placeholders });
    } catch (error) {
        console.error('Get placeholders error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получить HTML-превью шаблона (для редактора)
router.get('/document-templates/:id/preview', authMiddleware, async (req, res) => {
    try {
        const visible = await loadVisibleTemplate(req.userId, req.params.id, 'template_file_uri');
        if (!visible || !visible.template.template_file_uri) {
            return res.status(404).json({ error: 'Файл шаблона не найден' });
        }
        
        const filePath = path.join(__dirname, '../../public', visible.template.template_file_uri);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Файл шаблона не найден на диске' });
        }
        
        const { html, messages } = await docxService.docxToHtml(filePath);
        res.json({ html, messages });
    } catch (error) {
        console.error('Preview template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Скачать файл шаблона
router.get('/document-templates/:id/download', authMiddleware, async (req, res) => {
    try {
        const visible = await loadVisibleTemplate(req.userId, req.params.id, 'template_file_uri, template_file_name');
        if (!visible || !visible.template.template_file_uri) {
            return res.status(404).json({ error: 'Файл шаблона не найден' });
        }
        
        const filePath = path.join(__dirname, '../../public', visible.template.template_file_uri);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Файл не найден на диске' });
        }
        
        res.download(filePath, visible.template.template_file_name || 'template.docx');
    } catch (error) {
        console.error('Download template error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// =====================================================
// ВСПОМОГАТЕЛЬНАЯ ФУНКЦИЯ: сборка данных для подстановки
// (Дубликат из documentRoutes.js, потом вынесем в сервис)
// =====================================================

/**
 * Сборка данных для подстановки в .docx.
 * @param {Object} template — { template_data: { fields, placeholders } }
 * @param {Object} fieldValues — { fieldKey: value }
 * @returns {Object} { placeholderName: stringValue }
 */
async function buildPlaceholderData(template, fieldValues) {
    const templateData = template?.template_data || template || {};
    if (!templateData.placeholders) return {};
    
    const placeholders = templateData.placeholders;
    const fields = templateData.fields || [];
    
    // Карта: key -> field (чтобы знать тип поля)
    const fieldsMap = {};
    for (const f of fields) {
        if (f && f.key) fieldsMap[f.key] = f;
    }
    
    const result = {};
    
    for (const [placeholderName, sourceKey] of Object.entries(placeholders)) {
        // sourceKey = "counterparty_id" | "counterparty.name" | "signer_id.fullName" | "amount"
        const parts = sourceKey.split('.');
        const fieldKey = parts[0];
        const subfield = parts[1];
        
        const rawValue = fieldValues[fieldKey];
        const field = fieldsMap[fieldKey];
        
        if (rawValue === undefined || rawValue === null || rawValue === '') {
            result[placeholderName] = '';
            continue;
        }
        
        // Разворот по типу поля
        if (field?.type === 'counterparty') {
            const cpResult = await query(
                `SELECT name, full_name, inn, kpp, address, phone, email, 
                        contact_person, contact_position
                 FROM counterparties WHERE id = $1`,
                [rawValue]
            );
            
            if (cpResult.rows.length > 0) {
                const cp = cpResult.rows[0];
                const map = {
                    name: cp.name,
                    fullName: cp.full_name,
                    inn: cp.inn,
                    kpp: cp.kpp,
                    address: cp.address,
                    phone: cp.phone,
                    email: cp.email,
                    contactPerson: cp.contact_person,
                    contactPosition: cp.contact_position
                };
                result[placeholderName] = subfield ? (map[subfield] ?? '') : (cp.name || '');
            } else {
                result[placeholderName] = '';
            }
            continue;
        }
        
        if (field?.type === 'user') {
            const userResult = await query(
                `SELECT u.surname, u.name, u.patronymic, u.email, u.tel_num,
                        p.name as post_name, d.name as department_name
                 FROM users u
                 LEFT JOIN posts p ON u.post_id = p.id
                 LEFT JOIN departments d ON u.department_id = d.id
                 WHERE u.id = $1`,
                [rawValue]
            );
            
            if (userResult.rows.length > 0) {
                const u = userResult.rows[0];
                const fullName = `${u.surname || ''} ${u.name || ''} ${u.patronymic || ''}`.trim();
                const shortName = `${u.surname || ''} ${(u.name || '').charAt(0)}.${u.patronymic ? (u.patronymic.charAt(0) + '.') : ''}`.trim();
                const map = {
                    fullName: fullName,
                    shortName: shortName,
                    surname: u.surname,
                    name: u.name,
                    patronymic: u.patronymic,
                    email: u.email,
                    phone: u.tel_num,
                    post: u.post_name,
                    department: u.department_name
                };
                result[placeholderName] = subfield ? (map[subfield] ?? '') : fullName;
            } else {
                result[placeholderName] = '';
            }
            continue;
        }
        
        // Дата
        if (field?.type === 'date' && rawValue) {
            try {
                const d = new Date(rawValue);
                result[placeholderName] = d.toLocaleDateString('ru-RU');
            } catch (e) {
                result[placeholderName] = String(rawValue);
            }
            continue;
        }
        
        // Простое значение
        if (typeof rawValue === 'object') {
            result[placeholderName] = JSON.stringify(rawValue);
        } else if (typeof rawValue === 'boolean') {
            result[placeholderName] = rawValue ? 'Да' : 'Нет';
        } else {
            result[placeholderName] = String(rawValue);
        }
    }
    
    return result;
}
// =====================================================
// ПРЕДПРОСМОТР ШАБЛОНА С ДАННЫМИ (live-preview)
// =====================================================

/**
 * POST /api/document-templates/:id/preview-with-data
 * Body: { field_values: {...} }
 * Возвращает: { html }
 * 
 * Генерирует временный .docx с подстановкой, конвертит в HTML, удаляет временный файл.
 */
router.post('/document-templates/:id/preview-with-data',
    authMiddleware,
    async (req, res) => {
    try {
        const { field_values = {} } = req.body;
        
        // Получаем только доступный пользователю шаблон
        const visible = await loadVisibleTemplate(
            req.userId,
            req.params.id,
            'id, name, template_file_uri, template_data'
        );
        if (!visible) {
            return res.status(404).json({ error: 'Шаблон не найден' });
        }
        
        const template = visible.template;
        
        if (!template.template_file_uri) {
            return res.status(400).json({ 
                error: 'У шаблона нет .docx-файла',
                html: null
            });
        }
        
        const templatePath = path.join(
            __dirname, '../../public',
            template.template_file_uri
        );
        
        if (!fs.existsSync(templatePath)) {
            return res.status(404).json({ 
                error: 'Файл шаблона не найден на диске',
                html: null
            });
        }
        
        // Собираем данные для подстановки
        // Используем ту же логику, что и в documentRoutes.js → buildPlaceholderData
        const placeholderData = await buildPlaceholderDataFromTemplate(
            template.template_data,
            field_values
        );
        
        // Генерируем во временный файл
        const tempFilename = `preview_${uuidv4()}.docx`;
        const tempPath = path.join(
            __dirname, '../../public/uploads/doc-templates',
            tempFilename
        );
        
        // Директория для временных файлов должна существовать
        const tempDir = path.dirname(tempPath);
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }
        
        await docxService.generateDocx(templatePath, placeholderData, tempPath);
        
        // Конвертируем в HTML
        let html = '';
        try {
            const convResult = await docxService.docxToHtml(tempPath);
            html = convResult.html || '';
        } finally {
            // Удаляем временный файл
            setTimeout(() => {
                if (fs.existsSync(tempPath)) {
                    try { fs.unlinkSync(tempPath); } catch (e) {}
                }
            }, 2000);
        }
        
        res.json({ html });
        
    } catch (error) {
        console.error('Preview template with data error:', error);
        res.status(500).json({ 
            error: 'Внутренняя ошибка сервера',
            html: null
        });
    }
});
module.exports = router;