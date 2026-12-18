const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { authMiddleware } = require('../middleware/auth');
const { query, transaction } = require('../config/database');
const { isSuperAdminRequester, isSuperAdminId } = require('../utils/userVisibility');
const {
    getPinnedMessages,
    setMessagePinned
} = require('../controllers/messageController');

// Личный чат с системным администратором скрыт от всех, кроме него самого.
const isHiddenSuperAdminChat = async (chatId, req) => {
    if (isSuperAdminRequester(req)) return false;
    const result = await query(
        `SELECT 1
         FROM chats c
         WHERE c.id = $1 AND c.is_group = false
           AND EXISTS (
               SELECT 1
               FROM chat_participants cp
               JOIN users u ON u.id = cp.user_id
               WHERE cp.chat_id = c.id AND u.is_super_admin = true
           )`,
        [chatId]
    );
    return result.rows.length > 0;
};


const canModerateChat = async (userId) => {
    const r = await query(`
        SELECT 1
        FROM users u
        LEFT JOIN roles ro ON ro.id = u.role_id
        WHERE u.id = $1
          AND (
            u.is_super_admin = true
            OR COALESCE((ro.permissions->'moderation'->>'view')::boolean, false) = true
            OR COALESCE((ro.permissions->'moderation'->>'manage')::boolean, false) = true
            OR COALESCE((ro.permissions->>'admin_panel')::boolean, false) = true
            OR COALESCE((ro.permissions->'admin_panel'->>'access')::boolean, false) = true
          )
        LIMIT 1
    `, [userId]);
    return r.rows.length > 0;
};

