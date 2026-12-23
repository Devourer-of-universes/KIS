const express = require('express');
const cors = require('cors');
const path = require('path');
const dotenv = require('dotenv');
const morgan = require('morgan');
const http = require('http');
const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const crypto = require('crypto');
const { Client } = require('pg');

dotenv.config();

// pushSender подключает database.js, поэтому env должен быть загружен до require.
const { sendPushToUser } = require('./utils/pushSender');
const { requestIdMiddleware, systemLogMiddleware, writeSystemLog } = require('./utils/systemLogs');

// =====================================================
// 1. СОЗДАЁМ APP И HTTP СЕРВЕР
// =====================================================
const app = express();
const server = http.createServer(app);

server.keepAliveTimeout = 5000;
server.headersTimeout = 10000;
server.requestTimeout = 10000;

app.disable('x-powered-by');
// Доверять X-Forwarded-For можно только за известным reverse-proxy.
// При прямом доступе (по умолчанию) заголовок клиента должен игнорироваться,
// иначе лимиты запросов обходятся подменой IP.
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 0));

// =====================================================
// 2. CORS И БАЗОВЫЕ ЗАГОЛОВКИ
// =====================================================
const allowedOrigins = new Set(
    (process.env.CORS_ORIGIN || 'http://localhost:3000')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
);

const corsOptions = {
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin)) return callback(null, true);
        const error = new Error('Origin not allowed');
        error.status = 403;
        return callback(error);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    credentials: true,
    maxAge: 86400
};

app.use(cors(corsOptions));
app.use(helmet({
    contentSecurityPolicy: false, // в проекте есть inline-скрипты; CSP будет включён отдельным этапом
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' }
}));

// =====================================================
// 3. ОГРАНИЧЕНИЕ ЧАСТОТЫ ЗАПРОСОВ
// =====================================================
const rateMessage = { error: 'Слишком много запросов. Попробуйте позже.' };
const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: rateMessage
});
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много неудачных попыток входа' }
});
const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: rateMessage
});
const passwordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много попыток смены пароля' }
});

app.use('/api', apiLimiter);
app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/register', registerLimiter);
app.use('/api/auth/change-password', passwordLimiter);
app.use('/api/admin/users/:id/reset-password', passwordLimiter);
const clientLogLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Слишком много записей журнала. Попробуйте позже.' }
});
app.use('/api/system-logs/client', clientLogLimiter);

// =====================================================
// 4. MIDDLEWARE И СТАТИКА
// =====================================================
app.use(requestIdMiddleware);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(morgan('dev'));

const staticHeaders = (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
};

const dangerousUploadExt = new Set(['.html', '.htm', '.svg', '.js', '.mjs', '.jsx', '.ts', '.tsx', '.php', '.phtml']);

const uploadsPath = path.join(__dirname, '../uploads');
console.log('Uploads path:', uploadsPath);

const MAINTENANCE_MODE = process.env.MAINTENANCE_MODE === 'true';
const maintenanceBypassPaths = new Set(['/healthz', '/readyz']);
const maintenanceAllowedExact = new Set([
    '/html/error-503.html',
    '/html/error-404.html',
    '/html/error-500.html',
    '/materials/cat_right.png',
    '/materials/logo+fon.svg',
    '/styles/main.css',
    '/styles/error-pages.css'
]);
const wantsHtml = (req) => {
    if ((req.originalUrl || req.url || '').startsWith('/api/')) return false;
    const accept = String(req.headers.accept || '');
    return req.method === 'GET' && accept.includes('text/html');
};
const sendErrorPage = (res, status, pageName) => {
    return res.status(status).sendFile(path.join(__dirname, '../public/html', pageName), (err) => {
        if (err && !res.headersSent) {
            const msg = status === 503
                ? 'Система временно недоступна: идут технические работы'
                : status === 404
                    ? 'Страница не найдена'
                    : 'Внутренняя ошибка сервера';
            res.status(status).type('text/plain; charset=utf-8').send(msg);
        }
    });
};
const maintenanceMiddleware = (req, res, next) => {
    if (!MAINTENANCE_MODE) return next();
    const reqPath = (req.originalUrl || req.url || '').split('?')[0];
    if (maintenanceBypassPaths.has(reqPath)) return next();
    if (maintenanceAllowedExact.has(reqPath)) return next();
    if ((req.originalUrl || req.url || '').startsWith('/api/')) {
        return res.status(503).json({ error: 'Система временно недоступна: идут технические работы' });
    }
    if (wantsHtml(req) || reqPath === '/' || reqPath.startsWith('/html/')) {
        return sendErrorPage(res, 503, 'error-503.html');
    }
    return res.status(503).type('text/plain; charset=utf-8').send('Система временно недоступна: идут технические работы');
};

