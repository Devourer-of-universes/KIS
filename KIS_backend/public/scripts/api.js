// API клиент для работы с бэкендом
const API_URL = `${window.location.origin}/api`;

// Хранилище токена
let authToken = localStorage.getItem('token');

const ACTIVITY_STORAGE_KEY = 'kisLastUserActivityAt';
const PING_STORAGE_KEY = 'kisLastSessionPingAt';

// Сохранение токена
function setToken(token) {
    authToken = token;
    if (token) {
        localStorage.setItem('token', token);
        localStorage.setItem(ACTIVITY_STORAGE_KEY, String(Date.now()));
    } else {
        localStorage.removeItem('token');
        localStorage.removeItem(ACTIVITY_STORAGE_KEY);
        localStorage.removeItem(PING_STORAGE_KEY);
    }
}

// Базовый запрос с авторизацией
 async function request(endpoint, options = {}) {
    const url = `${API_URL}${endpoint}`;
    const isLoginRequest = endpoint === '/auth/login';
    const headers = {
        'Content-Type': 'application/json',
        ...options.headers
    };
    
    if (authToken) {
        headers['Authorization'] = `Bearer ${authToken}`;
    }
    
    try {
        const response = await fetch(url, {
            ...options,
            headers
        });
        
        const data = await response.json();
        
        if (!response.ok) {
            // Если аккаунт заблокирован
            if (response.status === 403 && data.error && data.error.includes('заблокирована')) {
                if (!isLoginRequest) {
                    setToken(null);
                    window.location.href = '/html/login.html?error=blocked';
                }
                return Promise.reject(new Error(data.error));
            }
            
            // Если неавторизован
            if (response.status === 401) {
                // Ошибка ввода логина/пароля — это не истёкшая сессия.
                // Показываем серверное сообщение и остаёмся на форме входа.
                if (isLoginRequest) {
                    return Promise.reject(new Error(data.error || 'Неверный логин или пароль'));
                }
                setToken(null);
                if (!window.location.pathname.includes('/login.html')) {
                    window.location.href = '/html/login.html?error=unauthorized';
                }
                return Promise.reject(new Error('Сессия истекла. Пожалуйста, войдите заново.'));
            }
            
            throw new Error(data.error || 'Request failed');
        }
        
        return data;
    } catch (error) {
        console.error('Request error:', error);
        throw error;
    }
}

// API методы
const api = {
    auth: {
        register: (userData) => request('/auth/register', {
            method: 'POST',
            body: JSON.stringify(userData)
        }),
        
        login:  async (emailOrUsername, password) => {
            try {
                const result = await request('/auth/login', {
                    method: 'POST',
                    body: JSON.stringify({ emailOrUsername, password })
                });
                if (result.token) {
                    setToken(result.token);
                }
                return result;
            } catch (error) {
                // Пробрасываем ошибку дальше
                throw error;
            }
        },
        
        logout: async () => {
            try {
                await request('/auth/logout', { method: 'POST' });
            } finally {
                // Токен удаляем только после запроса, иначе Authorization не будет отправлен.
                setToken(null);
            }
        },
        
        getMe: () => request('/auth/me')
    },
    
    users: {
        getAll: (search = '') => request(`/users${search ? `?search=${search}` : ''}`),
        getById: (id) => request(`/users/${id}`),
        getContacts: () => request('/users/contacts'),
        addContact: (userId) => request(`/users/contacts/${userId}`, { method: 'POST' }),
        removeContact: (userId) => request(`/users/contacts/${userId}`, { method: 'DELETE' })
    },
    
    chats: {
        getAll: () => request('/chats'),
        getById: (chatId) => request(`/chats/${chatId}`),
        create: (userIds, name = null, isGroup = false) => request('/chats', {
            method: 'POST',
            body: JSON.stringify({ userIds, name, isGroup })
        }),
        getMessages: (chatId, limit = 50, offset = 0) => 
            request(`/chats/${chatId}/messages?limit=${limit}&offset=${offset}`),
        getPinnedMessages: (chatId) => request(`/chats/${chatId}/pinned-messages`),
        pinMessage: (messageId) => request(`/chats/messages/${messageId}/pin`, { method: 'POST' }),
        unpinMessage: (messageId) => request(`/chats/messages/${messageId}/pin`, { method: 'DELETE' }),
        sendMessage: (chatId, content) => request(`/chats/${chatId}/messages`, {
            method: 'POST',
            body: JSON.stringify({ content })
        }),
        getSettings: (chatId) => request(`/chats/${chatId}/settings`),
        updateSettings: (chatId, data) => request(`/chats/${chatId}/settings`, {
            method: 'PATCH',
            body: JSON.stringify(data)
        }),
        addParticipants: (chatId, userIds) => request(`/chats/${chatId}/participants`, {
            method: 'POST',
            body: JSON.stringify({ userIds })
        }),
        setParticipantRole: (chatId, userId, role) => request(`/chats/${chatId}/participants/${userId}/role`, {
            method: 'PATCH',
            body: JSON.stringify({ role })
        }),
        setOwner: (chatId, targetUserId) => request(`/chats/${chatId}/owner`, {
            method: 'PATCH',
            body: JSON.stringify({ targetUserId })
        }),
        removeParticipant: (chatId, userId) => request(`/chats/${chatId}/participants/${userId}`, {
            method: 'DELETE'
        }),
        deleteChat: (chatId) => request(`/chats/${chatId}`, { method: 'DELETE' })
    }
};

// Проверяем токен при загрузке
if (authToken) {
    api.auth.getMe().catch(() => {
        setToken(null);
    });
}