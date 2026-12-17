const { query } = require('../config/database');

const LEVEL_RANK = { view: 1, edit: 2, full: 3 };

/**
 * Проверка доступа пользователя к документу.
 * Возвращает: 'full' | 'edit' | 'view' | null (нет доступа)
 */
async function getUserAccessLevel(documentId, userId, isSuperAdmin = false, permissions = {}) {
    if (isSuperAdmin) return 'full';

    const docResult = await query(
        `SELECT created_by FROM documents WHERE id = $1 AND deleted_at IS NULL`,
        [documentId]
    );

    if (docResult.rows.length === 0) return null;

    if (docResult.rows[0].created_by === userId) return 'full';

    const userResult = await query(
        `SELECT access_level FROM document_access
         WHERE document_id = $1 AND user_id = $2
         ORDER BY CASE access_level WHEN 'full' THEN 3 WHEN 'edit' THEN 2 WHEN 'view' THEN 1 ELSE 0 END DESC
         LIMIT 1`,
        [documentId, userId]
    );
    if (userResult.rows.length > 0) return userResult.rows[0].access_level;

    const userDept = await query(
        `SELECT department_id FROM users WHERE id = $1`,
        [userId]
    );
    if (userDept.rows.length > 0 && userDept.rows[0].department_id) {
        const deptResult = await query(
            `SELECT access_level FROM document_access
             WHERE document_id = $1 AND department_id = $2
             ORDER BY CASE access_level WHEN 'full' THEN 3 WHEN 'edit' THEN 2 WHEN 'view' THEN 1 ELSE 0 END DESC
             LIMIT 1`,
            [documentId, userDept.rows[0].department_id]
        );
        if (deptResult.rows.length > 0) return deptResult.rows[0].access_level;
    }

    const routeResult = await query(
        `SELECT route_data FROM document_routes WHERE document_id = $1 ORDER BY id DESC LIMIT 1`,
        [documentId]
    );
    if (routeResult.rows.length > 0) {
        const steps = routeResult.rows[0].route_data?.steps || [];
        if (steps.some(s => s.user_id === userId)) return 'view';
    }

    if (permissions.view === 'all') return 'view';

    return null;
}

async function loadDocumentsPermissions(userId) {
    const result = await query(
        `SELECT r.permissions FROM users u
         JOIN roles r ON u.role_id = r.id
         WHERE u.id = $1`,
        [userId]
    );
    const permissions = result.rows[0]?.permissions || {};
    return permissions.documents || {};
}

/**
 * Middleware: требует доступ к документу из req.params.id / req.params.docId.
 */
function requireDocumentAccess(requiredLevel = 'view') {
    return async (req, res, next) => {
        try {
            const documentId = Number(req.params.id || req.params.docId);
            if (!Number.isInteger(documentId) || documentId <= 0) {
                return res.status(400).json({ error: 'Некорректный ID документа' });
            }

            if (!req.documentsPermissions) {
                req.documentsPermissions = await loadDocumentsPermissions(req.userId);
            }

            const level = await getUserAccessLevel(
                documentId,
                req.userId,
                req.user?.is_super_admin,
                req.documentsPermissions
            );

            if (!level || (LEVEL_RANK[level] || 0) < (LEVEL_RANK[requiredLevel] || 1)) {
                return res.status(403).json({ error: 'Нет доступа к документу' });
            }

            req.documentAccessLevel = level;
            next();
        } catch (error) {
            console.error('Document access error:', error);
            res.status(500).json({ error: 'Ошибка проверки доступа' });
        }
    };
}

module.exports = { getUserAccessLevel, loadDocumentsPermissions, requireDocumentAccess, LEVEL_RANK };