app.use(maintenanceMiddleware);

// Проверки доступности работают даже в режиме технических работ (см. maintenanceBypassPaths).
app.get('/healthz', (req, res) => {
    res.json({ status: 'ok', maintenance: MAINTENANCE_MODE });
});
app.get('/readyz', async (req, res) => {
    try {
        await query('SELECT 1');
        res.json({ status: 'ok', database: 'ok', maintenance: MAINTENANCE_MODE });
    } catch (error) {
        console.error('Readyz DB check failed:', error.message);
        res.status(503).json({ status: 'error', database: 'unavailable' });
    }
});

app.use('/uploads', express.static(uploadsPath, {
    setHeaders: (res, filePath) => {
        staticHeaders(res);
        const ext = path.extname(filePath).toLowerCase();
        if (dangerousUploadExt.has(ext)) {
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Content-Disposition', 'attachment');
        }
    }
}));

app.use(express.static(path.join(__dirname, '../public'), { setHeaders: staticHeaders }));
app.use('/html', express.static(path.join(__dirname, '../public/html'), { setHeaders: staticHeaders }));


// =====================================================
// 5. ЗАГРУЗКА ФАЙЛОВ ЧАТА
// =====================================================
const allowedUploadExt = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
    '.pdf', '.txt', '.doc', '.docx', '.xls', '.xlsx',
    '.ppt', '.pptx', '.csv', '.zip', '.rar', '.7z'
]);