const isChatMember = async (chatId, userId) => {
    const result = await query(
        `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
        [chatId, userId]
    );
    return result.rows.length > 0;
};

const dangerousUploadExt = new Set(['.html', '.htm', '.svg', '.js', '.mjs', '.php', '.phtml']);
const allowedUploadExt = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp',
    '.pdf', '.txt', '.doc', '.docx', '.xls', '.xlsx',
    '.ppt', '.pptx', '.csv', '.zip', '.rar', '.7z'
]);

const chatUploadDir = path.join(__dirname, '../../uploads/chat-files');
if (!fs.existsSync(chatUploadDir)) fs.mkdirSync(chatUploadDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, chatUploadDir),
    filename: (_req, file, cb) => {
      const safe = Date.now() + '-' + crypto.randomUUID() + path.extname(file.originalname || '');
      cb(null, safe);
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowedUploadExt.has(ext) || dangerousUploadExt.has(ext)) {
      return cb(new Error('Недопустимый тип файла'), false);
    }
    cb(null, true);
  }
});

// Получение списка чатов
const getChats = async (req, res) => {
    try {
        const result = await query(
            `SELECT 
                c.id, 
                c.name, 
                c.is_group, 
                c.avatar_uri, 
                c.last_message_at,
                cp.last_read_at,
                (SELECT COUNT(*) FROM messages m 
                 WHERE m.chat_id = c.id 
                   AND m.created_at > cp.last_read_at 
                   AND m.is_deleted = false 
                   AND m.user_id != $1) as unread_count,
                (SELECT json_build_object(
                    'id', m.id,
                    'content', CASE WHEN m.is_deleted THEN '[Сообщение удалено]' ELSE m.content END,
                    'created_at', m.created_at,
                    'user_id', m.user_id
                 ) FROM messages m 
                 WHERE m.chat_id = c.id AND m.is_deleted = false 
                 ORDER BY m.created_at DESC LIMIT 1) as last_message
             FROM chats c
             JOIN chat_participants cp ON cp.chat_id = c.id
             WHERE cp.user_id = $1
               ${isSuperAdminRequester(req) ? '' : `AND (c.is_group = true OR NOT EXISTS (
                   SELECT 1 FROM chat_participants cp2
                   JOIN users su ON su.id = cp2.user_id
                   WHERE cp2.chat_id = c.id AND su.is_super_admin = true
               ))`}
             ORDER BY 
                CASE WHEN c.name = 'Избранное' THEN 0 ELSE 1 END ASC,
                c.last_message_at DESC`,
            [req.userId]
        );
                // Проверяем, есть ли чат "Избранное" (личный чат с самим собой)
        const savedChat = await query(
            `SELECT c.id FROM chats c
             JOIN chat_participants cp ON cp.chat_id = c.id
             WHERE cp.user_id = $1 AND c.is_group = false
               AND (SELECT COUNT(*) FROM chat_participants WHERE chat_id = c.id) = 1
             LIMIT 1`,
            [req.userId]
        );
        
        if (savedChat.rows.length === 0) {
            const newChat = await query(
                `INSERT INTO chats (name, is_group, created_by, avatar_uri) 
                 VALUES ('Избранное', false, $1, '/materials/icons8-избранное-96.png') 
                 RETURNING id`,
                [req.userId]
            );
            await query(
                `INSERT INTO chat_participants (chat_id, user_id) VALUES ($1, $2)`,
                [newChat.rows[0].id, req.userId]
            );
        }
        const chats = result.rows;
        
        // Для личных чатов подставляем имя собеседника
                // Для личных чатов подставляем имя собеседника
        for (const chat of chats) {
            if (!chat.is_group && !chat.name) {
                const participants = await query(
                    `SELECT u.id, u.surname, u.name, u.avatar_uri
                     FROM users u
                     JOIN chat_participants cp ON cp.user_id = u.id
                     WHERE cp.chat_id = $1 AND u.id != $2`,
                    [chat.id, req.userId]
                );
                if (participants.rows[0]) {
                    const p = participants.rows[0];
                    chat.name = `${p.surname} ${p.name}`;
                    chat.avatar_uri = chat.avatar_uri || p.avatar_uri;
                    chat.other_user_id = p.id;
                }
            }
            
            // Подгружаем участников для всех чатов (нужно для статусов)
            const allParticipants = await query(
                `SELECT u.id, u.surname, u.name, u.avatar_uri, u.status, u.is_super_admin,
                        (EXTRACT(EPOCH FROM (NOW() - u.last_seen_at)) / 60) < $2 as is_online
                 FROM chat_participants cp
                 JOIN users u ON cp.user_id = u.id
                 WHERE cp.chat_id = $1`,
                [chat.id, process.env.OFFLINE_TIMEOUT_MINUTES || 5]
            );
            chat.participants = isSuperAdminRequester(req)
                ? allParticipants.rows
                : allParticipants.rows.filter(p => p.is_super_admin !== true);
        }
        
        res.json({ chats });
    } catch (error) {
        console.error('Get chats error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Создание чата
const createChat = async (req, res) => {
    try {
        const { userIds, name, isGroup } = req.body;
        
        // Валидация
        if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
            return res.status(400).json({ error: 'Укажите участников чата' });
        }

        // Системный администратор невидим: начать с ним чат или добавить его нельзя.
        const requestedIds = [...new Set(userIds.map(Number))].filter(id => Number.isInteger(id) && id > 0);
        if (!isSuperAdminRequester(req) && requestedIds.length > 0) {
            const superTarget = await query(
                `SELECT 1 FROM users
                 WHERE id = ANY($1::int[]) AND is_super_admin = true AND deleted_at IS NULL`,
                [requestedIds]
            );
            if (superTarget.rows.length > 0) {
                return res.status(404).json({ error: 'Пользователь не найден' });
            }
        }
        
        let chatId;
        
        if (isGroup) {
            // Групповой чат
            if (!name || name.trim() === '') {
                return res.status(400).json({ error: 'Укажите название группы' });
            }
            
            const result = await query(
                `INSERT INTO chats (name, is_group, created_by) 
                 VALUES ($1, true, $2) RETURNING id`,
                [name.trim(), req.userId]
            );
            chatId = result.rows[0].id;
            
            // Добавляем всех участников (включая создателя)
            const allUsers = [...new Set([...userIds, req.userId])];
            for (const uid of allUsers) {
                await query(
                    `INSERT INTO chat_participants (chat_id, user_id) 
                     VALUES ($1, $2) ON CONFLICT DO NOTHING`,
                    [chatId, uid]
                );
            }
            
        } else {
            // Личный чат (диалог)
            const otherUserId = userIds[0];
            
            if (!otherUserId) {
                return res.status(400).json({ error: 'Укажите собеседника' });
            }

            // Проверяем, в контактах ли они (кроме Избранного, где польз. сам с собой)
            if (otherUserId !== req.userId) {
                const contactCheck = await query(
                    `SELECT 1 FROM contacts 
                     WHERE ((user_id = $1 AND contact_id = $2) OR (user_id = $2 AND contact_id = $1))
                       AND status = 'accepted'`,
                    [req.userId, otherUserId]
                );
                
                if (contactCheck.rows.length === 0) {
                    return res.status(403).json({ error: 'Пользователь не в ваших контактах. Сначала отправьте заявку.' });
                }
            }
            
            // Проверяем, существует ли уже чат между этими пользователями
            const existing = await query(
                `SELECT c.id 
                 FROM chats c
                 JOIN chat_participants cp1 ON cp1.chat_id = c.id AND cp1.user_id = $1
                 JOIN chat_participants cp2 ON cp2.chat_id = c.id AND cp2.user_id = $2
                 WHERE c.is_group = false`,
                [req.userId, otherUserId]
            );
            
            if (existing.rows.length > 0) {
                chatId = existing.rows[0].id;
            } else {
                // Создаем новый чат
                const result = await query(
                    `INSERT INTO chats (is_group, created_by) 
                     VALUES (false, $1) RETURNING id`,
                    [req.userId]
                );
                chatId = result.rows[0].id;
                
                // Добавляем участников
                await query(
                    `INSERT INTO chat_participants (chat_id, user_id) 
                     VALUES ($1, $2), ($1, $3)`,
                    [chatId, req.userId, otherUserId]
                );
            }
        }
        
        console.log('[OK] Chat created with ID:', chatId);
        res.status(201).json({ success: true, chatId });
        
    } catch (error) {
        console.error('[ERROR] Create chat error:', error);
        console.error('Error details:', error.stack);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Получение сообщений чата
const getMessages = async (req, res) => {
    try {
        const { id } = req.params;
        const limit = parseInt(req.query.limit) || 50;
        const offset = parseInt(req.query.offset) || 0;
        
        // Проверяем, что пользователь участник чата
        const isParticipant = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [id, req.userId]
        );
        
        if (isParticipant.rows.length === 0) {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }

        if (await isHiddenSuperAdminChat(id, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
        const safeOffset = Math.min(Math.max(parseInt(offset, 10) || 0, 0), 1000000);

        const result = await query(
            `SELECT m.id, m.chat_id, m.user_id, 
                    CASE WHEN m.is_deleted THEN '[Сообщение удалено]' ELSE m.content END as content,
                    m.created_at, m.updated_at, m.is_edited, m.is_deleted,
                    u.surname, u.name, u.avatar_uri
             FROM messages m
             JOIN users u ON m.user_id = u.id
             WHERE m.chat_id = $1 AND m.is_deleted = false
             ORDER BY m.created_at DESC
             LIMIT $2 OFFSET $3`,
            [id, safeLimit, safeOffset]
        );

        const ids = result.rows.map(r => r.id);
        const attachmentsResult = ids.length
            ? await query(
                `SELECT message_id, id, file_uri, file_name, file_size, file_type, mime_type
                 FROM message_attachments WHERE message_id = ANY($1::int[]) ORDER BY id`,
                [ids]
            )
            : { rows: [] };
        const attachmentsByMessage = new Map();
        for (const a of attachmentsResult.rows) {
            if (!attachmentsByMessage.has(a.message_id)) attachmentsByMessage.set(a.message_id, []);
            attachmentsByMessage.get(a.message_id).push({
                id: a.id,
                uri: a.file_uri,
                name: a.file_name,
                size: a.file_size,
                type: a.file_type,
                mimeType: a.mime_type
            });
        }
        
        // Обновляем время последнего прочтения
        await query(
            `UPDATE chat_participants SET last_read_at = CURRENT_TIMESTAMP 
             WHERE chat_id = $1 AND user_id = $2`,
            [id, req.userId]
        );
        
        res.json({
            messages: result.rows.reverse().map(m => ({
                ...m,
                attachments: attachmentsByMessage.get(m.id) || []
            })),
            hasMore: result.rows.length === safeLimit,
            nextOffset: safeOffset + result.rows.length
        });
    } catch (error) {
        console.error('Get messages error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

// Отправка сообщения
const sendMessage = async (req, res) => {
    try {
        const { chatId } = req.params;
        const { content } = req.body;
        
        if (!content || content.trim() === '') {
            return res.status(400).json({ error: 'Сообщение не может быть пустым' });
        }
        
        // Проверяем, что пользователь участник чата
        const isParticipant = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [chatId, req.userId]
        );
        
        if (isParticipant.rows.length === 0) {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }
        
        // Создаем сообщение
        const result = await query(
            `INSERT INTO messages (chat_id, user_id, content) 
             VALUES ($1, $2, $3) RETURNING *`,
            [chatId, req.userId, content.trim()]
        );
        
        // Обновляем last_message_at в чате
        await query(
            `UPDATE chats SET last_message_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [chatId]
        );
        
        const message = result.rows[0];
        
        // Получаем данные пользователя
        const userResult = await query(
            `SELECT surname, name, avatar_uri FROM users WHERE id = $1`,
            [req.userId]
        );
        
        const attachmentsResult = await query(
            `SELECT id, file_uri, file_name, file_size, file_type, mime_type
             FROM message_attachments WHERE message_id = $1 ORDER BY id`,
            [message.id]
        );

        const responseMessage = {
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

        await req.app.locals.broadcastChatMessage?.(responseMessage, req.userId);
        res.status(201).json({ success: true, message: responseMessage });
    } catch (error) {
        console.error('Send message error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};
// Получение информации о чате (с участниками)
const getChatById = async (req, res) => {
    try {
        const { id } = req.params;
        
        // Проверяем, что пользователь участник чата
        const isParticipant = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [id, req.userId]
        );
        
        if (isParticipant.rows.length === 0) {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }

        if (await isHiddenSuperAdminChat(id, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        
        // Получаем информацию о чате
        const chatResult = await query(
            `SELECT * FROM chats WHERE id = $1`,
            [id]
        );
        
        if (chatResult.rows.length === 0) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        
        const chat = chatResult.rows[0];
        
        // Получаем участников чата
        const participantsResult = await query(
            `SELECT u.id, u.surname, u.name, u.avatar_uri, u.status, u.is_super_admin,
                    (EXTRACT(EPOCH FROM (NOW() - u.last_seen_at)) / 60) < $2 as is_online
             FROM chat_participants cp
             JOIN users u ON cp.user_id = u.id
             WHERE cp.chat_id = $1`,
            [id, process.env.OFFLINE_TIMEOUT_MINUTES || 5]
        );
        
        chat.participants = isSuperAdminRequester(req)
            ? participantsResult.rows
            : participantsResult.rows.filter(p => p.is_super_admin !== true);
        
        res.json({ chat });
    } catch (error) {
        console.error('Get chat by id error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

router.post('/:chatId/upload', authMiddleware, upload.single('file'), async (req, res) => {
    try {
        const { chatId } = req.params;
        const file = req.file;

        if (!await isChatMember(chatId, req.userId)) {
            return res.status(403).json({ error: 'Нет доступа к чату' });
        }

        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }

        if (!file) {
            return res.status(400).json({ error: 'Файл не загружен' });
        }
        
        // Декодируем имя файла
        const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        let fileType = 'document';
        if (file.mimetype && file.mimetype.startsWith('image/')) {
            fileType = 'image';
        } else if (file.mimetype === 'application/x-zip-compressed') {
            fileType = 'archive';
        } else if (file.mimetype.includes('word') || file.mimetype.includes('document')) {
            fileType = 'document';
        } else {
            fileType = 'document';
        }
        
        // Создаём сообщение
        const content = fileType === 'image' 
            ? `[IMAGE] Изображение\n/uploads/chat-files/${file.filename}` 
            : `[FILE] ${originalName}\n/uploads/chat-files/${file.filename}`;
        
        const result = await query(
            `INSERT INTO messages (chat_id, user_id, content) VALUES ($1, $2, $3) RETURNING id`,
            [chatId, req.userId, content]
        );
        
        const messageId = result.rows[0].id;
        
        // Сохраняем вложение с правильным именем
        await query(
            `INSERT INTO message_attachments (message_id, file_uri, file_name, file_size, file_type, mime_type)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [messageId, `/uploads/chat-files/${file.filename}`, originalName, file.size, fileType, file.mimetype]
        );
        
        console.log('Attachment saved');
        
        // Обновляем last_message_at
        await query(`UPDATE chats SET last_message_at = CURRENT_TIMESTAMP WHERE id = $1`, [chatId]);
        
        // Получаем данные пользователя
        const userResult = await query(`SELECT surname, name, avatar_uri FROM users WHERE id = $1`, [req.userId]);
        
        const responseMessage = {
            id: messageId,
            chat_id: parseInt(chatId),
            user_id: req.userId,
            content: content,
            created_at: new Date().toISOString(),
            surname: userResult.rows[0]?.surname || '',
            name: userResult.rows[0]?.name || '',
            avatar_uri: userResult.rows[0]?.avatar_uri || null,
            attachments: [{
                id: messageId,
                uri: `/uploads/chat-files/${file.filename}`,
                name: originalName,
                size: file.size,
                type: fileType,
                mimeType: file.mimetype
            }]
        };

        await req.app.locals.broadcastChatMessage?.(responseMessage, req.userId);
        res.status(201).json({ success: true, message: responseMessage });

    } catch (error) {
        console.error('Upload error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Маршруты
router.use(authMiddleware);
router.get('/', getChats);
router.post('/', createChat);

router.get('/:id/messages', getMessages);
router.get('/:id/pinned-messages', getPinnedMessages);

router.get('/:id/media', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;

        if (!await isChatMember(id, req.userId)) {
            return res.status(403).json({ error: 'Нет доступа к чату' });
        }

        if (await isHiddenSuperAdminChat(id, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }

        console.log('Media request for chat:', id);
        
        // Правильный запрос с uploaded_at
        const result = await query(
            `SELECT 
                ma.id, 
                ma.file_name as name, 
                ma.file_uri as url,
                ma.file_type,
                ma.uploaded_at as created_at,
                ma.file_size
             FROM message_attachments ma
             WHERE ma.message_id IN (
                 SELECT id FROM messages WHERE chat_id = $1
             )
             ORDER BY ma.uploaded_at DESC`,
            [id]
        );
        
        console.log('Found attachments:', result.rows.length);
        if (result.rows.length > 0) {
            console.log('First row:', result.rows[0]);
        }
        
        // Форматируем размер
        const rows = result.rows.map(row => ({
            ...row,
            size: row.file_size ? 
                (row.file_size < 1024 ? row.file_size + ' B' :
                 row.file_size < 1024*1024 ? (row.file_size/1024).toFixed(1) + ' KB' :
                 (row.file_size/(1024*1024)).toFixed(1) + ' MB') : '—'
        }));
        
        // Разделяем на файлы и изображения
        const images = rows.filter(r => r.file_type === 'image');
        const files = rows.filter(r => r.file_type !== 'image');
        
        console.log('Images:', images.length, 'Files:', files.length);
        
        res.json({ files, images });
    } catch (error) {
        console.error('Get media error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});


const editMessage = async (req, res) => {
    try {
        const { id } = req.params;           // ID сообщения из URL
        const { content } = req.body;        // Новый текст из тела запроса
        const userId = req.userId;            // ID текущего пользователя (из токена)
        
        // 1. Проверяем, что сообщение существует и принадлежит пользователю
        const result = await query(
            `UPDATE messages 
             SET content = $1, updated_at = CURRENT_TIMESTAMP, is_edited = true
             WHERE id = $2 AND user_id = $3 AND is_deleted = false
             RETURNING *`,
            [content, id, userId]
        );
        
        // 2. Если сообщение не найдено или не принадлежит пользователю
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Сообщение не найдено' });
        }
        
        // 3. Возвращаем обновлённое сообщение
        res.json({ success: true, message: result.rows[0] });
        
    } catch (error) {
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};
const deleteMessage = async (req, res) => {
    console.log('[DELETE] Delete message request for ID:', req.params.id);
    
    try {
        const { id } = req.params;
        
        // 1. Получаем сообщение
        const messageResult = await query(
            `SELECT * FROM messages WHERE id = $1 AND is_deleted = false`,
            [id]
        );
        
        if (messageResult.rows.length === 0) {
            return res.status(404).json({ error: 'Сообщение не найдено' });
        }
        
        const message = messageResult.rows[0];
        
        // 2. Проверяем права (только автор может удалить)
        if (message.user_id !== req.userId) {
            return res.status(403).json({ error: 'Нет прав для удаления' });
        }
        
        // 3. Получаем вложения
        const attachments = await query(
            `SELECT * FROM message_attachments WHERE message_id = $1`,
            [id]
        );
        
        console.log(`[FILE] Found ${attachments.rows.length} attachments to delete`);
        
        // 4. Удаляем файлы с диска
        const fs = require('fs');
        const path = require('path');
        
        for (const att of attachments.rows) {
            const filePath = path.join(__dirname, '../../', att.file_uri);
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                console.log(`[OK] Deleted file: ${filePath}`);
            } else {
                console.log(`[WARN] File not found: ${filePath}`);
            }
        }
        
        // 5. Удаляем записи о вложениях из БД
        if (attachments.rows.length > 0) {
            await query(`DELETE FROM message_attachments WHERE message_id = $1`, [id]);
            console.log(`[OK] Deleted ${attachments.rows.length} attachment records from DB`);
        }
        
        // 6. Помечаем сообщение как удалённое
        await query(
            `UPDATE messages SET is_deleted = true, deleted_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [id]
        );
        
        // 7. Обновляем last_message_at в чате
        const lastMessage = await query(
            `SELECT created_at FROM messages WHERE chat_id = $1 AND is_deleted = false ORDER BY created_at DESC LIMIT 1`,
            [message.chat_id]
        );
        
        await query(
            `UPDATE chats SET last_message_at = $1 WHERE id = $2`,
            [lastMessage.rows[0]?.created_at || new Date(), message.chat_id]
        );
        
        console.log('[OK] Message deleted successfully');
        
        res.json({ success: true });
        
    } catch (error) {
        console.error('Delete message error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
}; 



const reportMessage = async (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        const reporterId = req.userId;
        if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'Укажите причину жалобы' });
        const message = await query(`SELECT m.*, u.surname, u.name FROM messages m JOIN users u ON m.user_id = u.id WHERE m.id = $1 AND m.is_deleted = false`, [id]);
        if (message.rows.length === 0) return res.status(404).json({ error: 'Сообщение не найдено' });
        const msg = message.rows[0];
        const isParticipant = await query(`SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`, [msg.chat_id, reporterId]);
        if (isParticipant.rows.length === 0) return res.status(403).json({ error: 'Нет доступа к этому чату' });
        const existing = await query(`SELECT id FROM message_reports WHERE message_id = $1 AND reporter_id = $2 AND status IN ('open','reviewed') LIMIT 1`, [id, reporterId]);
        if (existing.rows.length > 0) return res.status(409).json({ error: 'Вы уже отправили жалобу на это сообщение' });
        // Sequence message_reports_id_seq may be owned by postgres in existing DB,
        // so avoid requiring USAGE on it by computing the next id explicitly.
        const nextReportId = await query(`SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM message_reports`);
        const report = await query(`INSERT INTO message_reports (id, message_id, chat_id, reported_user_id, reporter_id, reason) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [nextReportId.rows[0].next_id, id, msg.chat_id, msg.user_id, reporterId, String(reason).trim()]);
        const moderators = await query(`
            SELECT u.id FROM users u JOIN roles ro ON ro.id = u.role_id
            WHERE u.deleted_at IS NULL AND u.status = 'active' AND u.id <> $1
              AND (u.is_super_admin = true OR COALESCE((ro.permissions->'moderation'->>'view')::boolean,false)=true OR COALESCE((ro.permissions->'moderation'->>'manage')::boolean,false)=true OR COALESCE((ro.permissions->>'admin_panel')::boolean,false)=true)
        `, [reporterId]);
        const authorName = `${msg.surname} ${msg.name}`.trim();
        for (const mod of moderators.rows) {
            await query(`INSERT INTO notifications (user_id, category, priority, title, content, link_type, link_id, sender_id)
                         VALUES ($1,'system','high','Жалоба на сообщение',$2,'chat_report',$3,$4)`,
                [mod.id, `Пользователь пожаловался на сообщение от ${authorName}. Причина: ${String(reason).trim()}`, report.rows[0].id, reporterId]);
        }
        res.json({ success: true, message: 'Жалоба отправлена модератору', reportId: report.rows[0].id });
    } catch (error) {
        console.error('Report message error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
};

router.put('/messages/:id', authMiddleware, editMessage);
router.delete('/messages/:id', deleteMessage);
router.post('/messages/:id/report', authMiddleware, reportMessage);
router.post('/messages/:id/pin', authMiddleware, setMessagePinned);
router.delete('/messages/:id/pin', authMiddleware, setMessagePinned);
router.post('/:chatId/messages', authMiddleware, async (req, res) => {
    try {
        const { chatId } = req.params;
        const { content } = req.body;
        
        if (!content || content.trim() === '') {
            return res.status(400).json({ error: 'Сообщение не может быть пустым' });
        }

        const validAttachment = req.app.locals.validAttachment;
        const attachments = Array.isArray(req.body.attachments) ? req.body.attachments.slice(0, 10) : [];
        if (attachments.some(a => !validAttachment || !validAttachment(a))) {
            return res.status(400).json({ error: 'Некорректное вложение' });
        }
        
        // Проверяем, что пользователь участник чата
        const isParticipant = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [chatId, req.userId]
        );
        
        if (isParticipant.rows.length === 0) {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }

        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        
        // Создаем сообщение
        const result = await query(
            `INSERT INTO messages (chat_id, user_id, content) 
             VALUES ($1, $2, $3) RETURNING *`,
            [chatId, req.userId, content.trim()]
        );
        
        const message = result.rows[0];
        
        // Сохраняем вложения с определением типа
        for (const att of attachments) {
            // Определяем тип файла по mime-type или расширению
            let fileType = 'document';
            if (att.mimeType && att.mimeType.startsWith('image/')) {
                fileType = 'image';
            } else if (att.name && att.name.match(/\.(jpg|jpeg|png|gif|webp)$/i)) {
                fileType = 'image';
            }
            
            await query(
                `INSERT INTO message_attachments (message_id, file_uri, file_name, file_size, file_type, mime_type)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [message.id, att.uri, att.name, att.size, fileType, att.mimeType || null]
            );
        }
        
        // Обновляем last_message_at в чате
        await query(
            `UPDATE chats SET last_message_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [chatId]
        );
        
        // Получаем данные пользователя
        const userResult = await query(
            `SELECT surname, name, avatar_uri FROM users WHERE id = $1`,
            [req.userId]
        );
        
        const attachmentsResult = await query(
            `SELECT id, file_uri, file_name, file_size, file_type, mime_type
             FROM message_attachments WHERE message_id = $1 ORDER BY id`,
            [message.id]
        );

        const responseMessage = {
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

        await req.app.locals.broadcastChatMessage?.(responseMessage, req.userId);
        res.status(201).json({ success: true, message: responseMessage });
    } catch (error) {
        console.error('Send message error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
router.get('/unread', authMiddleware, async (req, res) => {
    try {
        const userId = req.userId;
        
        const result = await query(
            `SELECT COUNT(*) as total_unread
             FROM messages m
             JOIN chat_participants cp ON cp.chat_id = m.chat_id AND cp.user_id = $1
             WHERE m.created_at > cp.last_read_at
               AND m.is_deleted = false
               AND m.user_id != $1`,
            [userId]
        );
        
        res.json({ total_unread: parseInt(result.rows[0].total_unread) });
    } catch (error) {
        console.error('Get unread count error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Получение всех групп пользователя
router.get('/folders', authMiddleware, async (req, res) => {
    try {
        const result = await query(
            `SELECT * FROM chat_folders WHERE user_id = $1 ORDER BY created_at ASC`,
            [req.userId]
        );
        res.json({ folders: result.rows });
    } catch (error) {
        console.error('Get folders error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Создание группы
router.post('/folders', authMiddleware, async (req, res) => {
    try {
        const { name } = req.body;
        
        if (!name || name.trim() === '') {
            return res.status(400).json({ error: 'Укажите название группы' });
        }
        
        const result = await query(
            `INSERT INTO chat_folders (user_id, name) VALUES ($1, $2) RETURNING *`,
            [req.userId, name.trim()]
        );
        
        res.status(201).json({ folder: result.rows[0] });
    } catch (error) {
        console.error('Create folder error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Обновление группы
router.put('/folders/:id', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        const { name, icon } = req.body;
        
        // Проверяем, что группа принадлежит пользователю
        const check = await query(
            `SELECT id FROM chat_folders WHERE id = $1 AND user_id = $2`,
            [id, req.userId]
        );
        
        if (check.rows.length === 0) {
            return res.status(404).json({ error: 'Группа не найдена' });
        }
        
        const updates = [];
        const values = [];
        let idx = 1;
        
        if (name !== undefined) {
            updates.push(`name = $${idx++}`);
            values.push(name.trim());
        }
        if (icon !== undefined) {
            updates.push(`icon = $${idx++}`);
            values.push(icon);
        }
        
        updates.push(`updated_at = CURRENT_TIMESTAMP`);
        
        values.push(id);
        
        const result = await query(
            `UPDATE chat_folders SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
            values
        );
        
        res.json({ folder: result.rows[0] });
    } catch (error) {
        console.error('Update folder error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Удаление группы
router.delete('/folders/:id', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        
        // Проверяем, что группа принадлежит пользователю
        const check = await query(
            `SELECT id FROM chat_folders WHERE id = $1 AND user_id = $2`,
            [id, req.userId]
        );
        
        if (check.rows.length === 0) {
            return res.status(404).json({ error: 'Группа не найдена' });
        }
        
        // Удаляем связи чатов с этой группой (чаты не удаляются)
        await query(`DELETE FROM chat_folder_items WHERE folder_id = $1`, [id]);
        
        // Удаляем группу
        await query(`DELETE FROM chat_folders WHERE id = $1`, [id]);
        
        res.json({ success: true });
    } catch (error) {
        console.error('Delete folder error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Получение чатов в группе
router.get('/folders/:id/chats', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        
        const result = await query(
            `SELECT c.*, 
                    (SELECT COUNT(*) FROM messages WHERE chat_id = c.id AND is_deleted = false) as message_count,
                    (SELECT json_build_object(
                        'id', m.id,
                        'content', CASE WHEN m.is_deleted THEN '[Сообщение удалено]' ELSE m.content END,
                        'created_at', m.created_at,
                        'user_id', m.user_id
                     ) FROM messages m 
                     WHERE m.chat_id = c.id AND m.is_deleted = false 
                     ORDER BY m.created_at DESC LIMIT 1) as last_message
             FROM chats c
             INNER JOIN chat_folder_items fi ON fi.chat_id = c.id
             WHERE fi.folder_id = $1
             ORDER BY c.last_message_at DESC`,
            [id]
        );
        
        const chats = result.rows;
        
        // Для личных чатов подставляем имя собеседника
        for (const chat of chats) {
            if (!chat.is_group && !chat.name) {
                const participants = await query(
                    `SELECT u.surname, u.name
                     FROM users u
                     JOIN chat_participants cp ON cp.user_id = u.id
                     WHERE cp.chat_id = $1 AND u.id != $2`,
                    [chat.id, req.userId]
                );
                if (participants.rows[0]) {
                    const p = participants.rows[0];
                    chat.name = `${p.surname} ${p.name}`;
                }
            }
        }
        
        res.json({ chats });
    } catch (error) {
        console.error('Get folder chats error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

// Добавление чата в группу
router.post('/folders/:folderId/chats/:chatId', authMiddleware, async (req, res) => {
    try {
        const { folderId, chatId } = req.params;
        
        console.log('Adding chat to folder:', { folderId, chatId, userId: req.userId });
        
        // 1. Проверяем, что папка существует и принадлежит пользователю
        const folderCheck = await query(
            'SELECT id FROM chat_folders WHERE id = $1 AND user_id = $2',
            [folderId, req.userId]
        );
        
        if (folderCheck.rows.length === 0) {
            return res.status(404).json({ error: 'Папка не найдена' });
        }
        
        // 2. Проверяем, что пользователь участник чата
        const chatCheck = await query(
            'SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2',
            [chatId, req.userId]
        );
        
        if (chatCheck.rows.length === 0) {
            return res.status(403).json({ error: 'Нет доступа к чату' });
        }
        
        // 3. Добавляем чат в папку
        await query(
            'INSERT INTO chat_folder_items (folder_id, chat_id) VALUES ($1, $2) ON CONFLICT (folder_id, chat_id) DO NOTHING',
            [folderId, chatId]
        );
        
        console.log('Chat added to folder successfully');
        res.json({ success: true });
        
    } catch (error) {
        console.error('Add chat to folder error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
// Удаление чата из группы
router.delete('/folders/:folderId/chats/:chatId', authMiddleware, async (req, res) => {
    try {
        const { folderId, chatId } = req.params;
        
        await query(
            `DELETE FROM chat_folder_items WHERE folder_id = $1 AND chat_id = $2`,
            [folderId, chatId]
        );
        
        res.json({ success: true });
    } catch (error) {
        console.error('Remove chat from folder error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});








// Маршрут для загрузки файла

router.get('/:id', getChatById);
router.post('/:id/read', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        if (!await isChatMember(id, req.userId)) {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }
        if (await isHiddenSuperAdminChat(id, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        await query(
            `UPDATE chat_participants SET last_read_at = CURRENT_TIMESTAMP 
             WHERE chat_id = $1 AND user_id = $2`,
            [id, req.userId]
        );
        res.json({ success: true });
    } catch (error) {
        console.error('Mark as read error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
;  






module.exports = router;


// =====================================================
// Настройки чата и права участников (аналог телеграма)
// =====================================================

const chatRoleExpression = `CASE WHEN c.created_by = $2 THEN 'owner' ELSE COALESCE(cp.role, 'member') END`;

const getChatRole = async (chatId, userId) => {
    const r = await query(
        `SELECT ${chatRoleExpression} AS role
         FROM chats c
         JOIN chat_participants cp ON cp.chat_id = c.id AND cp.user_id = $2
         WHERE c.id = $1`,
        [chatId, userId]
    );
    return r.rows[0]?.role || null;
};

const isChatParticipant = async (chatId, userId) => {
    const r = await query(
        `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
        [chatId, userId]
    );
    return r.rows.length > 0;
};

router.get('/:id/settings', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        if (!await isChatParticipant(chatId, req.userId)) {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        const chatResult = await query(
            `SELECT c.id, c.name, c.avatar_uri, c.is_group, c.created_by,
                    ${chatRoleExpression} AS my_role
             FROM chats c
             JOIN chat_participants cp ON cp.chat_id = c.id AND cp.user_id = $2
             WHERE c.id = $1`,
            [chatId, req.userId]
        );
        const participantsResult = await query(
            `SELECT u.id, u.surname, u.name, u.avatar_uri, u.status,
                    CASE WHEN c.created_by = u.id THEN 'owner' ELSE COALESCE(cp.role, 'member') END AS role,
                    c.created_by
             FROM chat_participants cp
             JOIN chats c ON c.id = cp.chat_id
             JOIN users u ON u.id = cp.user_id
             WHERE cp.chat_id = $1
             ORDER BY CASE WHEN c.created_by = u.id THEN 0 WHEN cp.role = 'admin' THEN 1 ELSE 2 END,
                      u.surname, u.name`,
            [chatId]
        );
        res.json({
            chat: chatResult.rows[0],
            participants: participantsResult.rows.map(p => ({
                ...p,
                display_name: `${p.surname} ${p.name}`.trim(),
                is_owner: p.id === p.created_by,
                is_me: p.id === req.userId
            }))
        });
    } catch (error) {
        console.error('Get chat settings error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.patch('/:id/settings', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const role = await getChatRole(chatId, req.userId);
        if (role !== 'owner') {
            return res.status(403).json({ error: 'Название и аватар чата может менять только владелец' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        const { name, avatar_uri } = req.body;
        if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
            return res.status(400).json({ error: 'Укажите название чата' });
        }
        if (avatar_uri !== undefined && avatar_uri !== null && typeof avatar_uri !== 'string') {
            return res.status(400).json({ error: 'Некорректный аватар чата' });
        }
        const before = await query(`SELECT name, avatar_uri FROM chats WHERE id = $1`, [chatId]);
        await query(
            `UPDATE chats SET
                name = COALESCE($2, name),
                avatar_uri = CASE WHEN $3::boolean THEN $4 ELSE avatar_uri END
             WHERE id = $1`,
            [chatId, name?.trim() || null, avatar_uri !== undefined, avatar_uri]
        );
        req.audit.action = 'UPDATE chat settings';
        req.audit.oldData = before.rows[0] || null;
        req.audit.newData = { name: name?.trim() || before.rows[0]?.name, avatar_uri };
        res.json({ success: true });
    } catch (error) {
        console.error('Update chat settings error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.post('/:id/avatar', authMiddleware, upload.single('avatar'), async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const role = await getChatRole(chatId, req.userId);
        if (role !== 'owner') {
            return res.status(403).json({ error: 'Аватар чата может менять только владелец' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        if (!req.file) return res.status(400).json({ error: 'Выберите изображение' });
        if (!String(req.file.mimetype || '').startsWith('image/')) {
            return res.status(400).json({ error: 'Можно загрузить только изображение' });
        }
        const avatarUri = `/uploads/chat-files/${req.file.filename}`;
        const before = await query(`SELECT avatar_uri FROM chats WHERE id = $1`, [chatId]);
        await query(`UPDATE chats SET avatar_uri = $2 WHERE id = $1`, [chatId, avatarUri]);
        req.audit.action = 'UPDATE chat avatar';
        req.audit.oldData = before.rows[0] || null;
        req.audit.newData = { avatar_uri: avatarUri };
        res.json({ success: true, avatar_uri: avatarUri });
    } catch (error) {
        console.error('Upload chat avatar error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.post('/:id/participants', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const role = await getChatRole(chatId, req.userId);
        if (role !== 'owner' && role !== 'admin') {
            return res.status(403).json({ error: 'Добавлять участников может только владелец или администратор чата' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        const chat = await query(`SELECT is_group FROM chats WHERE id = $1`, [chatId]);
        if (!chat.rows.length) return res.status(404).json({ error: 'Чат не найден' });
        if (!chat.rows[0].is_group) {
            return res.status(403).json({ error: 'В личный чат нельзя добавлять участников' });
        }
        const { userIds } = req.body;
        if (!Array.isArray(userIds) || !userIds.length) {
            return res.status(400).json({ error: 'Выберите пользователей' });
        }
        const ids = [...new Set(userIds.map(Number))].filter(id => Number.isInteger(id) && id > 0);
        if (!ids.length) {
            return res.status(400).json({ error: 'Выберите пользователей' });
        }
        // Системного администратора нельзя добавить в чат (он невидим).
        if (!isSuperAdminRequester(req)) {
            const superTarget = await query(
                `SELECT 1 FROM users
                 WHERE id = ANY($1::int[]) AND is_super_admin = true AND deleted_at IS NULL`,
                [ids]
            );
            if (superTarget.rows.length > 0) {
                return res.status(404).json({ error: 'Пользователь не найден' });
            }
        }
        for (const uid of ids) {
            await query(
                `INSERT INTO chat_participants (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
                [chatId, uid]
            );
        }
        req.audit.action = 'ADD chat participants';
        req.audit.newData = { chat_id: chatId, user_ids: ids };
        res.json({ success: true });
    } catch (error) {
        console.error('Add chat participants error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.patch('/:id/participants/:userId/role', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const targetId = parseInt(req.params.userId);
        const { role } = req.body;
        if (!['admin', 'member'].includes(role)) {
            return res.status(400).json({ error: 'Некорректная роль' });
        }
        const myRole = await getChatRole(chatId, req.userId);
        if (myRole !== 'owner') {
            return res.status(403).json({ error: 'Роли участников назначает только владелец чата' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        if (!isSuperAdminRequester(req) && await isSuperAdminId(targetId)) {
            return res.status(404).json({ error: 'Участник не найден' });
        }
        const target = await query(
            `SELECT c.created_by FROM chat_participants cp
             JOIN chats c ON c.id = cp.chat_id
             WHERE cp.chat_id = $1 AND cp.user_id = $2`,
            [chatId, targetId]
        );
        if (!target.rows.length) return res.status(404).json({ error: 'Участник не найден' });
        if (target.rows[0].created_by === targetId) {
            return res.status(400).json({ error: 'Нельзя менять роль владельца чата' });
        }
        await query(
            `UPDATE chat_participants SET role = $3 WHERE chat_id = $1 AND user_id = $2`,
            [chatId, targetId, role]
        );
        req.audit.action = role === 'admin' ? 'PROMOTE chat participant' : 'DEMOTE chat participant';
        req.audit.newData = { chat_id: chatId, user_id: targetId, role };
        res.json({ success: true });
    } catch (error) {
        console.error('Change participant role error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.patch('/:id/owner', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const targetId = parseInt(req.body.targetUserId);
        const myRole = await getChatRole(chatId, req.userId);
        if (myRole !== 'owner') {
            return res.status(403).json({ error: 'Передать чат может только владелец' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        if (!isSuperAdminRequester(req) && await isSuperAdminId(targetId)) {
            return res.status(404).json({ error: 'Участник не найден' });
        }
        const target = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [chatId, targetId]
        );
        if (!target.rows.length) return res.status(404).json({ error: 'Участник не найден' });
        await query(
            `UPDATE chats SET created_by = $2 WHERE id = $1`,
            [chatId, targetId]
        );
        await query(
            `UPDATE chat_participants SET role = CASE WHEN user_id = $2 THEN 'owner' ELSE 'member' END
             WHERE chat_id = $1 AND (user_id = $2 OR user_id = $3)`,
            [chatId, targetId, req.userId]
        );
        req.audit.action = 'TRANSFER chat ownership';
        req.audit.newData = { chat_id: chatId, new_owner_id: targetId };
        res.json({ success: true });
    } catch (error) {
        console.error('Transfer chat ownership error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.delete('/:id/participants/:userId', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const targetId = parseInt(req.params.userId);
        if (targetId === req.userId) {
            if (!await isChatParticipant(chatId, req.userId)) {
                return res.status(403).json({ error: 'Нет доступа к этому чату' });
            }
        } else {
            const role = await getChatRole(chatId, req.userId);
            if (role !== 'owner' && role !== 'admin') {
                return res.status(403).json({ error: 'Удалять участников может только владелец или администратор чата' });
            }
        }
        const chat = await query(`SELECT created_by FROM chats WHERE id = $1`, [chatId]);
        if (!chat.rows.length) return res.status(404).json({ error: 'Чат не найден' });
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        if (!isSuperAdminRequester(req) && await isSuperAdminId(targetId)) {
            return res.status(404).json({ error: 'Участник не найден' });
        }
        if (chat.rows[0].created_by === targetId) {
            return res.status(400).json({ error: 'Владельца чата нельзя удалить. Сначала передайте чат другому участнику.' });
        }
        await query(`DELETE FROM chat_participants WHERE chat_id = $1 AND user_id = $2`, [chatId, targetId]);
        req.audit.action = targetId === req.userId ? 'LEAVE chat' : 'REMOVE chat participant';
        req.audit.newData = { chat_id: chatId, user_id: targetId };
        res.json({ success: true });
    } catch (error) {
        console.error('Remove chat participant error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});

router.delete('/:id', authMiddleware, async (req, res) => {
    try {
        const chatId = parseInt(req.params.id);
        const role = await getChatRole(chatId, req.userId);
        if (role !== 'owner') {
            return res.status(403).json({ error: 'Удалить чат может только его владелец' });
        }
        if (await isHiddenSuperAdminChat(chatId, req)) {
            return res.status(404).json({ error: 'Чат не найден' });
        }
        await query(`DELETE FROM chats WHERE id = $1`, [chatId]);
        req.audit.action = 'DELETE chat';
        req.audit.newData = { chat_id: chatId };
        res.json({ success: true });
    } catch (error) {
        console.error('Delete chat error:', error);
        res.status(500).json({ error: 'Внутренняя ошибка сервера' });
    }
});
