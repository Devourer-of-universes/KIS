const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { query } = require('../config/database');

function getToken(req) {
    return req.header('Authorization')?.replace(/^Bearer\s+/i, '') || null;
}

// Сессия живёт 1 час без активности и продлевается только осмысленными запросами.
// Фоновые опросы (счётчики) не должны удерживать сессию открытой.
const SESSION_IDLE_PATHS = [
    /^\/api\/chats\/unread\/?$/,
    /^\/api\/notifications\/unread\/count\/?$/,
    /^\/api\/health\/?$/
];

function shouldExtendSession(req) {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    return !SESSION_IDLE_PATHS.some(pattern => pattern.test(path));
}

const SESSION_IS_ACTIVE_SQL = `is_active = true
    AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
    AND (last_activity IS NULL OR last_activity > CURRENT_TIMESTAMP - INTERVAL '1 hour')`;

// Сессия считается истёкшей, если она ещё помечена активной,
// но срок действия или окно бездействия уже прошли.
const SESSION_IS_EXPIRED_SQL = `is_active = true AND (
    (expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP)
    OR (last_activity IS NOT NULL AND last_activity <= CURRENT_TIMESTAMP - INTERVAL '1 hour')
)`;

// Переводит просроченные сессии пользователя в историю входов.
async function closeExpiredSessions(userId) {
    const result = await query(
        `UPDATE sessions
         SET is_active = false, is_current = false
         WHERE user_id = $1 AND ${SESSION_IS_EXPIRED_SQL}
         RETURNING id, token`,
        [userId]
    );
    return result.rows;
}

// Проверка JWT токена + активной сессии
const authMiddleware = async (req, res, next) => {
    try {
        const token = getToken(req);

        if (!token) {
            return res.status(401).json({ error: 'Нет токена авторизации' });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Сессия должна существовать, быть активной и не истёкшей.
        const session = await query(
            `SELECT 1 FROM sessions
             WHERE token = $1 AND user_id = $2 AND ${SESSION_IS_ACTIVE_SQL}`,
            [token, decoded.id]
        );

        if (session.rows.length === 0) {
            return res.status(401).json({ error: 'Сессия не активна или истекла' });
        }

        // Получаем полную информацию о пользователе
        const result = await query(
            `SELECT id, username, surname, name, patronymic, email, role_id, status, is_super_admin
             FROM users WHERE id = $1 AND deleted_at IS NULL`,
            [decoded.id]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Пользователь не найден' });
        }

        const user = result.rows[0];

        if (user.status !== 'active') {
            return res.status(403).json({ error: 'Учетная запись заблокирована' });
        }

        // Права роли нужны маршрутам документооборота для проверки доступа.
        const permResult = await query(
            `SELECT permissions FROM roles WHERE id = $1`,
            [user.role_id]
        );
        const permissions = permResult.rows[0]?.permissions || {};
        user.permissions = permissions;
        req.documentsPermissions = permissions.documents || {};

        req.user = user;
        req.userId = user.id;
        req.sessionToken = token;

        // Скользящая сессия: активность продлевает её ещё на час.
        if (shouldExtendSession(req)) {
            await query(
                `UPDATE sessions
                 SET last_activity = CURRENT_TIMESTAMP,
                     expires_at = CURRENT_TIMESTAMP + INTERVAL '1 hour'
                 WHERE token = $1 AND is_active = true`,
                [token]
            );
        }

        // Обновляем время последней активности
        await User.updateLastSeen(user.id);

        next();
    } catch (error) {
        console.error('Auth error:', error);
        if (error.name === 'JsonWebTokenError') {
            return res.status(401).json({ error: 'Неверный токен' });
        }
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({ error: 'Токен истек' });
        }
        res.status(401).json({ error: 'Ошибка авторизации' });
    }
};

// Только role_id = 1 (старая модель)
const adminMiddleware = async (req, res, next) => {
    try {
        const result = await query(`SELECT role_id FROM users WHERE id = $1`, [req.userId]);
        if (result.rows.length === 0 || result.rows[0].role_id !== 1) {
            return res.status(403).json({ error: 'Доступ запрещён. Требуются права администратора.' });
        }
        next();
    } catch (error) {
        console.error('Admin check error:', error);
        res.status(500).json({ error: 'Ошибка проверки прав' });
    }
};

// Только настоящий супер-админ
const superAdminMiddleware = async (req, res, next) => {
    if (req.user?.is_super_admin !== true) {
        return res.status(403).json({ error: 'Доступ только для супер-администратора' });
    }
    next();
};

// Базовый доступ к /api/admin: личные маршруты и свои права — исключение
const PERSONAL_ADMIN_PATHS = new Set([
    '/users/change-password',
    '/my-department',
    '/my-department/stats'
]);
const OWN_ROLE_PERMISSIONS = /^\/roles\/(\d+)\/permissions$/;

const requireAdminApi = async (req, res, next) => {
    try {
        const routePath = req.path || '';

        if (PERSONAL_ADMIN_PATHS.has(routePath)) return next();

        const ownPermissions = routePath.match(OWN_ROLE_PERMISSIONS);
        if (ownPermissions && Number(ownPermissions[1]) === Number(req.user.role_id)) {
            return next();
        }

        if (req.user.is_super_admin === true || req.user.role_id === 1) {
            return next();
        }

        const result = await query(
            `SELECT r.permissions FROM users u
             JOIN roles r ON u.role_id = r.id WHERE u.id = $1`,
            [req.userId]
        );

        const permissions = result.rows[0]?.permissions || {};
        const ap = permissions.admin_panel;
        const hasPanel = permissions.all === true || ap === true || ap === 'all' ||
            (ap && typeof ap === 'object' && (ap.access === true || ap.access === 'all'));

        if (!hasPanel) {
            return res.status(403).json({ error: 'Доступ к панели администратора запрещён' });
        }
        next();
    } catch (error) {
        console.error('Admin API access error:', error);
        res.status(500).json({ error: 'Ошибка проверки прав' });
    }
};

// Опциональная аутентификация
const optionalAuthMiddleware = async (req, res, next) => {
    try {
        const token = getToken(req);
        if (token) {
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            const session = await query(
                `SELECT 1 FROM sessions
                 WHERE token = $1 AND user_id = $2 AND ${SESSION_IS_ACTIVE_SQL}`,
                [token, decoded.id]
            );
            if (session.rows.length > 0) {
                const user = await User.findById(decoded.id);
                if (user && user.status === 'active') {
                    req.user = user;
                    req.userId = user.id;
                }
            }
        }
        next();
    } catch (error) {
        next();
    }
};

// Проверка, что пользователь не супер-админ при редактировании
const notSuperAdminMiddleware = async (req, res, next) => {
    try {
        const targetId = req.params.id;
        const targetUser = await query(`SELECT is_super_admin FROM users WHERE id = $1`, [targetId]);
        if (targetUser.rows.length > 0 && targetUser.rows[0].is_super_admin) {
            return res.status(403).json({ error: 'Действие запрещено для супер-администратора' });
        }
        next();
    } catch (error) {
        console.error('Not-super-admin check error:', error);
        res.status(500).json({ error: 'Ошибка проверки прав' });
    }
};

module.exports = {
    authMiddleware,
    adminMiddleware,
    superAdminMiddleware,
    requireAdminApi,
    optionalAuthMiddleware,
    notSuperAdminMiddleware,
    closeExpiredSessions
};