const upload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, path.join(__dirname, '../uploads/chat-files')),
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname).toLowerCase();
            cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`);
        }
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (!allowedUploadExt.has(ext) || dangerousUploadExt.has(ext)) {
            return cb(new Error('Недопустимый тип файла'), false);
        }
        cb(null, true);
    }
});
app.locals.upload = upload;

// =====================================================
// 6. МАРШРУТЫ
// =====================================================
const { query } = require('./config/database');
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const chatRoutes = require('./routes/chatRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const adminRoutes = require('./routes/adminRoutes');
const taskRoutes = require('./routes/taskRoutes');
const taskTemplateRoutes = require('./routes/taskTemplateRoutes');
const noteRoutes = require('./routes/noteRoutes');
const counterpartyRoutes = require('./routes/counterpartyRoutes');
const documentTypeRoutes = require('./routes/documentTypeRoutes');
const documentTemplateRoutes = require('./routes/documentTemplateRoutes');
const documentWorkflowRoutes = require('./routes/documentWorkflowRoutes');
const workflowTemplateRoutes = require('./routes/workflowTemplateRoutes');
const documentSignatureRoutes = require('./routes/documentSignatureRoutes');
const documentAccessRoutes = require('./routes/documentAccessRoutes');
const documentRoutes = require('./routes/documentRoutes');
const contactRoutes = require('./routes/contactRoutes');
const fileRoutes = require('./routes/fileRoutes');
const moderationRoutes = require('./routes/moderationRoutes');
const bugReportRoutes = require('./routes/bugReportRoutes');
const systemLogRoutes = require('./routes/systemLogRoutes');
const { auditMiddleware, writeAuditLog } = require('./middleware/audit');

app.use(auditMiddleware);
app.use(systemLogMiddleware);

app.get('/api/status', (req, res) => {
    res.json({ status: 'Server is running', timestamp: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/bug-reports', bugReportRoutes);
app.use('/api/system-logs', systemLogRoutes);
app.use('/api', fileRoutes);
app.use('/api', taskRoutes);
app.use('/api', taskTemplateRoutes);
app.use('/api', noteRoutes);
app.use('/api', documentTypeRoutes);
app.use('/api', counterpartyRoutes);
app.use('/api', documentTemplateRoutes);
app.use('/api', documentWorkflowRoutes);
app.use('/api', workflowTemplateRoutes);
app.use('/api', documentSignatureRoutes);
app.use('/api', documentAccessRoutes);
app.use('/api', documentRoutes);
app.use('/api/moderation', moderationRoutes);
app.use('/api', contactRoutes);

// =====================================================
// 7. ОБРАБОТЧИКИ ОШИБОК
// =====================================================
app.use((req, res) => {
    if (wantsHtml(req)) {
        return sendErrorPage(res, 404, 'error-404.html');
    }
    res.status(404).json({ error: 'Not Found' });
});

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || (MAINTENANCE_MODE ? 503 : 500);
    if (status >= 500) {
        console.error('Error:', err);
        req.systemLogWritten = true;
        writeSystemLog({
            level: 'error',
            source: 'server',
            event: 'unhandled_error',
            message: err.message || 'Внутренняя ошибка сервера',
            details: { stack: err.stack ? String(err.stack).slice(0, 8000) : null },
            userId: req.userId,
            requestId: req.requestId,
            method: req.method,
            path: (req.originalUrl || req.url || '').split('?')[0],
            statusCode: status,
            ip: req.ip,
            userAgent: req.headers && req.headers['user-agent']
        }).catch(() => {});
    } else {
        console.warn('Request rejected:', err.message);
    }

    const publicMessage = status === 503
        ? 'Система временно недоступна: идут технические работы'
        : (status < 500 && err.message ? err.message : 'Внутренняя ошибка сервера');

    if (wantsHtml(req)) {
        if (status === 503) return sendErrorPage(res, 503, 'error-503.html');
        if (status === 404) return sendErrorPage(res, 404, 'error-404.html');
        return sendErrorPage(res, 500, 'error-500.html');
    }

    res.status(status).json({ error: publicMessage });
});

// =====================================================
// 8. WEBSOCKET
// =====================================================
const clients = new Map(); // userId -> Set<ws>

function addClient(userId, ws) {
    if (!clients.has(userId)) clients.set(userId, new Set());
    clients.get(userId).add(ws);
}

function removeClient(userId, ws) {
    const set = clients.get(userId);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) clients.delete(userId);
}

function sendToUser(userId, data) {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    const set = clients.get(userId);
    if (!set) return false;
    let sent = false;
    for (const client of set) {
        if (client.readyState === WebSocket.OPEN) {
            client.send(payload);
            sent = true;
        }
    }
    return sent;
}

// Закрываем все соединения пользователя при отзыве сессии/смене пароля.
function closeUserSockets(userId, code = 1008, reason = 'Сессия завершена', token = null) {
    const set = clients.get(userId);
    if (!set) return 0;
    let count = 0;
    for (const client of set) {
        const tokenMatches = !token || client.token === token;
        if (!tokenMatches) continue;
        if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
            try { client.close(code, reason); count += 1; } catch (_) {}
        }
    }
    return count;
}

app.locals.sendToUser = sendToUser;
app.locals.closeUserSockets = closeUserSockets;

// Слушаем уведомления из БД и ретранслируем их онлайн-клиентам.
// Работает для всех local-вставок в notifications, а не только для чата.
let notificationListenerStarted = false;
function startNotificationListener() {
    if (notificationListenerStarted) return;
    notificationListenerStarted = true;

    const client = new Client({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 5432),
        database: process.env.DB_NAME || 'corporate_messenger',
        user: process.env.DB_USER || 'messenger_user',
        password: process.env.DB_PASSWORD
    });

    client.on('notification', async (msg) => {
        try {
            const notification = JSON.parse(msg.payload || '{}');
            if (!notification.user_id) return;
            sendToUser(notification.user_id, { type: 'notification', notification });
            await sendPushToUser(notification.user_id, notification);
        } catch (error) {
            console.error('Notification payload error:', error.message);
        }
    });

    client.on('error', (error) => {
        console.error('Notification listener error:', error.message);
        notificationListenerStarted = false;
        setTimeout(startNotificationListener, 5000).unref?.();
    });

    client.connect()
        .then(() => client.query('LISTEN kis_notifications'))
        .catch((error) => {
            console.error('Notification listener connect error:', error.message);
            try { client.end(); } catch (_) {}
            notificationListenerStarted = false;
            setTimeout(startNotificationListener, 5000).unref?.();
        });
}

async function isChatParticipant(chatId, userId) {
    const id = Number(chatId);
    if (!Number.isInteger(id) || id <= 0) return false;
    const result = await query(
        `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
        [id, userId]
    );
    return result.rows.length > 0;
}

