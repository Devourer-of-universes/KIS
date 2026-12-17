const Message = require('../models/Message');
const { validateMessage, validateReport } = require('../utils/validators');

// Отправка сообщения
const sendMessage = async (req, res) => {
    try {
        const { chatId } = req.params;
        const { content, attachments } = req.body;
        
        const { error } = validateMessage({ content, attachments });
        if (error) {
            return res.status(400).json({ error: error.details[0].message });
        }
        
        const message = await Message.create(parseInt(chatId), req.userId, content, attachments || []);
        
        res.status(201).json({ success: true, message });
    } catch (error) {
        console.error('Send message error:', error);
        res.status(500).json({ error: 'Ошибка отправки сообщения' });
    }
};

// Редактирование сообщения
const editMessage = async (req, res) => {
    try {
        const { id } = req.params;
        const { content } = req.body;
        
        if (!content || content.trim().length === 0) {
            return res.status(400).json({ error: 'Содержание сообщения не может быть пустым' });
        }
        
        const message = await Message.edit(parseInt(id), req.userId, content);
        
        if (!message) {
            return res.status(404).json({ error: 'Сообщение не найдено или у вас нет прав' });
        }
        
        res.json({ success: true, message });
    } catch (error) {
        console.error('Edit message error:', error);
        res.status(500).json({ error: 'Ошибка редактирования сообщения' });
    }
};

// Удаление сообщения
const deleteMessage = async (req, res) => {
    try {
        const { id } = req.params;
        
        const message = await Message.delete(parseInt(id), req.userId);
        
        if (!message) {
            return res.status(404).json({ error: 'Сообщение не найдено или у вас нет прав' });
        }
        
        res.json({ success: true });
    } catch (error) {
        console.error('Delete message error:', error);
        res.status(500).json({ error: 'Ошибка удаления сообщения' });
    }
};

// Жалоба на сообщение
const reportMessage = async (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        
        const { error } = validateReport({ reason });
        if (error) {
            return res.status(400).json({ error: error.details[0].message });
        }
        
        await Message.report(parseInt(id), req.userId, reason);
        
        res.json({ success: true, message: 'Жалоба отправлена администратору' });
    } catch (error) {
        console.error('Report message error:', error);
        if (error.message === 'Message not found') {
            return res.status(404).json({ error: 'Сообщение не найдено' });
        }
        res.status(500).json({ error: 'Ошибка отправки жалобы' });
    }
};

// Получение закреплённых сообщений чата
const getPinnedMessages = async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit) || 50, 100);
        const messages = await Message.getPinnedMessages(parseInt(req.params.id), req.userId, limit);
        res.json({ messages });
    } catch (error) {
        console.error('Get pinned messages error:', error);
        if (error.message === 'Access denied') {
            return res.status(403).json({ error: 'Нет доступа к этому чату' });
        }
        res.status(500).json({ error: 'Ошибка получения закреплённых сообщений' });
    }
};

// Закрепление/открепление сообщения (доступно каждому участнику чата)
const setMessagePinned = async (req, res) => {
    try {
        const isPinned = req.body?.isPinned !== false && req.method !== 'DELETE';
        const message = await Message.setPinned(parseInt(req.params.id), req.userId, isPinned);

        if (!message) {
            return res.status(404).json({ error: 'Сообщение не найдено или у вас нет доступа к чату' });
        }

        req.app.locals.broadcastChatPin?.(message, req.userId);
        res.json({ success: true, message });
    } catch (error) {
        console.error('Pin message error:', error);
        res.status(500).json({ error: 'Ошибка изменения закрепления' });
    }
};

// Поиск сообщений
const searchMessages = async (req, res) => {
    try {
        const { q } = req.query;
        const limit = parseInt(req.query.limit) || 50;
        
        if (!q || q.length < 2) {
            return res.status(400).json({ error: 'Введите минимум 2 символа для поиска' });
        }
        
        const messages = await Message.search(req.userId, q, limit);
        res.json({ messages });
    } catch (error) {
        console.error('Search messages error:', error);
        res.status(500).json({ error: 'Ошибка поиска' });
    }
};

module.exports = {
    sendMessage,
    editMessage,
    deleteMessage,
    reportMessage,
    getPinnedMessages,
    setMessagePinned,
    searchMessages
};