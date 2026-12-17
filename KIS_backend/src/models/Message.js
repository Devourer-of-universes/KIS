const { query, transaction } = require('../config/database');
const User = require('./User');

class Message {
    // Создание сообщения
    static async create(chatId, userId, content, attachments = []) {
        return await transaction(async (client) => {
            // Создаем сообщение
            const messageResult = await client.query(
                `INSERT INTO messages (chat_id, user_id, content) 
                 VALUES ($1, $2, $3) RETURNING *`,
                [chatId, userId, content]
            );
            const message = messageResult.rows[0];

            // Добавляем вложения
            for (const attachment of attachments) {
                await client.query(
                    `INSERT INTO message_attachments (message_id, file_uri, file_name, file_size, file_type, mime_type)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [message.id, attachment.uri, attachment.name, attachment.size, attachment.type, attachment.mimeType]
                );
            }

            // Обновляем last_message_at в чате
            await client.query(
                `UPDATE chats SET last_message_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [chatId]
            );

            return message;
        });
    }

    // Получение сообщений чата (с пагинацией)
    static async getChatMessages(chatId, userId, limit = 50, offset = 0) {
        // Проверяем, что пользователь участник чата
        const participantCheck = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [chatId, userId]
        );
        if (participantCheck.rows.length === 0) {
            throw new Error('Access denied');
        }

        const result = await query(
        `SELECT 
            m.id, m.chat_id, m.user_id, 
            CASE WHEN m.is_deleted THEN '[Сообщение удалено]' ELSE m.content END as content,
            m.created_at, m.updated_at, m.is_edited, m.is_deleted,
            m.is_pinned, m.pinned_at, m.pinned_by,
            m.readers,  -- ← Добавляем
            u.surname, u.name, u.avatar_uri,
            COALESCE(
                (SELECT json_agg(json_build_object(
                    'id', a.id,
                    'file_uri', a.file_uri,
                    'file_name', a.file_name,
                    'file_size', a.file_size,
                    'file_type', a.file_type
                )) FROM message_attachments a WHERE a.message_id = m.id),
                '[]'::json
            ) as attachments
         FROM messages m
         JOIN users u ON m.user_id = u.id
         WHERE m.chat_id = $1 AND m.is_deleted = false
         ORDER BY m.created_at DESC
         LIMIT $2 OFFSET $3`,
        [chatId, limit, offset]
    );
    
    return result.rows.reverse();
    }

    // Список закреплённых сообщений чата (доступен всем участникам)
    static async getPinnedMessages(chatId, userId, limit = 50) {
        const participantCheck = await query(
            `SELECT 1 FROM chat_participants WHERE chat_id = $1 AND user_id = $2`,
            [chatId, userId]
        );
        if (participantCheck.rows.length === 0) {
            throw new Error('Access denied');
        }

        const result = await query(
            `SELECT
                m.id, m.chat_id, m.user_id,
                CASE WHEN m.is_deleted THEN '[Сообщение удалено]' ELSE m.content END as content,
                m.created_at, m.updated_at, m.is_edited, m.is_deleted,
                m.is_pinned, m.pinned_at, m.pinned_by,
                u.surname, u.name, u.avatar_uri,
                COALESCE(
                    (SELECT json_agg(json_build_object(
                        'id', a.id,
                        'file_uri', a.file_uri,
                        'file_name', a.file_name,
                        'file_size', a.file_size,
                        'file_type', a.file_type
                    )) FROM message_attachments a WHERE a.message_id = m.id),
                    '[]'::json
                ) as attachments
             FROM messages m
             JOIN users u ON m.user_id = u.id
             WHERE m.chat_id = $1 AND m.is_pinned = true AND m.is_deleted = false
             ORDER BY m.pinned_at DESC NULLS LAST, m.id DESC
             LIMIT $2`,
            [chatId, limit]
        );
        return result.rows;
    }

    // Закрепление/открепление сообщения. Проверяем и сообщение, и участие в чате.
    static async setPinned(messageId, userId, isPinned) {
        return await transaction(async (client) => {
            const messageResult = await client.query(
                `SELECT m.id, m.chat_id, m.is_pinned, m.pinned_at, m.pinned_by
                 FROM messages m
                 JOIN chat_participants cp ON cp.chat_id = m.chat_id AND cp.user_id = $2
                 WHERE m.id = $1 AND m.is_deleted = false
                 FOR UPDATE OF m`,
                [messageId, userId]
            );
            const message = messageResult.rows[0];
            if (!message) return null;

            if (isPinned) {
                const result = await client.query(
                    `UPDATE messages
                     SET is_pinned = true, pinned_at = COALESCE(pinned_at, CURRENT_TIMESTAMP), pinned_by = $2
                     WHERE id = $1
                     RETURNING id, chat_id, is_pinned, pinned_at, pinned_by`,
                    [messageId, userId]
                );
                return result.rows[0];
            }

            const result = await client.query(
                `UPDATE messages
                 SET is_pinned = false, pinned_at = NULL, pinned_by = NULL
                 WHERE id = $1
                 RETURNING id, chat_id, is_pinned, pinned_at, pinned_by`,
                [messageId]
            );
            return result.rows[0];
        });
    }

