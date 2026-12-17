const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { query } = require('../config/database');
const { hideSuperAdminSql, isSuperAdminRequester, isSuperAdminId } = require('../utils/userVisibility');

// Получение списка пользователей
const getUsers = async (req, res) => {
    try {
        const result = await query(
            `SELECT u.id, u.username, u.surname, u.name, u.patronymic, u.email, u.avatar_uri, u.status
             FROM users u
             WHERE u.deleted_at IS NULL AND u.id != $1${hideSuperAdminSql('u', req)}
             ORDER BY u.surname, u.name`,
            [req.userId]
        );
        res.json({ users: result.rows });
    } catch (error) {
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Получение пользователя по ID (данные для модалки профиля)
const getUserById = async (req, res) => {
    try {
        const result = await query(
            `SELECT u.id, u.username, u.surname, u.name, u.patronymic, u.email, u.avatar_uri, u.status,
                    u.tel_num, u.birthday, u.start_date,
                    r.name as role_name, r.id as role_id,
                    p.name as post_name,
                    d.name as department_name
             FROM users u
             LEFT JOIN roles r ON r.id = u.role_id
             LEFT JOIN posts p ON p.id = u.post_id
             LEFT JOIN departments d ON d.id = u.department_id
             WHERE u.id = $1 AND u.deleted_at IS NULL
               AND (u.is_super_admin = false OR u.id = $2)`,
            [req.params.id, req.userId]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Пользователь не найден' });
        }
        res.json({ user: result.rows[0] });
    } catch (error) {
        console.error('Get user by id error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Получение контактов
const getContacts = async (req, res) => {
    try {
        const result = await query(
            `SELECT u.id, u.username, u.surname, u.name, u.avatar_uri
             FROM contacts c
             JOIN users u ON c.contact_id = u.id
             WHERE c.user_id = $1 AND u.deleted_at IS NULL${hideSuperAdminSql('u', req)}`,
            [req.userId]
        );
        res.json({ contacts: result.rows });
    } catch (error) {
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Добавление в контакты
const addContact = async (req, res) => {
    try {
        // Системный администратор невидим: добавить его в контакты нельзя.
        if (Number(req.params.id) !== Number(req.userId) &&
            !isSuperAdminRequester(req) &&
            await isSuperAdminId(req.params.id)) {
            return res.status(404).json({ error: 'Пользователь не найден' });
        }
        await query(
            `INSERT INTO contacts (user_id, contact_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [req.userId, req.params.id]
        );
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Удаление из контактов
const removeContact = async (req, res) => {
    try {
        await query(`DELETE FROM contacts WHERE user_id = $1 AND contact_id = $2`, [req.userId, req.params.id]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};
// ========== НАСТРОЙКИ УВЕДОМЛЕНИЙ ==========

// Получение настроек уведомлений
router.get('/notification-settings', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        
        const result = await query(
            `SELECT setting_key, setting_value FROM notification_settings WHERE user_id = $1`,
            [userId]
        );
        
        const settings = {};
        for (const row of result.rows) {
            settings[row.setting_key] = row.setting_value;
        }
        
        res.json({ settings });
    } catch (error) {
        console.error('Get notification settings error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Сохранение настроек уведомлений
router.put('/notification-settings', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        const { settings } = req.body;
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
            return res.status(400).json({ error: 'Некорректные настройки' });
        }

        const allowed = new Set([
            'new_tasks', 'doc_status_change', 'deadline_reminder',
            'internal_notifications', 'email_notifications'
        ]);
        const entries = Object.entries(settings);
        if (!entries.length || entries.length > 20 || entries.some(([key, value]) =>
            !allowed.has(key) || typeof value !== 'boolean'
        )) {
            return res.status(400).json({ error: 'Недопустимые настройки уведомлений' });
        }

        for (const [key, value] of entries) {
            await query(
                `INSERT INTO notification_settings (user_id, setting_key, setting_value)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (user_id, setting_key)
                 DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
                [userId, key, String(value)]
            );
        }
        
        res.json({ success: true });
    } catch (error) {
        console.error('Save notification settings error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
router.use(authMiddleware);
router.get('/', getUsers);
router.get('/contacts', getContacts);
router.get('/:id', getUserById);
router.post('/contacts/:id', addContact);
router.delete('/contacts/:id', removeContact);

module.exports = router;