function validAttachment(att) {
    if (!att || typeof att !== 'object') return false;
    const uri = String(att.uri || '');
    const name = String(att.name || '');
    const size = Number(att.size);
    return /^\/uploads\/[A-Za-z0-9._\/-]+$/.test(uri) &&
        !uri.includes('..') &&
        name.length > 0 && name.length <= 200 &&
        Number.isFinite(size) && size >= 0 && size <= 50 * 1024 * 1024;
}

app.locals.validAttachment = validAttachment;

// Единая рассылка сообщений: REST и WebSocket создают и доставляют сообщение одинаково.
async function broadcastChatMessage(message, senderId) {
    const participants = await query(
        `SELECT cp.user_id, cp.is_muted, u.surname, u.name
         FROM chat_participants cp
         JOIN users u ON u.id = cp.user_id
         WHERE cp.chat_id = $1`,
        [message.chat_id]
    );

    for (const participant of participants.rows) {
        const delivered = sendToUser(participant.user_id, { type: 'new-message', message });

        if (participant.user_id === senderId || delivered) continue;
        if (participant.is_muted) continue;

        const senderName = `${message.surname || ''} ${message.name || ''}`.trim() || 'Новое сообщение';
        const preview = String(message.content || '').trim() || 'Вложение';
        await query(
            `INSERT INTO notifications
                (user_id, title, content, category, priority, link_url, link_type, link_id, sender_id, is_global)
             VALUES ($1, $2, $3, 'message', 'normal', $4, 'chat', $5, $6, false)`,
            [
                participant.user_id,
                senderName.slice(0, 150),
                preview.slice(0, 400),
                `/chat/${message.chat_id}`,
                message.chat_id,
                senderId
            ]
        );
    }
}

app.locals.broadcastChatMessage = broadcastChatMessage;

// Рассылка изменения закрепления всем участникам чата.
async function broadcastChatPin(message) {
    const participants = await query(
        `SELECT user_id FROM chat_participants WHERE chat_id = $1`,
        [message.chat_id]
    );
    const payload = {
        type: 'message-pinned',
        message: {
            id: message.id,
            chat_id: message.chat_id,
            is_pinned: message.is_pinned,
            pinned_at: message.pinned_at,
            pinned_by: message.pinned_by
        }
    };
    for (const participant of participants.rows) {
        sendToUser(participant.user_id, payload);
    }
}

app.locals.broadcastChatPin = broadcastChatPin;

const wss = new WebSocket.Server({
    server,
    path: '/',
    maxPayload: 256 * 1024,
    handleProtocols: (protocols) => {
        // Браузер передаёт ['bearer', JWT], нативные клиенты — часто только JWT.
        // Явно выбираем предложенный протокол, иначе часть клиентов не завершит handshake.
        if (protocols.has('bearer')) return 'bearer';
        for (const protocol of protocols) {
            if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(protocol)) return protocol;
        }
        return false;
    }
});