    // Редактирование сообщения
    static async edit(messageId, userId, newContent) {
        const result = await query(
            `UPDATE messages 
             SET content = $1, updated_at = CURRENT_TIMESTAMP, is_edited = true
             WHERE id = $2 AND user_id = $3 AND is_deleted = false
             RETURNING *`,
            [newContent, messageId, userId]
        );
        return result.rows[0];
    }

    // Удаление сообщения (soft delete)
    static async delete(messageId, userId) {
        const result = await query(
            `UPDATE messages 
             SET is_deleted = true, deleted_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND user_id = $2 AND is_deleted = false
             RETURNING *`,
            [messageId, userId]
        );
        
        if (result.rows[0]) {
            // Создаем уведомление для админов
            const admins = await User.getAdmins();
            const message = result.rows[0];
            
            for (const admin of admins) {
                await query(
                    `INSERT INTO notifications (user_id, type, title, content, data)
                     VALUES ($1, 'deleted_message', 'Сообщение удалено', 
                             'Пользователь удалил сообщение', 
                             $2)`,
                    [admin.id, JSON.stringify({
                        messageId: message.id,
                        originalContent: message.content,
                        chatId: message.chat_id,
                        deletedBy: userId
                    })]
                );
            }
        }
        
        return result.rows[0];
    }

    // Жалоба на сообщение
    static async report(messageId, reporterId, reason) {
        const message = await query(
            `SELECT m.*, u.surname, u.name
             FROM messages m
             JOIN users u ON m.user_id = u.id
             WHERE m.id = $1 AND m.is_deleted = false`,
            [messageId]
        );
        if (message.rows.length === 0) throw new Error('Message not found');
        const msg = message.rows[0];
        const report = await query(
            `INSERT INTO message_reports (message_id, chat_id, reported_user_id, reporter_id, reason)
             VALUES ($1,$2,$3,$4,$5) RETURNING id`,
            [messageId, msg.chat_id, msg.user_id, reporterId, reason]
        );
        const moderators = await query(`
            SELECT u.id FROM users u JOIN roles ro ON ro.id=u.role_id
            WHERE u.deleted_at IS NULL AND u.status='active' AND u.id <> $1
              AND (u.is_super_admin=true OR COALESCE((ro.permissions->'moderation'->>'view')::boolean,false)=true OR COALESCE((ro.permissions->'moderation'->>'manage')::boolean,false)=true OR COALESCE((ro.permissions->>'admin_panel')::boolean,false)=true)
        `, [reporterId]);
        for (const mod of moderators.rows) {
            await query(
                `INSERT INTO notifications (user_id, category, priority, title, content, link_type, link_id, sender_id)
                 VALUES ($1,'system','high','Жалоба на сообщение',$2,'chat_report',$3,$4)`,
                [mod.id, `Жалоба на сообщение от ${msg.surname} ${msg.name}. Причина: ${reason}`, report.rows[0].id, reporterId]
            );
        }
        return { success: true, reportId: report.rows[0].id };
    }

    // Поиск сообщений
    static async search(userId, query_text, limit = 50) {
        const result = await query(
            `SELECT m.id, m.chat_id, m.content, m.created_at,
                    c.name as chat_name, c.is_group,
                    u.surname, u.name
             FROM messages m
             JOIN chat_participants cp ON cp.chat_id = m.chat_id AND cp.user_id = $1
             JOIN chats c ON c.id = m.chat_id
             JOIN users u ON m.user_id = u.id
             WHERE m.content ILIKE $2 AND m.is_deleted = false
             ORDER BY m.created_at DESC
             LIMIT $3`,
            [userId, `%${query_text}%`, limit]
        );
        return result.rows;
    }
    static async markAsRead(messageId, userId) {
    return await transaction(async (client) => {
        // Проверяем, что сообщение существует
        const message = await client.query(
            `SELECT readers FROM messages WHERE id = $1 AND is_deleted = false`,
            [messageId]
        );
        
        if (message.rows.length === 0) {
            throw new Error('Message not found');
        }
        
        const readers = message.rows[0].readers || [];
        const alreadyRead = readers.some(r => r.user_id === userId);
        
        if (!alreadyRead) {
            const newReader = {
                user_id: userId,
                read_at: new Date().toISOString()
            };
            
            // Добавляем нового читателя
            await client.query(
                `UPDATE messages 
                 SET readers = readers || $1::jsonb 
                 WHERE id = $2`,
                [JSON.stringify([newReader]), messageId]
            );
        }
        
        return true;
    });
}
}

module.exports = Message;