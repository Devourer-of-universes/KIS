const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { query } = require('../config/database');

// =====================================================
// РЕГИСТРАЦИЯ МОБИЛЬНОГО УСТРОЙСТВА ДЛЯ PUSH
// =====================================================
router.post('/device-tokens', authMiddleware, async (req, res) => {
    try {
        const { token, platform = 'android', appVersion = null } = req.body || {};
        const cleanToken = String(token || '').trim();
        const cleanPlatform = ['android', 'ios', 'web'].includes(platform) ? platform : 'android';

        if (cleanToken.length < 20 || cleanToken.length > 4096) {
            return res.status(400).json({ error: 'Некорректный токен устройства' });
        }

        await query(
            `INSERT INTO device_tokens (user_id, platform, token, app_version, is_active, updated_at)
             VALUES ($1, $2, $3, $4, true, CURRENT_TIMESTAMP)
             ON CONFLICT (user_id, token)
             DO UPDATE SET platform = EXCLUDED.platform,
                           app_version = EXCLUDED.app_version,
                           is_active = true,
                           updated_at = CURRENT_TIMESTAMP`,
            [req.userId, cleanPlatform, cleanToken, appVersion ? String(appVersion).slice(0, 50) : null]
        );

        res.json({ success: true });
    } catch (error) {
        console.error('Register device token error:', error.message);
        res.status(500).json({ error: 'Не удалось зарегистрировать устройство' });
    }
});

// Список устройств пользователя. Полный токен никогда не возвращается.
router.get('/device-tokens', authMiddleware, async (req, res) => {
    try {
        const result = await query(
            `SELECT id, platform, token, app_version, is_active, updated_at
             FROM device_tokens WHERE user_id = $1 ORDER BY updated_at DESC`,
            [req.userId]
        );
        res.json({
            devices: result.rows.map(row => ({
                id: row.id,
                platform: row.platform,
                tokenMasked: `${String(row.token).slice(0, 8)}…${String(row.token).slice(-4)}`,
                appVersion: row.app_version,
                isActive: row.is_active,
                updatedAt: row.updated_at
            }))
        });
    } catch (error) {
        console.error('List device tokens error:', error.message);
        res.status(500).json({ error: 'Не удалось получить список устройств' });
    }
});

router.delete('/device-tokens/:token', authMiddleware, async (req, res) => {
    try {
        await query(
            `UPDATE device_tokens SET is_active = false, updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $1 AND token = $2`,
            [req.userId, req.params.token]
        );
        res.json({ success: true });
    } catch (error) {
        console.error('Remove device token error:', error.message);
        res.status(500).json({ error: 'Не удалось отключить устройство' });
    }
});

// =====================================================
// ПОЛУЧЕНИЕ УВЕДОМЛЕНИЙ
// =====================================================
router.get('/', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        const { category, unreadOnly } = req.query;
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
        const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 1000000);
        
        let sql = `
            SELECT n.*, 
                   u.surname as sender_surname, 
                   u.name as sender_name,
                   u.avatar_uri as sender_avatar
            FROM notifications n
            LEFT JOIN users u ON n.sender_id = u.id
            WHERE n.user_id = $1
              AND (n.expires_at IS NULL OR n.expires_at > CURRENT_TIMESTAMP)
        `;
        
        const params = [userId];
        let idx = 2;
        
        if (category && category !== 'all') {
            sql += ` AND n.category = $${idx++}`;
            params.push(category);
        }
        
        if (unreadOnly === 'true') {
            sql += ` AND n.is_read = false`;
        }
        
        sql += ` ORDER BY n.created_at DESC LIMIT $${idx++} OFFSET $${idx++}`;
        params.push(parseInt(limit), parseInt(offset));
        
        const result = await query(sql, params);
        
        const notifications = result.rows.map(n => ({
            ...n,
            sender_name: n.sender_surname 
                ? `${n.sender_surname} ${n.sender_name || ''}`.trim() 
                : null
        }));
        
        res.json({ notifications });
    } catch (error) {
        console.error('Get notifications error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// ПОМЕТИТЬ КАК ПРОЧИТАННОЕ (ОДНО)
// =====================================================
router.put('/:id/read', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.userId;
        
        await query(
            `UPDATE notifications SET is_read = true 
             WHERE id = $1 AND user_id = $2`,
            [id, userId]
        );
        
        res.json({ success: true });
    } catch (error) {
        console.error('Mark read error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// ПОМЕТИТЬ ВСЕ КАК ПРОЧИТАННЫЕ ← ЭТОТ МАРШРУТ НУЖНО ДОБАВИТЬ
// =====================================================
router.put('/read-all', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        
        await query(
            `UPDATE notifications SET is_read = true 
             WHERE user_id = $1 AND is_read = false`,
            [userId]
        );
        
        res.json({ success: true });
    } catch (error) {
        console.error('Mark all read error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// УДАЛЕНИЕ УВЕДОМЛЕНИЯ
// =====================================================
router.delete('/:id', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.userId;
        
        await query(
            `DELETE FROM notifications WHERE id = $1 AND user_id = $2`,
            [id, userId]
        );
        
        res.json({ success: true });
    } catch (error) {
        console.error('Delete notification error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// =====================================================
// СЧЁТЧИК НЕПРОЧИТАННЫХ
// =====================================================
router.get('/unread/count', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        
        const result = await query(
            `SELECT COUNT(*) FROM notifications 
             WHERE user_id = $1 AND is_read = false
               AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
            [userId]
        );
        
        res.json({ unreadCount: parseInt(result.rows[0].count) });
    } catch (error) {
        console.error('Get unread count error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

module.exports = router;