wss.on('connection', async (ws, req) => {
    console.log('🔌 New WebSocket connection');

    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
        ws.close(1008, 'Origin not allowed');
        return;
    }

    const protocols = String(req.headers['sec-websocket-protocol'] || '')
        .split(',').map(p => p.trim());
    const jwtProtocol = protocols.find(p => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(p));
    const token = jwtProtocol;

    if (!token) {
        ws.close(1008, 'Token required');
        return;
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const userId = decoded.id;

        const session = await query(
            `SELECT 1 FROM sessions
             WHERE token = $1 AND user_id = $2 AND is_active = true
               AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
               AND (last_activity IS NULL OR last_activity > CURRENT_TIMESTAMP - INTERVAL '1 hour')`,
            [token, userId]
        );
        if (session.rows.length === 0) {
            ws.close(1008, 'Session is not active');
            return;
        }

        const result = await query(
            `SELECT id, status FROM users WHERE id = $1 AND deleted_at IS NULL`,
            [userId]
        );

        if (result.rows.length === 0 || result.rows[0].status !== 'active') {
            ws.close(1008, 'User not found or blocked');
            return;
        }

        ws.userId = userId;
        ws.token = token;
        ws.ip = req.ip || req.socket?.remoteAddress || null;
        ws.userAgent = (req.headers['user-agent'] || '').slice(0, 500);
        ws.msgCount = 0;
        ws.msgWindowStart = Date.now();
        ws.isAlive = true;
        ws.on('pong', () => { ws.isAlive = true; });
        addClient(userId, ws);
        broadcastUserStatus(userId, true);

        console.log(`[OK] User ${userId} connected via WebSocket`);

        ws.send(JSON.stringify({ type: 'connection-confirmed', userId }));

        ws.on('message', async (message) => {
            try {
                const now = Date.now();
                if (now - ws.msgWindowStart > 10000) {
                    ws.msgWindowStart = now;
                    ws.msgCount = 0;
                }
                ws.msgCount += 1;
                if (ws.msgCount > 100) {
                    ws.send(JSON.stringify({ type: 'error', message: 'Слишком много сообщений' }));
                    return;
                }

                const data = JSON.parse(message.toString());
                await handleWebSocketMessage(ws, userId, data);
            } catch (error) {
                console.error('WebSocket message error:', error.message);
                ws.send(JSON.stringify({ type: 'error', message: 'Ошибка обработки сообщения' }));
            }
        });

        ws.on('close', () => {
            console.log(`🔌 User ${userId} disconnected`);
            removeClient(userId, ws);
            if (!clients.has(userId)) broadcastUserStatus(userId, false);
        });

        ws.on('error', (error) => {
            console.error('WebSocket error:', error.message);
        });

    } catch (error) {
        console.error('WebSocket auth error:', error.message);
        ws.close(1008, 'Authentication failed');
    }
});

// Ping/pong: вовремя находим мёртвые мобильные соединения.
const heartbeat = setInterval(() => {
    for (const set of clients.values()) {
        for (const client of set) {
            if (client.isAlive === false) {
                try { client.terminate(); } catch (_) {}
                continue;
            }
            client.isAlive = false;
            try { client.ping(); } catch (_) {}
        }
    }
}, 30000);
heartbeat.unref?.();
wss.on('close', () => clearInterval(heartbeat));

