// profile.js — страница профиля и настроек пользователя

(function () {
    'use strict';

    const DEFAULT_AVATAR = '../materials/avatar_for_profile.png';
    const TAB_ORDER = ['profile', 'notifications', 'appearance', 'security'];
    const TAB_ALIASES = { settings: 'notifications' };
    const NOTE_ICON = '/materials/icons8-закладка-лента-120.png';

    const MAX_VISIBLE_SESSIONS = 8;

    const NOTIFY_FIELDS = [
        ['notify_new_tasks', 'new_tasks', true],
        ['notify_doc_status', 'doc_status_change', true],
        ['notify_deadline', 'deadline_reminder', true],
        ['notify_internal', 'internal_notifications', true],
        ['notify_email', 'email_notifications', false]
    ];

    const state = {
        user: null,
        editing: false,
        notes: [],
        currentSessionId: null,
        redirecting: false,
        notificationTimer: null
    };

    // =====================================================
    // ОБЩИЕ ФУНКЦИИ
    // =====================================================

    function getToken() {
        return localStorage.getItem('token');
    }

    function redirectToLogin() {
        if (state.redirecting) return;
        state.redirecting = true;
        localStorage.removeItem('token');
        window.location.href = '/html/login.html';
    }

    async function apiFetch(url, options = {}) {
        const headers = Object.assign({}, options.headers || {}, {
            'Authorization': `Bearer ${getToken()}`
        });

        const response = await fetch(url, Object.assign({}, options, { headers }));
        if (response.status === 401) {
            redirectToLogin();
            throw new Error('unauthorized');
        }
        return response;
    }

    function setText(id, value) {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    }

    function formatDate(value) {
        if (!value) return '—';
        const dateOnly = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const date = dateOnly
            ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
            : new Date(value);
        if (Number.isNaN(date.getTime())) return '—';
        return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
    }

    function formatDateTime(value) {
        if (!value) return '—';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '—';
        return date.toLocaleString('ru-RU', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function formatRelativeTime(value) {
        if (!value) return 'Неизвестно';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return 'Неизвестно';

        const diffMinutes = Math.floor((Date.now() - date.getTime()) / 60000);
        if (diffMinutes < 1) return 'Только что';
        if (diffMinutes < 60) return `${diffMinutes} мин назад`;

        const diffHours = Math.floor(diffMinutes / 60);
        if (diffHours < 24) return `${diffHours} ч назад`;

        const diffDays = Math.floor(diffHours / 24);
        if (diffDays < 30) return `${diffDays} дн. назад`;

        return formatDate(value);
    }

    function showToast(message, type = 'info') {
        const normalizedType = ['success', 'error', 'warning'].includes(type) ? type : 'info';
        const icons = {
            success: '/materials/icons8-успех-96.png',
            error: '/materials/icons8-ошибка-96.png',
            warning: '/materials/icons8-предупреждение-96.png',
            info: '/materials/icons8-информация-96.png'
        };

        document.querySelectorAll('.toast-notification').forEach(oldToast => oldToast.remove());

        const toast = document.createElement('div');
        toast.className = `toast-notification ${normalizedType}`;
        toast.setAttribute('role', normalizedType === 'error' ? 'alert' : 'status');
        toast.innerHTML = `
            <span class="toast-icon-container ${normalizedType}">
                <img src="${icons[normalizedType]}" class="toast-icon" alt="">
            </span>
            <span class="toast-message"></span>
        `;
        toast.querySelector('.toast-message').textContent = message;

        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 3200);
    }

    function applyAvatarImage(img, src) {
        if (!img) return;
        img.onerror = function () {
            this.onerror = null;
            this.src = DEFAULT_AVATAR;
        };
        img.src = src || DEFAULT_AVATAR;
    }

    function updateAvatars(avatarUri) {
        const src = avatarUri || DEFAULT_AVATAR;
        ['profileAvatar', 'profileAvatarCard'].forEach(id => {
            applyAvatarImage(document.getElementById(id), src);
        });
        document.querySelectorAll('.user-avatar img, .dropdown-avatar img').forEach(img => {
            applyAvatarImage(img, src);
        });
    }

    // =====================================================
    // ПРОФИЛЬ
    // =====================================================

    async function loadProfileData(options = {}) {
        const loadExtras = options.extras !== false;
        try {
            const response = await apiFetch('/api/auth/me');
            if (!response.ok) {
                showToast('Не удалось загрузить профиль', 'error');
                return;
            }

            const data = await response.json();
            const user = data.user;
            if (!user) return;

            state.user = user;
            renderProfile(user);

            if (loadExtras) {
                loadProfileStats();
                loadProfileNotes();
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Error loading profile:', error);
                showToast('Ошибка загрузки профиля', 'error');
            }
        }
    }

    function renderProfile(user) {
        updateAvatars(user.avatar_uri);

        const fullName = [user.surname, user.name, user.patronymic]
            .filter(Boolean)
            .join(' ')
            .trim() || user.username || '—';
        setText('profileFullName', fullName);

        let roleText = 'Пользователь';
        if (user.is_super_admin) {
            roleText = 'Системный администратор';
        } else if (typeof roleDisplayName === 'function') {
            roleText = roleDisplayName({ id: user.role_id, name: user.role_name });
        } else if (Number(user.role_id) === 1) {
            roleText = 'Администратор';
        }
        setText('profileRole', roleText);

        const statusBadge = document.getElementById('profileStatusBadge');
        const statusDot = document.getElementById('profileStatus');

        let statusText = 'Не в сети';
        let statusClass = 'badge status-badge status-offline';
        let dotClass = 'profile-avatar-status offline';

        if (user.status === 'active') {
            statusText = 'Активен';
            statusClass = 'badge status-badge status-active';
            dotClass = 'profile-avatar-status online';
        } else if (user.status === 'away') {
            statusText = 'Не беспокоить';
            statusClass = 'badge status-badge status-away';
            dotClass = 'profile-avatar-status away';
        } else if (user.status === 'blocked') {
            statusText = 'Заблокирован';
            statusClass = 'badge status-badge status-blocked';
        }

        if (statusBadge) {
            statusBadge.textContent = statusText;
            statusBadge.className = statusClass;
        }
        if (statusDot) statusDot.className = dotClass;

        const postName = String(user.post_name || '').trim();
        const departmentName = String(user.department_name || '').trim();
        const managerName = String(user.manager_name || '').trim();

        setText('profilePosition', postName || 'Должность не указана');
        setText('profileDepartment', departmentName || 'Отдел не указан');
        setText('profileUsername', user.username ? `@${user.username}` : '@—');
        setText('profileRegisteredMeta', `В системе с ${formatDate(user.created_at)}`);

        setText('profileEmail', user.email || 'Не указан');
        setText('profilePhone', user.tel_num || 'Не указан');
        setText('profileBirthday', user.birthday ? formatDate(user.birthday) : 'Не указана');

        setText('profileWorkPosition', postName || '—');
        setText('profileWorkDepartment', departmentName || '—');
        setText('profileManager', managerName || 'Не назначен');
        setText('profileStartDate', user.start_date ? formatDate(user.start_date) : '—');

        const emailInput = document.getElementById('profileEmailInput');
        const phoneInput = document.getElementById('profilePhoneInput');
        const birthdayInput = document.getElementById('profileBirthdayInput');

        if (emailInput) emailInput.value = user.email || '';
        if (phoneInput) phoneInput.value = user.tel_num || '';
        if (birthdayInput) {
            birthdayInput.value = String(user.birthday || '').slice(0, 10);
            birthdayInput.max = new Date().toISOString().slice(0, 10);
        }
    }

    function setEditingProfile(enabled) {
        state.editing = enabled;

        const editBtn = document.getElementById('profileEditBtn');
        const saveBtn = document.getElementById('profileSaveBtn');
        const cancelBtn = document.getElementById('profileCancelBtn');

        if (editBtn) editBtn.style.display = enabled ? 'none' : 'inline-flex';
        if (saveBtn) saveBtn.style.display = enabled ? 'inline-flex' : 'none';
        if (cancelBtn) cancelBtn.style.display = enabled ? 'inline-flex' : 'none';

        const displayFields = ['profileEmail', 'profilePhone', 'profileBirthday'];
        const inputFields = ['profileEmailInput', 'profilePhoneInput', 'profileBirthdayInput'];

        displayFields.forEach(id => {
            const element = document.getElementById(id);
            if (element) element.style.display = enabled ? 'none' : 'block';
        });
        inputFields.forEach(id => {
            const element = document.getElementById(id);
            if (element) element.style.display = enabled ? 'block' : 'none';
        });

        if (enabled) {
            document.getElementById('profileEmailInput')?.focus();
        } else if (state.user) {
            renderProfile(state.user);
        }
    }

    function toggleProfileEdit() {
        setEditingProfile(!state.editing);
    }

    async function saveProfile() {
        const email = document.getElementById('profileEmailInput')?.value.trim().toLowerCase() || '';
        const telNum = document.getElementById('profilePhoneInput')?.value.trim() || '';
        const birthday = document.getElementById('profileBirthdayInput')?.value || '';

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            showToast('Введите корректный email', 'error');
            return;
        }

        const digits = telNum.replace(/[^0-9]/g, '');
        if (telNum && (digits.length < 10 || digits.length > 15 || !/^\+?[0-9 ()-]+$/.test(telNum))) {
            showToast('Введите корректный номер телефона', 'error');
            return;
        }

        const saveBtn = document.getElementById('profileSaveBtn');
        if (saveBtn) saveBtn.disabled = true;

        try {
            const response = await apiFetch('/api/auth/update-profile', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, tel_num: telNum, birthday })
            });

            const data = await response.json().catch(() => ({}));
            if (response.ok) {
                showToast('Профиль обновлён', 'success');
                await loadProfileData({ extras: false });
                setEditingProfile(false);
            } else {
                showToast(data.error || 'Ошибка сохранения', 'error');
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Save profile error:', error);
                showToast('Ошибка сервера', 'error');
            }
        } finally {
            if (saveBtn) saveBtn.disabled = false;
        }
    }

    // =====================================================
    // СТАТИСТИКА
    // =====================================================

    async function loadProfileStats() {
        try {
            const response = await apiFetch('/api/auth/profile-stats');
            if (!response.ok) return;

            const stats = await response.json();
            setText('profileStatsTasks', stats.tasks_active ?? 0);
            setText('profileStatsDocs', stats.documents ?? 0);
            setText('profileStatsProcesses', stats.processes ?? 0);
            setText('profileStatsUnread', stats.unread ?? 0);
            setText('profileStatsChats', stats.chats ?? 0);
            setText('profileStatsCompleted', stats.tasks_completed ?? 0);
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Error loading profile stats:', error);
            }
        }
    }

    // =====================================================
    // ПАРОЛЬ
    // =====================================================

    async function changeProfilePassword() {
        const currentPassword = document.getElementById('profileCurrentPassword')?.value || '';
        const newPassword = document.getElementById('profileNewPassword')?.value || '';
        const confirmPassword = document.getElementById('profileConfirmPassword')?.value || '';

        if (!currentPassword || !newPassword || !confirmPassword) {
            showToast('Заполните все поля', 'error');
            return;
        }
        if (newPassword.length < 6) {
            showToast('Пароль должен быть минимум 6 символов', 'error');
            return;
        }
        if (newPassword !== confirmPassword) {
            showToast('Пароли не совпадают', 'error');
            return;
        }

        const button = document.getElementById('profileChangePasswordBtn');
        if (button) button.disabled = true;

        try {
            const response = await apiFetch('/api/auth/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ currentPassword, newPassword })
            });

            const data = await response.json().catch(() => ({}));
            if (response.ok) {
                ['profileCurrentPassword', 'profileNewPassword', 'profileConfirmPassword']
                    .forEach(id => {
                        const input = document.getElementById(id);
                        if (input) input.value = '';
                    });
                showToast('Пароль изменён. Войдите заново.', 'success');
                setTimeout(redirectToLogin, 1600);
            } else {
                showToast(data.error || 'Ошибка смены пароля', 'error');
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Change password error:', error);
                showToast('Ошибка сервера', 'error');
            }
        } finally {
            if (button) button.disabled = false;
        }
    }

    // =====================================================
    // АВАТАР
    // =====================================================

    async function uploadAvatar(event) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;

        if (!file.type.startsWith('image/')) {
            showToast('Можно загружать только изображения', 'error');
            return;
        }
        if (file.size > 2 * 1024 * 1024) {
            showToast('Размер изображения не должен превышать 2 МБ', 'error');
            return;
        }

        const formData = new FormData();
        formData.append('avatar', file);

        try {
            const response = await apiFetch('/api/auth/upload-avatar', {
                method: 'POST',
                body: formData
            });

            const data = await response.json().catch(() => ({}));
            if (response.ok && data.avatarUrl) {
                if (state.user) state.user.avatar_uri = data.avatarUrl;
                updateAvatars(`${data.avatarUrl}?t=${Date.now()}`);
                showToast('Фотография обновлена', 'success');
            } else {
                showToast(data.error || 'Не удалось загрузить фотографию', 'error');
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Upload avatar error:', error);
                showToast('Ошибка загрузки', 'error');
            }
        }
    }

    async function removeAvatar(button) {
        if (button?.dataset.confirm !== '1') {
            if (button) {
                button.dataset.confirm = '1';
                button.classList.add('is-danger');
                button.title = 'Нажмите ещё раз, чтобы удалить фотографию';
                setTimeout(() => {
                    if (!button.isConnected) return;
                    button.dataset.confirm = '';
                    button.classList.remove('is-danger');
                    button.title = 'Удалить фотографию';
                }, 4000);
            }
            showToast('Нажмите ещё раз, чтобы удалить фотографию', 'warning');
            return;
        }

        if (button) {
            button.dataset.confirm = '';
            button.classList.remove('is-danger');
            button.disabled = true;
        }

        try {
            const response = await apiFetch('/api/auth/remove-avatar', { method: 'DELETE' });
            const data = await response.json().catch(() => ({}));

            if (response.ok) {
                if (state.user) state.user.avatar_uri = null;
                updateAvatars(null);
                showToast('Фотография удалена', 'success');
            } else {
                showToast(data.error || 'Не удалось удалить фотографию', 'error');
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Remove avatar error:', error);
                showToast('Ошибка сервера', 'error');
            }
        } finally {
            if (button) button.disabled = false;
        }
    }

    // =====================================================
    // ЗАМЕТКИ
    // =====================================================

    function openNoteModal(note = null) {
        const modal = document.getElementById('noteModal');
        if (!modal) return;

        const idInput = document.getElementById('noteId');
        const titleInput = document.getElementById('noteTitle');
        const contentInput = document.getElementById('noteContent');

        if (idInput) idInput.value = note ? note.id : '';
        if (titleInput) titleInput.value = note ? (note.title || '') : '';
        if (contentInput) contentInput.value = note ? (note.content || '') : '';

        setText('noteModalTitleText', note ? 'Редактировать заметку' : 'Моя заметка');
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        requestAnimationFrame(() => contentInput?.focus());
    }

    function closeNoteModal() {
        const modal = document.getElementById('noteModal');
        if (!modal) return;
        modal.classList.remove('active');
        document.body.style.overflow = '';
    }

    async function loadProfileNotes() {
        const container = document.getElementById('profileNotesList');
        if (!container) return;

        try {
            const response = await apiFetch('/api/notes/personal');
            if (!response.ok) {
                renderNotesEmpty(container, 'Не удалось загрузить заметки');
                return;
            }

            const data = await response.json();
            state.notes = Array.isArray(data.notes) ? data.notes : [];
            container.replaceChildren();

            if (state.notes.length === 0) {
                renderNotesEmpty(container, 'Пока нет заметок');
                return;
            }

            state.notes.forEach(note => container.appendChild(createNoteElement(note)));
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Error loading notes:', error);
                renderNotesEmpty(container, 'Не удалось загрузить заметки');
            }
        }
    }

    function renderNotesEmpty(container, message) {
        container.replaceChildren();

        const empty = document.createElement('div');
        empty.className = 'empty-state';

        const icon = document.createElement('img');
        icon.src = NOTE_ICON;
        icon.alt = '';

        const text = document.createElement('p');
        text.textContent = message;

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'buttonbase btn-small';
        button.textContent = 'Создать заметку';
        button.addEventListener('click', () => openNoteModal());

        empty.append(icon, text, button);
        container.appendChild(empty);
    }

    function createIconButton(icon, label, className, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `btn-icon ${className || ''}`.trim();
        button.title = label;
        button.setAttribute('aria-label', label);

        const img = document.createElement('img');
        img.src = icon;
        img.alt = '';
        button.appendChild(img);
        button.addEventListener('click', onClick);
        return button;
    }

    function createNoteElement(note) {
        const wrapper = document.createElement('div');
        wrapper.className = 'profile-note';

        const head = document.createElement('div');
        head.className = 'profile-note-head';

        const title = document.createElement('div');
        title.className = 'profile-note-title';
        title.textContent = note.title || 'Заметка';

        const date = document.createElement('span');
        date.className = 'profile-note-date';
        date.textContent = formatDate(note.created_at);

        head.append(title, date);

        const content = document.createElement('div');
        content.className = 'profile-note-content';
        content.textContent = note.content || '';

        const actions = document.createElement('div');
        actions.className = 'profile-note-actions';

        const editButton = createIconButton(
            '/materials/icons8-карандаш-96.png',
            'Изменить',
            '',
            () => openNoteModal(note)
        );

        const deleteButton = createIconButton(
            '/materials/icons8-удалить-96.png',
            'Удалить',
            'btn-delete',
            () => deleteNote(note, deleteButton)
        );

        actions.append(editButton, deleteButton);
        wrapper.append(head, content, actions);
        return wrapper;
    }

    async function deleteNote(note, button) {
        if (button.dataset.confirm !== '1') {
            button.dataset.confirm = '1';
            button.classList.add('btn-delete-confirm');
            button.title = 'Нажмите ещё раз, чтобы удалить';
            showToast('Нажмите ещё раз, чтобы удалить заметку', 'warning');
            setTimeout(() => {
                if (!button.isConnected) return;
                button.dataset.confirm = '';
                button.classList.remove('btn-delete-confirm');
                button.title = 'Удалить';
            }, 4000);
            return;
        }

        button.disabled = true;
        try {
            const response = await apiFetch(`/api/notes/${note.id}`, { method: 'DELETE' });
            if (response.ok) {
                showToast('Заметка удалена', 'success');
                await loadProfileNotes();
            } else {
                const data = await response.json().catch(() => ({}));
                showToast(data.error || 'Не удалось удалить заметку', 'error');
                button.disabled = false;
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Delete note error:', error);
                showToast('Ошибка сервера', 'error');
            }
            button.disabled = false;
        }
    }

    async function saveNote() {
        const noteId = document.getElementById('noteId')?.value || '';
        const title = document.getElementById('noteTitle')?.value.trim() || '';
        const content = document.getElementById('noteContent')?.value.trim() || '';

        if (!content) {
            showToast('Введите текст заметки', 'error');
            return;
        }

        const button = document.getElementById('saveNoteBtn');
        if (button) button.disabled = true;

        try {
            const response = await apiFetch(noteId ? `/api/notes/${noteId}` : '/api/notes', {
                method: noteId ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title, content, type: 'personal' })
            });

            const data = await response.json().catch(() => ({}));
            if (response.ok) {
                showToast(noteId ? 'Заметка обновлена' : 'Заметка добавлена', 'success');
                closeNoteModal();
                await loadProfileNotes();
            } else {
                showToast(data.error || 'Ошибка сохранения', 'error');
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Save note error:', error);
                showToast('Ошибка сервера', 'error');
            }
        } finally {
            if (button) button.disabled = false;
        }
    }

    // =====================================================
    // УВЕДОМЛЕНИЯ
    // =====================================================

    async function loadNotificationSettings() {
        try {
            const response = await apiFetch('/api/users/notification-settings');
            if (!response.ok) return;

            const data = await response.json();
            const settings = data.settings || {};

            NOTIFY_FIELDS.forEach(([inputId, settingKey, defaultValue]) => {
                const input = document.getElementById(inputId);
                if (!input) return;
                input.checked = settings[settingKey] !== undefined
                    ? settings[settingKey] === true || settings[settingKey] === 'true'
                    : defaultValue;
            });
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Load notification settings error:', error);
            }
        }
    }

    function setNotificationStatus(text, isError = false) {
        const status = document.getElementById('notificationSaveStatus');
        if (!status) return;
        status.textContent = text;
        status.classList.toggle('is-error', isError);
    }

    function queueNotificationSave() {
        setNotificationStatus('Сохранение…');
        clearTimeout(state.notificationTimer);
        state.notificationTimer = setTimeout(saveNotificationSettings, 300);
    }

    async function saveNotificationSettings() {
        const settings = {};
        NOTIFY_FIELDS.forEach(([inputId, settingKey]) => {
            const input = document.getElementById(inputId);
            settings[settingKey] = Boolean(input?.checked);
        });

        try {
            const response = await apiFetch('/api/users/notification-settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ settings })
            });

            const data = await response.json().catch(() => ({}));
            if (response.ok) {
                const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
                setNotificationStatus(`Сохранено в ${time}`);
            } else {
                setNotificationStatus('Не удалось сохранить', true);
                showToast(data.error || 'Ошибка сохранения настроек', 'error');
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Save notification settings error:', error);
                setNotificationStatus('Не удалось сохранить', true);
                showToast('Ошибка сохранения настроек', 'error');
            }
        }
    }

    // =====================================================
    // ОФОРМЛЕНИЕ
    // =====================================================

    function syncAccentButtons() {
        if (typeof normalizeHexColor !== 'function') return;

        const savedColor = normalizeHexColor(localStorage.getItem('accentColor') || '#2563eb');
        let presetMatch = false;

        document.querySelectorAll('.accent-color[data-color]').forEach(button => {
            const match = normalizeHexColor(button.dataset.color) === savedColor;
            button.classList.toggle('active', match);
            if (match) presetMatch = true;
        });

        const customButton = document.getElementById('customAccentBtn');
        const customPicker = document.getElementById('customColorPicker');

        if (customButton) {
            customButton.classList.toggle('active', !presetMatch);
            if (!presetMatch) customButton.style.background = savedColor;
            else customButton.style.background = '';
        }
        if (customPicker) customPicker.value = savedColor;
    }

    function applyAccentColor(color, notify = false) {
        if (typeof updateAccent !== 'function' || typeof normalizeHexColor !== 'function') return;

        const normalized = normalizeHexColor(color);
        localStorage.setItem('accentColor', normalized);
        updateAccent(normalized);
        syncAccentButtons();

        if (notify) showToast('Акцентный цвет сохранён', 'success');
    }

    function initAppearance() {
        document.querySelectorAll('.theme-option[data-theme]').forEach(button => {
            button.addEventListener('click', () => {
                if (typeof applyTheme === 'function') applyTheme(button.dataset.theme);
            });
        });

        document.querySelectorAll('.accent-color[data-color]').forEach(button => {
            button.addEventListener('click', () => applyAccentColor(button.dataset.color));
        });

        const customButton = document.getElementById('customAccentBtn');
        const customPicker = document.getElementById('customColorPicker');

        if (customButton && customPicker) {
            customButton.addEventListener('click', () => customPicker.click());
            customPicker.addEventListener('input', () => applyAccentColor(customPicker.value));
            customPicker.addEventListener('change', () => {
                applyAccentColor(customPicker.value, true);
            });
        }

        document.addEventListener('themechange', () => {
            document.querySelectorAll('.theme-option[data-theme]').forEach(option => {
                option.classList.toggle(
                    'active',
                    option.dataset.theme === (document.documentElement.getAttribute('data-theme') || 'light')
                );
            });
        });

        syncAccentButtons();
    }

    // =====================================================
    // СЕССИИ
    // =====================================================

    async function loadSessions() {
        const activeContainer = document.getElementById('activeSessionsList');
        const historyContainer = document.getElementById('loginHistoryList');

        try {
            const response = await apiFetch('/api/auth/sessions');
            if (!response.ok) {
                renderSessionsEmpty(activeContainer, 'Не удалось загрузить сессии');
                renderSessionsEmpty(historyContainer, 'Не удалось загрузить историю');
                return;
            }

            const data = await response.json();
            const activeSessions = Array.isArray(data.activeSessions) ? data.activeSessions : [];
            const historySessions = Array.isArray(data.historySessions) ? data.historySessions : [];
            state.currentSessionId = data.currentSessionId;

            renderActiveSessions(activeContainer, activeSessions, data.currentSessionId);
            renderHistorySessions(historyContainer, historySessions);

            updateTerminateOthersButton(activeSessions.length);
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Load sessions error:', error);
                renderSessionsEmpty(activeContainer, 'Не удалось загрузить сессии');
                renderSessionsEmpty(historyContainer, 'Не удалось загрузить историю');
            }
        }
    }

    function renderSessionsEmpty(container, message) {
        if (!container) return;
        container.replaceChildren();

        const empty = document.createElement('div');
        empty.className = 'empty-state';

        const icon = document.createElement('img');
        icon.src = '/materials/icons8-замок-96.png';
        icon.alt = '';

        const text = document.createElement('p');
        text.textContent = message;

        empty.append(icon, text);
        container.appendChild(empty);
    }

    function sortSessions(sessions, currentSessionId) {
        return [...sessions].sort((a, b) => {
            if (a.id === currentSessionId) return -1;
            if (b.id === currentSessionId) return 1;
            return new Date(b.last_activity).getTime() - new Date(a.last_activity).getTime();
        });
    }

    function appendShowMore(container, hiddenCount, onExpand) {
        if (hiddenCount <= 0) return;

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'profile-link-btn';
        button.textContent = `Показать ещё ${hiddenCount}`;
        button.addEventListener('click', onExpand);
        container.appendChild(button);
    }

    function renderActiveSessions(container, sessions, currentSessionId) {
        if (!container) return;
        const ordered = sortSessions(sessions, currentSessionId);

        const render = (limit) => {
            container.replaceChildren();

            if (ordered.length === 0) {
                renderSessionsEmpty(container, 'Нет активных сессий');
                return;
            }

            ordered.slice(0, limit).forEach(session => {
                const isCurrent = session.id === currentSessionId;
                const item = document.createElement('div');
                item.className = `session-item${isCurrent ? ' current' : ''}`;

                const iconWrap = document.createElement('span');
                iconWrap.className = 'session-icon';
                const icon = document.createElement('img');
                icon.src = '/materials/icons8-настройки-окна-браузера-96.png';
                icon.alt = '';
                iconWrap.appendChild(icon);

                const main = document.createElement('div');
                main.className = 'session-main';

                const title = document.createElement('span');
                title.className = 'session-title';
                title.textContent = describeSession(session);

                const meta = document.createElement('span');
                meta.className = 'session-meta';
                meta.textContent = isCurrent
                    ? 'Текущая сессия · активна сейчас'
                    : `Начата ${formatDateTime(session.started_at)} · активность ${formatRelativeTime(session.last_activity)}`;

                main.append(title, meta);

                if (session.location) {
                    const location = document.createElement('span');
                    location.className = 'session-meta';
                    location.textContent = session.location;
                    main.appendChild(location);
                }

                item.append(iconWrap, main);

                const side = document.createElement('div');
                side.className = 'session-side';

                if (isCurrent) {
                    const badge = document.createElement('span');
                    badge.className = 'session-badge';
                    badge.textContent = 'Текущая';
                    side.appendChild(badge);
                } else {
                    const terminateButton = document.createElement('button');
                    terminateButton.type = 'button';
                    terminateButton.className = 'session-terminate-btn';
                    terminateButton.title = 'Завершить сессию';
                    terminateButton.setAttribute('aria-label', 'Завершить сессию');

                    const terminateIcon = document.createElement('img');
                    terminateIcon.src = '/materials/icons8-выход-96.png';
                    terminateIcon.alt = '';
                    terminateButton.appendChild(terminateIcon);

                    terminateButton.addEventListener('click', () => {
                        terminateSession(session.id, terminateButton);
                    });
                    side.appendChild(terminateButton);
                }

                item.appendChild(side);
                container.appendChild(item);
            });

            appendShowMore(container, ordered.length - limit, () => render(ordered.length));
        };

        render(MAX_VISIBLE_SESSIONS);
    }

    function renderHistorySessions(container, sessions) {
        if (!container) return;

        const render = (limit) => {
            container.replaceChildren();

            if (sessions.length === 0) {
                renderSessionsEmpty(container, 'Пока нет завершённых сессий');
                return;
            }

            sessions.slice(0, limit).forEach(session => {
                container.appendChild(createHistoryItem(session));
            });

            appendShowMore(container, sessions.length - limit, () => render(sessions.length));
        };

        render(MAX_VISIBLE_SESSIONS);
    }

    function describeSession(session) {
        const parts = [session.device, session.application]
            .map(part => (part || '').trim())
            .filter(part => part && part.toLowerCase() !== 'неизвестно');

        return parts.length ? [...new Set(parts)].join(' · ') : 'Устройство не определено';
    }

    function createHistoryItem(session) {
        const item = document.createElement('div');
        item.className = 'history-item';

        const iconWrap = document.createElement('span');
        iconWrap.className = 'history-icon';
        const icon = document.createElement('img');
        icon.src = '/materials/icons8-история-96.png';
        icon.alt = '';
        iconWrap.appendChild(icon);

        const main = document.createElement('div');
        main.className = 'history-main';

        const title = document.createElement('span');
        title.className = 'history-title';
        title.textContent = describeSession(session);

        const meta = document.createElement('span');
        meta.className = 'history-meta';
        const location = session.location ? `${session.location} · ` : '';
        meta.textContent = `${location}Вход ${formatDateTime(session.started_at)}`;

        main.append(title, meta);
        item.append(iconWrap, main);
        return item;
    }

    async function terminateSession(sessionId, button) {
        if (button.dataset.confirm !== '1') {
            button.dataset.confirm = '1';
            button.classList.add('is-confirming');
            button.title = 'Нажмите ещё раз, чтобы завершить';
            showToast('Нажмите ещё раз, чтобы завершить сессию', 'warning');
            setTimeout(() => {
                if (!button.isConnected) return;
                button.dataset.confirm = '';
                button.classList.remove('is-confirming');
                button.title = 'Завершить сессию';
            }, 4000);
            return;
        }

        button.dataset.confirm = '';
        button.classList.remove('is-confirming');
        button.disabled = true;

        try {
            const response = await apiFetch(`/api/auth/sessions/${sessionId}`, { method: 'DELETE' });
            const data = await response.json().catch(() => ({}));

            if (response.ok) {
                showToast('Сессия завершена', 'success');
                await loadSessions();
            } else {
                showToast(data.error || 'Не удалось завершить сессию', 'error');
                button.disabled = false;
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Terminate session error:', error);
                showToast('Ошибка сервера', 'error');
            }
            button.disabled = false;
        }
    }

    function updateTerminateOthersButton(activeCount) {
        const button = document.getElementById('terminateOtherSessionsBtn');
        const label = document.getElementById('terminateOtherSessionsLabel');
        if (!button) return;

        const hasOthers = activeCount > 1;
        button.dataset.hasOthers = hasOthers ? '1' : '';
        button.disabled = !hasOthers;

        if (label && button.dataset.confirm !== '1') {
            label.textContent = hasOthers ? 'Завершить другие сессии' : 'Других сессий нет';
        }
    }

    async function terminateOtherSessions() {
        const button = document.getElementById('terminateOtherSessionsBtn');
        const label = document.getElementById('terminateOtherSessionsLabel');
        if (!button || button.dataset.hasOthers !== '1') return;

        if (button.dataset.confirm !== '1') {
            button.dataset.confirm = '1';
            button.classList.add('is-danger');
            if (label) label.textContent = 'Нажмите ещё раз';
            showToast('Нажмите ещё раз, чтобы завершить другие сессии', 'warning');
            setTimeout(() => {
                if (!button.isConnected) return;
                button.dataset.confirm = '';
                button.classList.remove('is-danger');
                if (label) label.textContent = 'Завершить другие сессии';
            }, 4000);
            return;
        }

        button.dataset.confirm = '';
        button.classList.remove('is-danger');
        button.disabled = true;
        if (label) label.textContent = 'Завершение…';

        try {
            const response = await apiFetch('/api/auth/sessions/terminate-others', { method: 'POST' });
            const data = await response.json().catch(() => ({}));

            if (response.ok) {
                showToast('Другие сессии завершены', 'success');
                await loadSessions();
            } else {
                showToast(data.error || 'Не удалось завершить сессии', 'error');
                button.disabled = false;
                if (label) label.textContent = 'Завершить другие сессии';
            }
        } catch (error) {
            if (error.message !== 'unauthorized') {
                console.error('Terminate other sessions error:', error);
                showToast('Ошибка сервера', 'error');
            }
            button.disabled = false;
            if (label) label.textContent = 'Завершить другие сессии';
        }
    }

    // =====================================================
    // ВКЛАДКИ
    // =====================================================

    function normalizeTab(hash) {
        const clean = String(hash || '').replace(/^#/, '').trim().toLowerCase();
        if (TAB_ALIASES[clean]) return TAB_ALIASES[clean];
        return TAB_ORDER.includes(clean) ? clean : 'profile';
    }

    function activateTab(name, options = {}) {
        const target = TAB_ORDER.includes(name) ? name : 'profile';
        const tabs = Array.from(document.querySelectorAll('.profile-tab'));

        tabs.forEach(tab => {
            const isActive = tab.dataset.tab === target;
            tab.classList.toggle('active', isActive);
            tab.setAttribute('aria-selected', String(isActive));
            tab.tabIndex = isActive ? 0 : -1;

            const panel = document.getElementById(tab.getAttribute('aria-controls'));
            if (panel) {
                panel.classList.toggle('active', isActive);
                panel.hidden = !isActive;
            }

            if (isActive && options.focus) tab.focus();
        });

        if (options.updateHash) {
            const suffix = target === 'profile' ? '' : `#${target}`;
            history.replaceState(null, '', `${window.location.pathname}${window.location.search}${suffix}`);
        }
    }

    function initTabs() {
        const tabs = Array.from(document.querySelectorAll('.profile-tab'));

        tabs.forEach(tab => {
            tab.addEventListener('click', () => activateTab(tab.dataset.tab, { updateHash: true }));

            tab.addEventListener('keydown', event => {
                const index = TAB_ORDER.indexOf(tab.dataset.tab);
                if (index === -1) return;

                let nextIndex = null;
                if (event.key === 'ArrowRight') nextIndex = (index + 1) % TAB_ORDER.length;
                else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
                else if (event.key === 'Home') nextIndex = 0;
                else if (event.key === 'End') nextIndex = TAB_ORDER.length - 1;

                if (nextIndex === null) return;
                event.preventDefault();
                activateTab(TAB_ORDER[nextIndex], { updateHash: true, focus: true });
            });
        });

        window.addEventListener('hashchange', () => {
            activateTab(normalizeTab(window.location.hash), { updateHash: true });
        });

        activateTab(normalizeTab(window.location.hash), { updateHash: Boolean(window.location.hash) });
    }

    // =====================================================
    // ИНИЦИАЛИЗАЦИЯ
    // =====================================================

    function bindEvents() {
        document.getElementById('profileEditBtn')?.addEventListener('click', toggleProfileEdit);
        document.getElementById('profileSaveBtn')?.addEventListener('click', saveProfile);
        document.getElementById('profileCancelBtn')?.addEventListener('click', () => setEditingProfile(false));
        document.getElementById('profileChangePasswordBtn')?.addEventListener('click', changeProfilePassword);
        document.getElementById('profileAddNoteBtn')?.addEventListener('click', () => openNoteModal());
        document.getElementById('saveNoteBtn')?.addEventListener('click', saveNote);
        document.getElementById('noteModalCloseBtn')?.addEventListener('click', closeNoteModal);
        document.getElementById('noteModalCancelBtn')?.addEventListener('click', closeNoteModal);
        document.getElementById('terminateOtherSessionsBtn')?.addEventListener('click', terminateOtherSessions);

        const avatarInput = document.getElementById('avatarInput');
        document.getElementById('uploadAvatarBtn')?.addEventListener('click', () => avatarInput?.click());
        avatarInput?.addEventListener('change', uploadAvatar);

        const removeAvatarButton = document.getElementById('removeAvatarBtn');
        removeAvatarButton?.addEventListener('click', () => removeAvatar(removeAvatarButton));

        NOTIFY_FIELDS.forEach(([inputId]) => {
            document.getElementById(inputId)?.addEventListener('change', queueNotificationSave);
        });

        const noteModal = document.getElementById('noteModal');
        noteModal?.addEventListener('click', event => {
            if (event.target === noteModal) closeNoteModal();
        });

        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && noteModal?.classList.contains('active')) {
                closeNoteModal();
            }
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        if (!getToken()) {
            redirectToLogin();
            return;
        }

        initTabs();
        bindEvents();
        initAppearance();

        await Promise.allSettled([
            loadProfileData(),
            loadProfileStats(),
            loadProfileNotes(),
            loadNotificationSettings(),
            loadSessions()
        ]);
    });
})();
