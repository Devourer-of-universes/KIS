// =====================================================
// ОБЩИЕ ПРАВИЛА ДОСТУПА К ШАБЛОНАМ
// personal | department | all | restricted
// =====================================================

const { query } = require('../config/database');

const TEMPLATE_SCOPES = Object.freeze(['personal', 'department', 'all', 'restricted']);
const TEMPLATE_SCOPE_SET = new Set(TEMPLATE_SCOPES);

function isTruthy(value) {
    return value === true || value === 'all' || value === 'true';
}

function normalizeAccessMode(value) {
    const mode = String(value || '').toLowerCase();
    return ['all', 'department', 'role', 'users'].includes(mode) ? mode : null;
}

function scopeFromAccessMode(value) {
    const mode = normalizeAccessMode(value);
    if (mode === 'all') return 'all';
    if (mode === 'department') return 'department';
    if (mode === 'role' || mode === 'users') return 'restricted';
    return null;
}

function accessModeFromScope(scope) {
    if (scope === 'all') return 'all';
    if (scope === 'department') return 'department';
    return 'users';
}

async function loadTemplateContext(userId) {
    const result = await query(
        `SELECT u.id, u.department_id, u.role_id, u.is_super_admin,
                r.name AS role_name, r.permissions
         FROM users u
         LEFT JOIN roles r ON u.role_id = r.id
         WHERE u.id = $1 AND u.deleted_at IS NULL`,
        [userId]
    );

    if (result.rows.length === 0) {
        const error = new Error('Пользователь не найден');
        error.statusCode = 401;
        throw error;
    }

    const row = result.rows[0];
    const permissions = (row.permissions && typeof row.permissions === 'object') ? row.permissions : {};
    const templatePerms = (permissions.templates && typeof permissions.templates === 'object')
        ? permissions.templates
        : {};
    const documentPerms = (permissions.documents && typeof permissions.documents === 'object')
        ? permissions.documents
        : {};

    const isAdmin = row.is_super_admin === true || Number(row.role_id) === 1 || row.role_name === 'admin';
    const manageAll = isAdmin || isTruthy(permissions.all) || isTruthy(templatePerms.manage_all);
    const viewAll = manageAll || isTruthy(templatePerms.view_all);

    // Документы и процессы: общие шаблоны по умолчанию может создавать делопроизводитель.
    // create_all оставлен как legacy-алиас для уже выданных прав.
    const createAllDocuments = manageAll || isTruthy(templatePerms.create_all_documents) ||
        isTruthy(templatePerms.create_all);
    // Задачи: общие шаблоны создаёт только тот, кому выдали отдельное право (базово — админ).
    const createAllTasks = manageAll || isTruthy(templatePerms.create_all_tasks);

    const createDepartmentDocuments = createAllDocuments || isTruthy(templatePerms.create_department) ||
        isTruthy(documentPerms.manage_templates);
    const createDepartmentTasks = createAllTasks || isTruthy(templatePerms.create_department);

    const canCreate = manageAll || isTruthy(templatePerms.create) || isTruthy(templatePerms.edit) ||
        isTruthy(templatePerms.view) || isTruthy(documentPerms.manage_templates);

    return {
        userId: Number(row.id),
        departmentId: row.department_id != null ? Number(row.department_id) : null,
        roleId: row.role_id != null ? Number(row.role_id) : null,
        isAdmin,
        permissions,
        templatePerms,
        documentPerms,
        manageAll,
        viewAll,
        createAll: createAllDocuments,
        createAllDocuments,
        createAllTasks,
        createDepartment: createDepartmentDocuments,
        createDepartmentDocuments,
        createDepartmentTasks,
        canCreate
    };
}

function canCreateScope(ctx, scope, family = 'documents') {
    if (!TEMPLATE_SCOPE_SET.has(scope)) return false;
    // Личный и ограниченный шаблоны не расширяют доступ: их создаёт сам автор,
    // а круг получателей задаётся явно.
    if (scope === 'personal' || scope === 'restricted') return true;
    const forTasks = family === 'tasks';
    if (scope === 'department') {
        return forTasks ? ctx.createDepartmentTasks : ctx.createDepartmentDocuments;
    }
    return forTasks ? ctx.createAllTasks : ctx.createAllDocuments;
}

