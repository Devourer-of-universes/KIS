const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query } = require('../config/database');
const { authMiddleware, closeExpiredSessions } = require('../middleware/auth');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const useragent = require('useragent');
const crypto = require('crypto');
const { writeAuditLog } = require('../middleware/audit');
const { validateBirthday, validateEmail, validatePhone, handleValidation } = require('../utils/validation');

const SESSION_IDLE_TTL_MS = 60 * 60 * 1000;
const JWT_TTL = process.env.JWT_TOKEN_TTL || '30d';

function issueToken(user) {
    return jwt.sign(
        { id: user.id, username: user.username, email: user.email, jti: crypto.randomUUID() },
        process.env.JWT_SECRET,
        { expiresIn: JWT_TTL }
    );
}

// Регистрация
router.post('/register', async (req, res) => {
    console.log('📝 Register request');

    // Публичная регистрация по умолчанию закрыта — пользователей создаёт администратор.
    if (process.env.ALLOW_PUBLIC_REGISTRATION !== 'true') {
        return res.status(403).json({ error: 'Регистрация доступна только через администратора' });
    }

    try {
        const { username, surname, name, patronymic, birthday, postId, departmentId, email, telNum, password } = req.body;

        // Проверяем, что body существует
        if (!req.body || Object.keys(req.body).length === 0) {
            return res.status(400).json({ error: 'Body is empty. Make sure Content-Type: application/json' });
        }

        // Проверка обязательных полей
        if (!username) return res.status(400).json({ error: 'username required' });
        if (!surname) return res.status(400).json({ error: 'surname required' });
        if (!name) return res.status(400).json({ error: 'name required' });
        if (!birthday) return res.status(400).json({ error: 'birthday required' });
        // if (!postId) return res.status(400).json({ error: 'postId required' });
        // if (!departmentId) return res.status(400).json({ error: 'departmentId required' });
        if (!email) return res.status(400).json({ error: 'email required' });
        if (!telNum) return res.status(400).json({ error: 'telNum required' });
        if (!password) return res.status(400).json({ error: 'password required' });
        if (String(password).length < 6 || String(password).length > 128) {
            return res.status(400).json({ error: 'Пароль должен быть от 6 до 128 символов' });
        }
        const birthdayNormalized = validateBirthday(birthday, { required: true });
        const emailNormalized = validateEmail(email, { required: true });
        const phoneNormalized = validatePhone(telNum, { required: true });

        // Проверка существования
        const existingEmail = await query('SELECT id FROM users WHERE email = $1', [emailNormalized]);
        if (existingEmail.rows.length > 0) {
            return res.status(400).json({ error: 'Email already exists' });
        }

        const existingUsername = await query('SELECT id FROM users WHERE username = $1', [username]);
        if (existingUsername.rows.length > 0) {
            return res.status(400).json({ error: 'Username already exists' });
        }

        // Хэшируем пароль
        const salt = await bcrypt.genSalt(10);
        const passwordHash = await bcrypt.hash(password, salt);

        // Создаем пользователя
        const result = await query(
            `INSERT INTO users (username, surname, name, patronymic, birthday, post_id, department_id, email, tel_num, password_hash, role_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 2)
             RETURNING id, username, surname, name, email`,
            [String(username).trim(), String(surname).trim(), String(name).trim(), patronymic || null, birthdayNormalized, postId || null, departmentId || null, emailNormalized, phoneNormalized, passwordHash]
        );

        const user = result.rows[0];

        // Генерируем токен и сессию
        const token = issueToken(user);
        await query(
            `INSERT INTO sessions (user_id, token, is_current, is_active, started_at, expires_at)
             VALUES ($1, $2, true, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + ($3 || ' milliseconds')::interval)`,
            [user.id, token, String(SESSION_IDLE_TTL_MS)]
        );

        req.audit = {
            userId: user.id,
            action: 'REGISTER',
            entityType: 'users',
            entityId: user.id,
            newData: { username: user.username, email: user.email }
        };

        res.status(201).json({ success: true, user, token });

    } catch (error) {
        if (error.name === 'ValidationError') return handleValidation(error, res);
        if (error.code === '23505') {
            return res.status(400).json({ error: 'Email, телефон или имя пользователя уже используется' });
        }
        console.error('Registration error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Логин
router.post('/login', async (req, res) => {
    console.log('🔐 Login request');
    
    try {
        const { emailOrUsername, password } = req.body;

        if (!emailOrUsername || !password) {
            return res.status(400).json({ error: 'Укажите логин и пароль' });
        }

        const loginValue = String(emailOrUsername).trim();

        // Ищем пользователя: логин, email или телефон из профиля.
        let user = await query(`SELECT * FROM users WHERE email = $1 AND deleted_at IS NULL`, [loginValue]);
        if (user.rows.length === 0) {
            user = await query(`SELECT * FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL`, [loginValue]);
        }
        if (user.rows.length === 0) {
            const digitsOnly = loginValue.replace(/[^0-9+]/g, '');
            if (/^\+?[0-9]{10,15}$/.test(digitsOnly)) {
                user = await query(
                    `SELECT * FROM users
                     WHERE deleted_at IS NULL
                       AND regexp_replace(tel_num, '[^0-9+]', '', 'g') = $1
                     LIMIT 1`,
                    [digitsOnly]
                );
            }
        }

        if (user.rows.length === 0) {
            return res.status(401).json({ error: 'Неверный логин или пароль' });
        }

        const foundUser = user.rows[0];

        // Проверка статуса
        if (foundUser.status === 'blocked') {
            return res.status(403).json({ error: 'Учетная запись заблокирована' });
        }

        if (foundUser.status !== 'active') {
            return res.status(403).json({ error: 'Учетная запись неактивна' });
        }

        // Проверяем пароль
        const isValid = await bcrypt.compare(password, foundUser.password_hash);
        if (!isValid) {
            try {
                await writeAuditLog({
                    audit: {
                        userId: foundUser.id,
                        action: 'FAILED LOGIN',
                        entityType: 'auth',
                        newData: { login: emailOrUsername }
                    },
                    userId: foundUser.id,
                    method: 'POST',
                    originalUrl: '/api/auth/login',
                    body: {},
                    ip: req.ip,
                    headers: req.headers
                });
            } catch (auditError) {
                console.error('Failed-login audit error:', auditError.message);
            }
            return res.status(401).json({ error: 'Неверный логин или пароль' });
        }

        // Генерируем токен с уникальным jti (исключает коллизии при двух логинах в одну секунду)
        const token = issueToken(foundUser);

        // Получаем информацию об устройстве и браузере
        const userAgent = (req.headers['user-agent'] || '').slice(0, 500);
        const deviceInfo = getDeviceInfo(userAgent);
        const location = await getLocationByIp(req.ip || 'unknown');

        // Просроченные сессии больше не считаются активными.
        const expiredSessions = await closeExpiredSessions(foundUser.id);
        expiredSessions.forEach(session => {
            req.app.locals.closeUserSockets?.(foundUser.id, 1008, 'Сессия истекла', session.token);
        });

        // Повторный вход из того же браузера заменяет предыдущую сессию,
        // иначе старый токен оставался бы «активным» до истечения TTL.
        await query(
            `UPDATE sessions
             SET is_active = false, is_current = false
             WHERE user_id = $1 AND is_active = true
               AND COALESCE(user_agent, '') = $2
               AND COALESCE(host(ip_address), '') = $3`,
            [foundUser.id, userAgent, req.ip || '']
        );
        await query(
            `UPDATE sessions SET is_current = false
             WHERE user_id = $1 AND is_current = true`,
            [foundUser.id]
        );

        // Сохраняем новую сессию как активную
        await query(
            `INSERT INTO sessions (user_id, token, application, device, location, ip_address, user_agent, is_current, is_active, started_at, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, true, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + ($8 || ' milliseconds')::interval)`,
            [foundUser.id, token, deviceInfo.application, deviceInfo.device, location, req.ip || 'unknown', userAgent, String(SESSION_IDLE_TTL_MS)]
        );
        
        delete foundUser.password_hash;

        req.audit = {
            userId: foundUser.id,
            action: 'LOGIN',
            entityType: 'auth',
            entityId: foundUser.id,
            newData: { username: foundUser.username, device: deviceInfo.device, location }
        };

        res.json({ success: true, user: foundUser, token });

    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Выход
router.post('/logout', authMiddleware, async (req, res) => {
    try {
        const token = req.header('Authorization')?.replace('Bearer ', '');
        
        console.log('[LOGOUT] Logout request, token:', token ? 'present' : 'missing');
        
        if (token) {
            // Помечаем сессию как неактивную и не текущую
            const result = await query(
                `UPDATE sessions SET is_active = false, is_current = false WHERE token = $1 RETURNING id`,
                [token]
            );
            
            if (result.rows.length > 0) {
                console.log(`[OK] Session ${result.rows[0].id} marked as inactive`);
                req.app.locals.closeUserSockets?.(req.userId, 1008, 'Сессия завершена', token);
            } else {
                console.log('[WARN] Session not found for token');
            }
        }
        
        req.audit = { action: 'LOGOUT', entityType: 'auth', entityId: req.userId, newData: {} };
        res.json({ success: true, message: 'Выход выполнен' });
    } catch (error) {
        console.error('Logout error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Проверка токена (получение текущего пользователя)
router.get('/me', authMiddleware, async (req, res) => {
    try {
        const result = await query(
            `SELECT u.id, u.username, u.surname, u.name, u.patronymic, 
                    u.email, u.tel_num, u.avatar_uri, u.status, 
                    u.role_id, u.is_super_admin, u.department_id,
                    u.birthday, u.created_at, u.start_date,
                    r.name as role_name,
                    p.name as post_name, 
                    d.name as department_name,
                    TRIM(CONCAT_WS(' ', m.surname, m.name, m.patronymic)) as manager_name
             FROM users u
             LEFT JOIN roles r ON u.role_id = r.id
             LEFT JOIN posts p ON u.post_id = p.id
             LEFT JOIN departments d ON u.department_id = d.id
             LEFT JOIN users m ON m.id = d.manager_id
             WHERE u.id = $1 AND u.deleted_at IS NULL`,
            [req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        const user = result.rows[0];
        console.log('[OK] /me returning user:', user.id);

        res.json({ user });
    } catch (error) {
        console.error('[ERROR] /me error:', error);
        res.status(401).json({ error: 'Invalid token' });
    }
});

// Статистика текущего пользователя для профиля
router.get('/profile-stats', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        const result = await query(
            `SELECT
                (SELECT COUNT(*)::int FROM tasks
                 WHERE deleted_at IS NULL AND assigned_to = $1
                   AND status NOT IN ('completed', 'cancelled')) AS tasks_active,
                (SELECT COUNT(*)::int FROM tasks
                 WHERE deleted_at IS NULL AND assigned_to = $1 AND status = 'completed') AS tasks_completed,
                (SELECT COUNT(*)::int FROM documents
                 WHERE deleted_at IS NULL AND created_by = $1) AS documents,
                (SELECT COUNT(*)::int
                 FROM document_routes dr
                 JOIN documents d ON d.id = dr.document_id
                 WHERE dr.is_started = true AND d.deleted_at IS NULL
                   AND d.status IN ('on_approval', 'approved', 'signed')
                   AND (d.created_by = $1 OR dr.created_by = $1)) AS processes,
                (SELECT COUNT(*)::int FROM chat_participants WHERE user_id = $1) AS chats,
                (SELECT COUNT(*)::int FROM notifications
                 WHERE user_id = $1 AND is_read = false
                   AND (expires_at IS NULL OR expires_at > NOW())) AS unread`,
            [userId]
        );
        res.json(result.rows[0]);
    } catch (error) {
        console.error('[ERROR] /profile-stats error:', error.message);
        res.status(500).json({ error: 'Не удалось загрузить статистику' });
    }
});

// Смена пароля
router.post('/change-password', authMiddleware, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        const userId = req.userId;
        
        if (!currentPassword || !newPassword) {
            return res.status(400).json({ error: 'Заполните все поля' });
        }
        
        if (newPassword.length < 6) {
            return res.status(400).json({ error: 'Пароль должен содержать минимум 6 символов' });
        }
        
        const user = await query(`SELECT password_hash FROM users WHERE id = $1`, [userId]);
        if (user.rows.length === 0) {
            return res.status(404).json({ error: 'Пользователь не найден' });
        }
        
        const isValid = await bcrypt.compare(currentPassword, user.rows[0].password_hash);
        if (!isValid) {
            return res.status(401).json({ error: 'Неверный текущий пароль' });
        }
        
        const salt = await bcrypt.genSalt(10);
        const newHash = await bcrypt.hash(newPassword, salt);
        
        await query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [newHash, userId]);
        await query(`UPDATE sessions SET is_active = false, is_current = false WHERE user_id = $1`, [userId]);
        req.app.locals.closeUserSockets?.(req.userId, 1008, 'Пароль изменён');

        res.json({ success: true, message: 'Пароль изменён. Войдите снова.' });
    } catch (error) {
        console.error('Change password error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Обновление профиля (email, телефон, дата рождения)
router.put('/update-profile', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        const updates = [];
        const values = [];

        if (req.body.email !== undefined) {
            const email = validateEmail(req.body.email, { required: true });
            const duplicate = await query(
                `SELECT id FROM users WHERE lower(email) = $1 AND id <> $2 AND deleted_at IS NULL`,
                [email, userId]
            );
            if (duplicate.rows.length > 0) {
                return res.status(409).json({ error: 'Этот email уже используется' });
            }
            values.push(email);
            updates.push(`email = $${values.length}`);
        }

        if (req.body.tel_num !== undefined) {
            const telNum = validatePhone(req.body.tel_num);
            const digits = telNum ? telNum.replace(/[^0-9]/g, '') : '';
            if (digits) {
                const duplicate = await query(
                    `SELECT id FROM users
                     WHERE id <> $1 AND deleted_at IS NULL
                       AND regexp_replace(tel_num, '[^0-9]', '', 'g') = $2`,
                    [userId, digits]
                );
                if (duplicate.rows.length > 0) {
                    return res.status(409).json({ error: 'Этот телефон уже используется' });
                }
            }
            values.push(telNum || null);
            updates.push(`tel_num = $${values.length}`);
        }

        if (req.body.birthday !== undefined) {
            const birthday = validateBirthday(req.body.birthday);
            values.push(birthday);
            updates.push(`birthday = $${values.length}`);
        }

        if (updates.length === 0) {
            return res.status(400).json({ error: 'Нет данных для обновления' });
        }

        values.push(userId);
        await query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${values.length}`, values);
        req.audit = { action: 'PROFILE_UPDATE', entityType: 'users', entityId: userId, newData: {} };

        res.json({ success: true, message: 'Профиль обновлён' });
    } catch (error) {
        if (error.name === 'ValidationError') return handleValidation(error, res);
        if (error.code === '23505') {
            return res.status(409).json({ error: 'Этот email или телефон уже используется' });
        }
        console.error('Update profile error:', error.message);
        res.status(500).json({ error: 'Ошибка сохранения профиля' });
    }
});

// Настройка multer для аватаров
const avatarStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = path.join(__dirname, '../../uploads/avatars');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        const uniqueName = `avatar_${req.userId}_${Date.now()}${ext}`;
        cb(null, uniqueName);
    }
});

const avatarUpload = multer({ 
    storage: avatarStorage,
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Only images allowed'), false);
        }
    }
});

// Загрузка аватара
router.post('/upload-avatar', authMiddleware, avatarUpload.single('avatar'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'Файл не загружен' });
        }
        
        const avatarUrl = `/uploads/avatars/${req.file.filename}`;
        const userId = req.userId;
        
        // Получаем старый аватар
        const oldAvatar = await query(`SELECT avatar_uri FROM users WHERE id = $1`, [userId]);
        if (oldAvatar.rows[0]?.avatar_uri) {
            const oldPath = path.join(__dirname, '../../', oldAvatar.rows[0].avatar_uri);
            if (fs.existsSync(oldPath)) {
                fs.unlinkSync(oldPath);
            }
        }
        
        await query(`UPDATE users SET avatar_uri = $1 WHERE id = $2`, [avatarUrl, userId]);
        
        res.json({ success: true, avatarUrl });
    } catch (error) {
        console.error('Upload avatar error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Удаление аватара
router.delete('/remove-avatar', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        
        const result = await query(`SELECT avatar_uri FROM users WHERE id = $1`, [userId]);
        if (result.rows[0]?.avatar_uri) {
            const oldPath = path.join(__dirname, '../../', result.rows[0].avatar_uri);
            if (fs.existsSync(oldPath)) {
                fs.unlinkSync(oldPath);
            }
        }
        
        await query(`UPDATE users SET avatar_uri = NULL WHERE id = $1`, [userId]);
        
        res.json({ success: true });
    } catch (error) {
        console.error('Remove avatar error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получение сессий
router.get('/sessions', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        const currentToken = req.headers.authorization?.replace('Bearer ', '');

        // Просроченные сессии переводим в историю, чтобы они не висели как активные.
        const expiredSessions = await closeExpiredSessions(userId);
        expiredSessions.forEach(session => {
            req.app.locals.closeUserSockets?.(userId, 1008, 'Сессия истекла', session.token);
        });

        // Получаем ВСЕ сессии пользователя (и активные, и историю)
        const allSessions = await query(
            `SELECT id, application, device, location, ip_address, user_agent,
                    started_at, last_activity, is_active, is_current
             FROM sessions 
             WHERE user_id = $1 
             ORDER BY started_at DESC`,
            [userId]
        );
        
        // Находим текущую сессию по токену
        let currentSessionId = null;
        if (currentToken) {
            const currentSession = await query(
                `SELECT id FROM sessions WHERE user_id = $1 AND token = $2`,
                [userId, currentToken]
            );
            if (currentSession.rows.length > 0) {
                currentSessionId = currentSession.rows[0].id;
            }
        }
        
        // Активные сессии: is_active = true (просроченные уже закрыты выше)
        const activeSessions = allSessions.rows.filter(s => s.is_active === true);
        
        // История: is_active = false (завершённые и истёкшие сессии)
        const historySessions = allSessions.rows.filter(s => s.is_active === false);
        
        res.json({ 
            activeSessions: activeSessions,
            historySessions: historySessions,
            currentSessionId: currentSessionId
        });
    } catch (error) {
        console.error('Get sessions error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Завершение конкретной сессии (принудительно)
router.delete('/sessions/:id', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.userId;
        
        // Не даём завершить текущую сессию
        const currentToken = req.headers.authorization?.replace('Bearer ', '');
        const currentSession = await query(
            `SELECT id FROM sessions WHERE user_id = $1 AND token = $2`,
            [userId, currentToken]
        );
        
        if (currentSession.rows.length > 0 && currentSession.rows[0].id === parseInt(id)) {
            return res.status(400).json({ error: 'Нельзя завершить текущую сессию' });
        }
        
        // Помечаем сессию как неактивную и закрываем её WebSocket
        const targetSession = await query(
            `SELECT token FROM sessions WHERE id = $1 AND user_id = $2`,
            [id, userId]
        );
        await query(
            `UPDATE sessions SET is_active = false, is_current = false WHERE id = $1 AND user_id = $2`,
            [id, userId]
        );
        if (targetSession.rows[0]?.token) {
            req.app.locals.closeUserSockets?.(userId, 1008, 'Сессия завершена', targetSession.rows[0].token);
        }
        
        res.json({ success: true });
    } catch (error) {
        console.error('Terminate session error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Завершение всех других сессий (кроме текущей)
router.post('/sessions/terminate-others', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        const currentToken = req.headers.authorization?.replace('Bearer ', '');
        
        // Получаем ID текущей сессии
        const currentSession = await query(
            `SELECT id FROM sessions WHERE user_id = $1 AND token = $2`,
            [userId, currentToken]
        );
        
        const currentSessionId = currentSession.rows[0]?.id;
        
        // Завершаем все остальные активные сессии
        let queryText = `UPDATE sessions SET is_active = false, is_current = false 
                         WHERE user_id = $1 AND is_active = true`;
        const params = [userId];
        
        const tokensResult = await query(
            `SELECT token FROM sessions
             WHERE user_id = $1 AND is_active = true AND id != $2`,
            [userId, currentSessionId || -1]
        );
        if (currentSessionId) {
            queryText += ` AND id != $2`;
            params.push(currentSessionId);
        }
        
        await query(queryText, params);
        for (const row of tokensResult.rows) {
            if (row.token) {
                req.app.locals.closeUserSockets?.(userId, 1008, 'Сессия завершена', row.token);
            }
        }
        
        res.json({ success: true });
    } catch (error) {
        console.error('Terminate others error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Функция для определения устройства
function getDeviceInfo(userAgent) {
    const agent = useragent.parse(userAgent);
    
    // Определяем устройство
    let device = 'Компьютер';
    if (agent.os.family) {
        if (agent.os.family.toLowerCase().includes('windows')) device = 'Windows';
        else if (agent.os.family.toLowerCase().includes('mac')) device = 'macOS';
        else if (agent.os.family.toLowerCase().includes('linux')) device = 'Linux';
        else if (agent.os.family.toLowerCase().includes('android')) device = 'Android';
        else if (agent.os.family.toLowerCase().includes('ios')) device = 'iPhone/iPad';
        else if (agent.os.family.toLowerCase().includes('mobile')) device = 'Мобильное устройство';
    }
    
    // Определяем браузер (application)
    let browser = agent.family || 'Неизвестно';
    if (browser.includes('Chrome') && !browser.includes('Edge')) browser = 'Chrome';
    else if (browser.includes('Firefox')) browser = 'Firefox';
    else if (browser.includes('Safari')) browser = 'Safari';
    else if (browser.includes('Edge')) browser = 'Edge';
    else if (browser.includes('Opera')) browser = 'Opera';
    else if (browser.includes('Internet Explorer')) browser = 'Internet Explorer';
    
    // Добавляем версию
    const version = agent.major ? ` ${agent.major}` : '';
    
    return {
        device: device,
        application: browser + version,
        os: agent.os.family || 'Неизвестно'
    };
}

// Функция для получения геолокации
async function getLocationByIp(ip) {
    try {
        if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.')) {
            return 'Локальная сеть, Локальный хост';
        }
        
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2000);
        try {
            const response = await fetch(`http://ip-api.com/json/${ip}?lang=ru`, { signal: controller.signal });
            const data = await response.json();

            if (data.status === 'success') {
                return `${data.city}, ${data.country}`;
            }
            return 'Неизвестно';
        } finally {
            clearTimeout(timeout);
        }
    } catch (error) {
        console.error('Geo location error:', error);
        return 'Неизвестно';
    }
}

// Получение истории входов (последние 20)
router.get('/login-history', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;

        await closeExpiredSessions(userId);

        // Используем started_at вместо created_at
        const result = await query(
            `SELECT id, application, device, location, ip_address, started_at as created_at, is_current
             FROM sessions 
             WHERE user_id = $1 
             ORDER BY started_at DESC 
             LIMIT 20`,
            [userId]
        );
        
        res.json({ history: result.rows });
    } catch (error) {
        console.error('Get login history error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
module.exports = router;