async function handleWebSocketMessage(ws, userId, data) {
    switch (data.type) {
        case 'connection': {
            ws.send(JSON.stringify({ type: 'connection-confirmed', userId }));
            break;
        }

        case 'join-chats': {
            const requested = Array.isArray(data.chatIds) ? data.chatIds.slice(0, 200) : [];
            const joined = [];
            for (const chatId of requested) {
                if (await isChatParticipant(chatId, userId)) joined.push(Number(chatId));
            }
            ws.send(JSON.stringify({ type: 'joined-chats', chatIds: joined }));
            break;
        }

        case 'send-message': {
            if (!await isChatParticipant(data.chatId, userId)) {
                ws.send(JSON.stringify({ type: 'error', message: 'Нет доступа к чату' }));
                return;
            }

            const content = typeof data.content === 'string' ? data.content.slice(0, 10000) : '';
            const attachments = Array.isArray(data.attachments) ? data.attachments.slice(0, 10) : [];
            if (!content.trim() && attachments.length === 0) {
                ws.send(JSON.stringify({ type: 'error', message: 'Пустое сообщение' }));
                return;
            }
            if (attachments.some(a => !validAttachment(a))) {
                ws.send(JSON.stringify({ type: 'error', message: 'Некорректное вложение' }));
                return;
            }

            const result = await query(
                `INSERT INTO messages (chat_id, user_id, content)
                 VALUES ($1, $2, $3) RETURNING id, chat_id, user_id, content, created_at`,
                [Number(data.chatId), userId, content]
            );

            const message = result.rows[0];

            try {
                await writeAuditLog({
                    audit: {
                        userId,
                        action: 'SEND message',
                        entityType: 'messages',
                        entityId: message.id,
                        newData: {
                            chatId: message.chat_id,
                            length: content.length,
                            attachments: attachments.length
                        }
                    },
                    userId,
                    method: 'POST',
                    originalUrl: `/api/chats/${message.chat_id}/messages`,
                    body: {},
                    ip: ws.ip,
                    headers: { 'user-agent': ws.userAgent }
                });
            } catch (auditError) {
                console.error('WebSocket audit log error:', auditError.message);
            }

            for (const att of attachments) {
                await query(
                    `INSERT INTO message_attachments (message_id, file_uri, file_name, file_size, file_type, mime_type)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [message.id, att.uri, att.name, att.size, att.type || 'document', att.mimeType || null]
                );
            }

            const userResult = await query(
                `SELECT surname, name, avatar_uri FROM users WHERE id = $1`,
                [userId]
            );

            const attachmentsResult = await query(
                `SELECT id, file_uri, file_name, file_size, file_type, mime_type
                 FROM message_attachments WHERE message_id = $1 ORDER BY id`,
                [message.id]
            );

            const messageData = {
                ...message,
                surname: userResult.rows[0]?.surname || '',
                name: userResult.rows[0]?.name || '',
                avatar_uri: userResult.rows[0]?.avatar_uri || null,
                attachments: attachmentsResult.rows.map(a => ({
                    id: a.id,
                    uri: a.file_uri,
                    name: a.file_name,
                    size: a.file_size,
                    type: a.file_type,
                    mimeType: a.mime_type
                }))
            };

            if (data.tempId !== undefined) {
                ws.send(JSON.stringify({ type: 'message-sent', tempId: data.tempId, message: messageData }));
            }

            await query(`UPDATE chats SET last_message_at = CURRENT_TIMESTAMP WHERE id = $1`, [message.chat_id]);

            await broadcastChatMessage(messageData, userId);
            break;
        }

        case 'typing': {
            if (!await isChatParticipant(data.chatId, userId)) {
                ws.send(JSON.stringify({ type: 'error', message: 'Нет доступа к чату' }));
                return;
            }

            const typingParticipants = await query(
                `SELECT user_id FROM chat_participants WHERE chat_id = $1 AND user_id != $2`,
                [Number(data.chatId), userId]
            );

            const userResult = await query(
                `SELECT surname, name FROM users WHERE id = $1`,
                [userId]
            );
            const userName = userResult.rows[0]
                ? `${userResult.rows[0].surname} ${userResult.rows[0].name}`.trim()
                : 'Пользователь';

            for (const p of typingParticipants.rows) {
                sendToUser(p.user_id, {
                    type: 'user-typing',
                    chatId: Number(data.chatId),
                    userId,
                    userName,
                    isTyping: Boolean(data.isTyping)
                });
            }
            break;
        }

        default:
            ws.send(JSON.stringify({ type: 'error', message: `Unknown message type: ${data.type}` }));
    }
}

async function broadcastUserStatus(userId, isOnline) {
    try {
        const contacts = await query(
            `SELECT DISTINCT contact_id as user_id FROM contacts WHERE user_id = $1
             UNION
             SELECT DISTINCT user_id FROM contacts WHERE contact_id = $1
             UNION
             SELECT DISTINCT cp2.user_id FROM chat_participants cp1
             JOIN chat_participants cp2 ON cp1.chat_id = cp2.chat_id
             WHERE cp1.user_id = $1 AND cp2.user_id != $1`,
            [userId]
        );

        const statusPayload = {
            type: 'user-status-change',
            userId,
            isOnline
        };

        for (const contact of contacts.rows) {
            sendToUser(contact.user_id, statusPayload);
        }
    } catch (error) {
        console.error('Broadcast status error:', error.message);
    }
}

// =====================================================
// 9. ЗАПУСК СЕРВЕРА
// =====================================================
const { initSuperAdmin } = require('./utils/initAdmin');
const { startBackupScheduler } = require('./utils/backupScheduler');
const { startDocumentArchiveScheduler } = require('./utils/documentArchiveScheduler');

(async () => {
    await initSuperAdmin();
    startBackupScheduler();
    startDocumentArchiveScheduler();
    startNotificationListener();
})();

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`
    ╔════════════════════════════════════════════════════════════════╗
    ║                    🚀 CORPORATE MESSENGER                      ║
    ╠════════════════════════════════════════════════════════════════╣
    ║  HTTP Server:  http://localhost:${PORT}                        ║
    ║  Environment:  ${process.env.NODE_ENV || 'development'}        ║
    ╚════════════════════════════════════════════════════════════════╝
    `);
});

module.exports = { app, server, wss, sendToUser };