function canViewTemplate(ctx, template, options = {}) {
    if (!template) return false;
    if (ctx.viewAll) return true;

    const scope = template.scope || 'all';
    const ownerId = Number(
        template.owner_user_id != null ? template.owner_user_id
            : (template.created_by != null ? template.created_by : template.user_id)
    );
    if (scope === 'personal' && ownerId === ctx.userId) return true;
    if (scope === 'restricted' && ownerId === ctx.userId) return true;
    if (scope === 'all') return true;

    if (scope === 'department') {
        const departmentId = Number(template.department_id);
        if (ctx.departmentId != null && departmentId === ctx.departmentId) return true;
        // Обратная совместимость со старыми общими шаблонами задач.
        if (template.is_shared === true && departmentId === ctx.departmentId) return true;
    }

    if (scope === 'restricted' || options.restricted) {
        const userIds = Array.isArray(template.access_user_ids) ? template.access_user_ids.map(Number) : [];
        const departmentIds = Array.isArray(template.access_department_ids) ? template.access_department_ids.map(Number) : [];
        const roleIds = Array.isArray(template.access_role_ids) ? template.access_role_ids.map(Number) : [];
        if (userIds.includes(ctx.userId)) return true;
        if (ctx.departmentId != null && departmentIds.includes(ctx.departmentId)) return true;
        if (ctx.roleId != null && roleIds.includes(ctx.roleId)) return true;
    }

    return false;
}

function canManageTemplate(ctx, template, family = 'documents') {
    if (!template) return false;
    if (ctx.manageAll) return true;

    const ownerId = Number(
        template.owner_user_id != null ? template.owner_user_id
            : (template.created_by != null ? template.created_by : template.user_id)
    );
    if (ownerId === ctx.userId) return true;

    if (template.scope === 'department') {
        const canDepartment = family === 'tasks'
            ? ctx.createDepartmentTasks
            : ctx.createDepartmentDocuments;
        const departmentId = Number(template.department_id);
        if (canDepartment && ctx.departmentId != null && departmentId === ctx.departmentId) return true;
    }

    return false;
}

/**
 * SQL-условие видимости шаблонов.
 * @param {object} ctx — результат loadTemplateContext()
 * @param {string} alias — псевдоним таблицы в запросе
 * @param {number} startIndex — следующий номер параметра ($n)
 * @param {object} options — { restricted: boolean, includeLegacy: boolean }
 * @returns {{ clause: string, params: any[] }}
 */
function templateVisibilityClause(ctx, alias, startIndex, options = {}) {
    if (ctx.viewAll) return { clause: 'TRUE', params: [] };

    const params = [];
    const parts = [`${alias}.scope = 'all'`];

    params.push(ctx.userId);
    let n = startIndex + params.length - 1;
    const ownerExpr = options.includeLegacy
        ? `COALESCE(${alias}.owner_user_id, ${alias}.created_by, ${alias}.user_id)`
        : `COALESCE(${alias}.owner_user_id, ${alias}.created_by)`;
    parts.push(`(${alias}.scope = 'personal' AND ${ownerExpr} = $${n})`);

    if (ctx.departmentId != null) {
        params.push(ctx.departmentId);
        n = startIndex + params.length - 1;
        let departmentPart = `(${alias}.scope = 'department' AND ${alias}.department_id = $${n})`;
        if (options.includeLegacy) {
            departmentPart = `(${departmentPart} OR (${alias}.is_shared = true AND ${alias}.department_id = $${n}))`;
        }
        parts.push(departmentPart);
    }

    if (options.restricted) {
        // Автор ограниченного шаблона всегда видит свой шаблон,
        // даже если получатели заданы другим отделом или ролью.
        parts.push(`(${alias}.scope = 'restricted' AND ${ownerExpr} = $${startIndex})`);

        params.push(ctx.userId);
        n = startIndex + params.length - 1;
        parts.push(`(${alias}.scope = 'restricted' AND ${alias}.access_user_ids @> ARRAY[$${n}]::integer[])`);

        if (ctx.departmentId != null) {
            params.push(ctx.departmentId);
            n = startIndex + params.length - 1;
            parts.push(`(${alias}.scope = 'restricted' AND ${alias}.access_department_ids @> ARRAY[$${n}]::integer[])`);
        }
        if (ctx.roleId != null) {
            params.push(ctx.roleId);
            n = startIndex + params.length - 1;
            parts.push(`(${alias}.scope = 'restricted' AND ${alias}.access_role_ids @> ARRAY[$${n}]::integer[])`);
        }
    }

    return { clause: `(${parts.join(' OR ')})`, params };
}

function validateScope(scope, fallback = 'personal') {
    const value = String(scope || '').trim().toLowerCase();
    if (TEMPLATE_SCOPE_SET.has(value)) return value;
    return fallback;
}

module.exports = {
    TEMPLATE_SCOPES,
    TEMPLATE_SCOPE_SET,
    scopeFromAccessMode,
    accessModeFromScope,
    loadTemplateContext,
    canCreateScope,
    canViewTemplate,
    canManageTemplate,
    templateVisibilityClause,
    validateScope
};
