// ========== ГЛОБАЛЬНЫЕ ДИАЛОГИ (ВМЕСТО ALERT/CONFIRM/PROMPT) ==========
// Правило системы: нативные alert/confirm/prompt не используются.
// Все диалоги — модальные окна в стиле интерфейса.
let uiDialogQueue = Promise.resolve();

// ========== УНИВЕРСАЛЬНАЯ МОДАЛКА ПРОФИЛЯ ПОЛЬЗОВАТЕЛЯ ==========
(function () {
    const DEFAULT_AVATAR = '/materials/avatar_for_profile.png';

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function fullName(u) {
        return [u.surname, u.name, u.patronymic].filter(Boolean).join(' ').trim() || u.username || 'Пользователь';
    }

    function initials(u) {
        const a = (u.surname || u.name || u.username || '?').trim().charAt(0);
        const b = (u.name && u.surname ? u.name : '').trim().charAt(0);
        return (a + b).toUpperCase() || '?';
    }

    function fmtDate(v) {
        if (!v) return '';
        const d = new Date(v);
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleDateString('ru-RU');
    }

    function statusInfo(status) {
        const map = {
            active: { label: 'В сети', cls: 'is-active' },
            away: { label: 'Отошёл', cls: 'is-away' },
            offline: { label: 'Не в сети', cls: 'is-offline' },
            inactive: { label: 'Неактивен', cls: 'is-offline' },
            blocked: { label: 'Заблокирован', cls: 'is-blocked' }
        };
        return map[status] || { label: 'Не в сети', cls: 'is-offline' };
    }

    function closeUserProfileModal() {
        const modal = document.getElementById('userProfileModal');
        if (!modal) return;
        modal.classList.remove('active');
        setTimeout(() => { if (!modal.classList.contains('active')) modal.remove(); }, 180);
    }

    function renderRow(label, value) {
        if (!value) return '';
        return `<div class="user-profile-row"><span class="user-profile-label">${esc(label)}</span><span class="user-profile-value">${esc(value)}</span></div>`;
    }

    function renderModal(user) {
        document.getElementById('userProfileModal')?.remove();
        const avatar = user.avatar_uri ? String(user.avatar_uri) : '';
        const st = statusInfo(user.status);
        const name = fullName(user);
        const roleMap = { admin: 'Администратор', user: 'Пользователь' };
        const role = user.is_super_admin
            ? 'Системный администратор'
            : (roleMap[String(user.role_name || '').toLowerCase()] || user.role_name || '');
        const dept = [user.department_name, user.department1_name].filter(Boolean).join(' / ');
        const avatarHtml = avatar
            ? `<img src="${esc(avatar)}" alt="" class="user-profile-avatar-img" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"><div class="user-profile-avatar-fallback" style="display:none">${esc(initials(user))}</div>`
            : `<div class="user-profile-avatar-fallback">${esc(initials(user))}</div>`;

        const modal = document.createElement('div');
        modal.className = 'modal-overlay active';
        modal.id = 'userProfileModal';
        modal.style.zIndex = '4600';
        modal.innerHTML = `
            <div class="modal-content user-profile-modal-card" role="dialog" aria-modal="true" aria-label="Профиль пользователя">
                <div class="modal-header">
                    <h3>Профиль пользователя</h3>
                    <button type="button" class="modal-close" data-user-profile-close aria-label="Закрыть"><img src="../materials/icons8-закрыть-96.png" class="ui-icon ui-icon-md" alt="Закрыть"></button>
                </div>
                <div class="modal-body user-profile-modal-body">
                    <div class="user-profile-hero">
                        <div class="user-profile-avatar-wrap">
                            ${avatarHtml}
                            <span class="user-profile-status ${st.cls}" title="${esc(st.label)}"></span>
                        </div>
                        <div class="user-profile-hero-main">
                            <div class="user-profile-name">${esc(name)}</div>
                            <div class="user-profile-meta-line">
                                ${role ? `<span class="user-profile-chip">${esc(role)}</span>` : ''}
                                <span class="user-profile-status-text ${st.cls}">${esc(st.label)}</span>
                            </div>
                            ${user.post_name ? `<div class="user-profile-sub">${esc(user.post_name)}</div>` : ''}
                        </div>
                    </div>
                    <div class="user-profile-grid">
                        ${renderRow('Логин', user.username ? '@' + user.username : '')}
                        ${renderRow('Отдел', dept)}
                        ${renderRow('Email', user.email)}
                        ${renderRow('Телефон', user.tel_num)}
                        ${renderRow('Руководитель', user.manager_name)}
                        ${renderRow('Дата рождения', fmtDate(user.birthday))}
                        ${renderRow('В компании с', fmtDate(user.start_date))}
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="buttonbase" data-user-profile-close>Закрыть</button>
                </div>
            </div>`;

        modal.addEventListener('click', (e) => {
            if (e.target === modal || e.target.closest('[data-user-profile-close]')) closeUserProfileModal();
        });
        document.addEventListener('keydown', function onKey(e) {
            if (!document.getElementById('userProfileModal')) { document.removeEventListener('keydown', onKey); return; }
            if (e.key === 'Escape') closeUserProfileModal();
        });
        document.body.appendChild(modal);
    }

    async function openUserProfileModal(userId) {
        const id = Number(userId);
        if (!Number.isFinite(id) || id <= 0) return;
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            const resp = await fetch(`/api/users/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (resp.status === 401) {
                localStorage.removeItem('token');
                window.location.replace('/html/login.html');
                return;
            }
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.user) {
                if (typeof showToast === 'function') showToast(data.error || 'Не удалось открыть профиль', 'error');
                return;
            }
            renderModal(data.user);
        } catch (err) {
            console.error('openUserProfileModal error:', err);
            if (typeof showToast === 'function') showToast('Ошибка загрузки профиля', 'error');
        }
    }

    window.openUserProfileModal = openUserProfileModal;
    window.closeUserProfileModal = closeUserProfileModal;

    // Делегирование: любой элемент с data-profile-user-id открывает профиль
    function getProfileTrigger(target) {
        const el = target.closest('[data-profile-user-id]');
        if (!el) return null;
        if (target.closest('input,select,textarea')) return null;
        const actionable = target.closest('button,a,[role="button"]');
        if (actionable && actionable !== el && !el.contains(actionable) && !actionable.hasAttribute('data-profile-user-id')) return null;
        const id = Number(el.getAttribute('data-profile-user-id'));
        return Number.isFinite(id) && id > 0 ? { el, id } : null;
    }
    document.addEventListener('click', (e) => {
        const hit = getProfileTrigger(e.target);
        if (!hit) return;
        e.preventDefault();
        e.stopPropagation();
        openUserProfileModal(hit.id);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const hit = getProfileTrigger(e.target);
        if (!hit) return;
        e.preventDefault();
        openUserProfileModal(hit.id);
    });
})();

function uiEscapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

function uiRenderDialog(options, resolve) {
    document.getElementById('uiDialogModal')?.remove();

    const {
        title = 'Внимание',
        message = '',
        confirmText = 'ОК',
        cancelText = null,
        inputValue = null,
        placeholder = '',
        multiline = false,
        presets = []
    } = options;

    let inputHtml = '';
    if (inputValue !== null) {
        const presetHtml = presets.length
            ? '<div class="ui-dialog-presets" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:12px;">' +
              presets.map(p => '<button type="button" class="buttonbase btn-small" data-ui-preset="' + uiEscapeHtml(p) + '">' + uiEscapeHtml(p) + '</button>').join('') +
              '</div>'
            : '';
        const fieldHtml = multiline
            ? '<textarea id="uiDialogInput" class="form-input" rows="4" placeholder="' + uiEscapeHtml(placeholder) + '" style="width:100%;margin-top:10px;resize:vertical;"></textarea>'
            : '<input id="uiDialogInput" class="form-input" type="text" placeholder="' + uiEscapeHtml(placeholder) + '" style="width:100%;margin-top:14px;">';
        inputHtml = presetHtml + fieldHtml;
    }

    const overlay = document.createElement('div');
    overlay.id = 'uiDialogModal';
    overlay.className = 'admin-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', uiEscapeHtml(title));
    overlay.innerHTML = `
        <div class="modal-content modal-sm">
            <div class="modal-header">
                <h2>${uiEscapeHtml(title)}</h2>
                <button type="button" class="modal-close" data-ui-cancel title="Закрыть">
                    <img src="/materials/icons8-закрыть-96.png" class="ui-icon ui-icon-sm" alt="Закрыть">
                </button>
            </div>
            <div class="modal-body">
                <div style="white-space:pre-wrap;">${uiEscapeHtml(message)}</div>
                ${inputHtml}
            </div>
            <div class="modal-footer">
                ${cancelText !== null ? `<button type="button" class="buttonbase" data-ui-cancel>${uiEscapeHtml(cancelText)}</button>` : ''}
                <button type="button" class="buttonbase" data-ui-confirm>${uiEscapeHtml(confirmText)}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => overlay.classList.add('active'));

    const input = overlay.querySelector('#uiDialogInput');
    if (input) {
        input.value = inputValue == null ? '' : String(inputValue);
        setTimeout(() => { input.focus(); input.select(); }, 0);
        overlay.querySelectorAll('[data-ui-preset]').forEach(btn => btn.addEventListener('click', () => {
            input.value = btn.getAttribute('data-ui-preset');
            input.focus();
        }));
    }

    let done = false;
    let onKey;
    const finish = value => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.classList.remove('active');
        overlay.remove();
        const stillActive = document.querySelectorAll('.admin-modal.active').length > 0;
        document.body.style.overflow = stillActive ? 'hidden' : '';
        resolve(value);
    };

    overlay.querySelector('[data-ui-confirm]').addEventListener('click', () => finish(input ? input.value : true));
    overlay.querySelectorAll('[data-ui-cancel]').forEach(btn => btn.addEventListener('click', () => finish(input ? null : false)));
    overlay.addEventListener('click', e => { if (e.target === overlay) finish(input ? null : false); });

    onKey = e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            finish(input ? null : false);
        } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            overlay.querySelector('[data-ui-confirm]').click();
        }
    };
    document.addEventListener('keydown', onKey, true);
}

function uiOpenDialog(options) {
    const task = uiDialogQueue.then(() => new Promise(resolve => uiRenderDialog(options, resolve)));
    uiDialogQueue = task.catch(() => {});
    return task;
}

function uiAlert(message, title = 'Внимание') {
    return uiOpenDialog({ title, message: String(message ?? ''), confirmText: 'ОК' });
}

function uiConfirm(message, title = 'Подтверждение', confirmText = 'Да', cancelText = 'Отмена') {
    return uiOpenDialog({ title, message: String(message ?? ''), confirmText, cancelText });
}

function uiPrompt(message, defaultValue = '', title = 'Ввод', placeholder = '', options = {}) {
    return uiOpenDialog({
        title,
        message: String(message ?? ''),
        confirmText: 'ОК',
        cancelText: 'Отмена',
        inputValue: defaultValue == null ? '' : String(defaultValue),
        placeholder,
        multiline: !!options.multiline,
        presets: Array.isArray(options.presets) ? options.presets : []
    });
}

window.uiAlert = uiAlert;
window.uiConfirm = uiConfirm;
window.uiPrompt = uiPrompt;

// ========== УПРАВЛЕНИЕ ЛЕВЫМ МЕНЮ ==========
const leftMenu = document.querySelector('.left-menu');
const toggleBtn = document.querySelector('.toggle-btn');

// Состояния: 'collapsed' (свёрнуто), 'expanded' (развёрнуто без закрепления), 'pinned' (закреплено)
let menuState = 'collapsed'; // collapsed, expanded, pinned

// Загрузка состояния меню
function loadMenuState() {
    if (!leftMenu) {
        updateContentMargin();
        return;
    }

    const savedState = localStorage.getItem('menuState');
    if (savedState === 'expanded') {
        menuState = 'expanded';
        leftMenu.classList.remove('collapsed', 'pinned');
        leftMenu.classList.add('expanded');
    } else if (savedState === 'pinned') {
        menuState = 'pinned';
        leftMenu.classList.remove('collapsed', 'expanded');
        leftMenu.classList.add('pinned');
    } else {
        menuState = 'collapsed';
        leftMenu.classList.remove('expanded', 'pinned');
        leftMenu.classList.add('collapsed');
    }
    updateContentMargin();
}

function saveMenuState() {
    localStorage.setItem('menuState', menuState);
}

function updateContentMargin() {
    const menuWidth = menuState === 'collapsed' ? 72 : 260;

    document.querySelectorAll('.chat-container, .base-container, .settings-container, .admin-container, .profile-container, .files-container').forEach(container => {
        if (container) {
            container.style.marginLeft = menuWidth + 'px';
            container.style.transition = 'margin-left 0.25s ease';
        }
    });
}

// Обработчик кнопки сворачивания/разворачивания
if (toggleBtn) {
    toggleBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        
        if (menuState === 'collapsed') {
            // Свёрнуто -> Развёрнуто (без закрепления)
            menuState = 'expanded';
            leftMenu.classList.remove('collapsed', 'pinned');
            leftMenu.classList.add('expanded');
        } else if (menuState === 'expanded') {
            // Развёрнуто -> Закреплено
            menuState = 'pinned';
            leftMenu.classList.remove('collapsed', 'expanded');
            leftMenu.classList.add('pinned');
        } else {
            // Закреплено -> Свёрнуто
            menuState = 'collapsed';
            leftMenu.classList.remove('expanded', 'pinned');
            leftMenu.classList.add('collapsed');
        }
        
        saveMenuState();
        updateContentMargin();
    });
}

// Клик вне меню — сворачиваем только если не закреплено
document.addEventListener('click', function(e) {
    if (leftMenu && !leftMenu.contains(e.target) && menuState === 'expanded') {
        menuState = 'collapsed';
        leftMenu.classList.remove('expanded', 'pinned');
        leftMenu.classList.add('collapsed');
        saveMenuState();
        updateContentMargin();
    }
});

// Инициализация
document.addEventListener('DOMContentLoaded', function() {
    loadMenuState();
});

// ========== Theme and accent ==========
function normalizeHexColor(color) {
    if (typeof color !== 'string') return '#2563eb';
    let hex = color.trim().replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return '#2563eb';
    return `#${hex.toLowerCase()}`;
}

function hexToRgbParts(hex) {
    const normalized = normalizeHexColor(hex).replace('#', '');
    return {
        r: parseInt(normalized.substring(0, 2), 16),
        g: parseInt(normalized.substring(2, 4), 16),
        b: parseInt(normalized.substring(4, 6), 16)
    };
}

function hexToRgba(hex, opacity) {
    const { r, g, b } = hexToRgbParts(hex);
    return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function darkenColor(hex, percent) {
    let { r, g, b } = hexToRgbParts(hex);
    r = Math.max(0, Math.floor(r * (1 - percent / 100)));
    g = Math.max(0, Math.floor(g * (1 - percent / 100)));
    b = Math.max(0, Math.floor(b * (1 - percent / 100)));
    return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

function getPreferredTheme() {
    return localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
}

// Единые русские подписи системных ролей. Технические имена (admin/user)
// остаются в БД и в значениях селектов — меняется только отображение.
const ROLE_DISPLAY_NAMES = Object.freeze({ admin: 'Администратор', user: 'Пользователь' });
function roleDisplayName(role) {
    if (role === null || role === undefined) return 'Пользователь';
    if (typeof role === 'string') {
        return ROLE_DISPLAY_NAMES[role.trim().toLowerCase()] || role;
    }
    if (role.display_name) return role.display_name;
    const name = String(role.name || '').trim();
    const id = Number(role.id || role.role_id);
    if (id === 1 || name.toLowerCase() === 'admin') return ROLE_DISPLAY_NAMES.admin;
    if (id === 2 || name.toLowerCase() === 'user') return ROLE_DISPLAY_NAMES.user;
    return name || 'Пользователь';
}

function updateAccent(acc_color) {
    const root = document.documentElement;
    const color = normalizeHexColor(acc_color || localStorage.getItem('accentColor') || '#2563eb');
    root.style.setProperty('--c_acc', color);
    root.style.setProperty('--c_brightacc', darkenColor(color, 12));
    root.style.setProperty('--c_acchalf', hexToRgba(color, 0.14));
    root.style.setProperty('--c_acc_soft', hexToRgba(color, 0.08));
}

function initAccentColorGlobal() {
    const savedColor = localStorage.getItem('accentColor') || '#2563eb';
    updateAccent(savedColor);
}

// ========== ЗАГРУЗКА ДАННЫХ ПОЛЬЗОВАТЕЛЯ ДЛЯ МЕНЮ ==========
 async function loadUserDataForMenu() {
    try {
        const token = localStorage.getItem('token');
        if (!token) return;
        
        const response = await fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (response.ok) {
            const data = await response.json();
            const user = data.user;
            
            // Права и название роли доступны по authMiddleware
            let userPermissions = user.permissions || user.role_permissions || {};
            let roleName = user.is_super_admin
                ? 'Системный администратор'
                : roleDisplayName({ id: user.role_id, name: user.role_name });
            try {
                if (user.role_id) {
                    const permResp = await fetch(`/api/admin/roles/${user.role_id}/permissions`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (permResp.ok) userPermissions = (await permResp.json()).permissions || {};
                }
            } catch (e) {}
            user.permissions = userPermissions;
            window.currentUser = user;
            document.dispatchEvent(new CustomEvent('currentUserLoaded', { detail: user }));
            
            // Обновляем аватар; если файл не загрузился — запасное изображение
            const defaultAvatar = '../materials/avatar_for_profile.png';
            const fallbackAvatar = '../materials/default-avatar.png';
            const rawAvatar = typeof user.avatar_uri === 'string' ? user.avatar_uri.trim() : '';
            const avatarUrl = rawAvatar && rawAvatar !== 'null' && rawAvatar !== 'undefined' ? rawAvatar : defaultAvatar;
            document.querySelectorAll('.user-avatar img, .dropdown-avatar img').forEach(img => {
                if (!img) return;
                img.onerror = function () {
                    if (!this.dataset.avatarFallback) {
                        this.dataset.avatarFallback = '1';
                        this.src = fallbackAvatar;
                    }
                };
                img.src = avatarUrl;
            });
            
            // Обновляем имя в левом меню
            const userNameSpan = document.getElementById('userName');
            if (userNameSpan) {
                const fullName = `${user.surname || ''} ${user.name || ''}`.trim();
                userNameSpan.textContent = fullName || user.username;
            }
            
            // Обновляем роль в левом меню
            const userRoleSpan = document.getElementById('userRole');
            if (userRoleSpan) {
                userRoleSpan.textContent = roleName;
            }
            
            // Обновляем имя в выпадающем меню
            const dropdownName = document.getElementById('dropdownName');
            if (dropdownName) {
                const fullName = `${user.surname || ''} ${user.name || ''}`.trim();
                dropdownName.textContent = fullName || user.username;
            }
            
            // Обновляем роль в выпадающем меню
            const dropdownRole = document.getElementById('dropdownRole');
            if (dropdownRole) {
                dropdownRole.textContent = roleName;
            }
            
            // Показываем/скрываем пункт администрирования
            const adminMenuItem = document.querySelector('.menu-item[data-page="admin"]');
            if (adminMenuItem) {
                const perms = user.permissions || user.role_permissions || {};
                const ap = perms.admin_panel;
                const hasAdminAccess = user.is_super_admin || user.role_id === 1 || ap === true || ap === 'all' || ap?.access === true || ap?.access === 'all' || perms.all === true;
                adminMenuItem.style.display = hasAdminAccess ? 'flex' : 'none';
            }
            
            // Пункт "Делопроизводство" для роли с доступом к документообороту
            const docflowMenuItem = document.getElementById('menuDocflow');
            if (docflowMenuItem) {
                const dp = userPermissions.docflow_page;
                const hasDocflowAccess = user.is_super_admin === true || dp === true || dp === 'all' || dp?.access === true || dp?.access === 'all';
                docflowMenuItem.style.display = hasDocflowAccess ? 'flex' : 'none';
            }
            
            // Пункт "Мой отдел" для руководителей
            const myDeptItem = document.getElementById('menuMyDepartment');
            if (myDeptItem) {
                fetch('/api/admin/my-department', { headers: { 'Authorization': 'Bearer ' + token } })
                    .then(r => r.ok ? r.json() : null)
                    .then(d => { if (d && d.managed) myDeptItem.style.display = 'flex'; })
                    .catch(() => {});
            }
            
            return user;
        }
    } catch (error) {
        console.error('Error loading user data:', error);
    }
}

// ========== ЗАГРУЗКА НЕПРОЧИТАННЫХ СООБЩЕНИЙ ==========
 async function loadUnreadCount() {
    try {
        const token = localStorage.getItem('token');
        if (!token) return;
        
        const response = await fetch('/api/chats/unread', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (response.ok) {
            const data = await response.json();
            const unreadCount = data.total_unread || 0;
            
            const badge = document.getElementById('chatUnreadBadge');
            if (badge) {
                if (unreadCount > 0) {
                    badge.textContent = unreadCount > 99 ? '99+' : unreadCount;
                    badge.style.display = 'inline-block';
                } else {
                    badge.style.display = 'none';
                }
            }
        }
    } catch (error) {
        console.error('Error loading unread count:', error);
    }
}

// ========== ПОДСВЕТКА АКТИВНОЙ СТРАНИЦЫ ==========
function highlightActivePage() {
    // Получаем имя текущего файла без расширения (например, 'documents')
    const path = window.location.pathname;
    const currentPage = path.substring(path.lastIndexOf('/') + 1).replace('.html', '');
    
    const menuItems = document.querySelectorAll('.menu-item[data-page]');
    
    menuItems.forEach(item => {
        const page = item.dataset.page;
        
        // Сопоставляем
        if (
            currentPage === page || 
            (currentPage === 'admin_base' && page === 'admin') ||
            (currentPage === 'base' && page === 'base')
        ) {
            item.classList.add('active');
        } else {
            item.classList.remove('active');
        }
    });
}

// ========== УПРАВЛЕНИЕ ТЕМОЙ ==========

// Apply theme to DOM
function applyTheme(theme) {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', normalized);

    const themeIconImg = document.getElementById('themeIconImg');
    if (themeIconImg) {
        if (normalized === 'light') {
            themeIconImg.src = '../materials/icons8-солнце-96.png';
            themeIconImg.alt = 'Светлая тема';
        } else {
            themeIconImg.src = '../materials/icons8-луна-96.png';
            themeIconImg.alt = 'Тёмная тема';
        }
    }

    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn) {
        themeBtn.classList.remove('light', 'dark');
        themeBtn.classList.add(normalized);
    }

    try {
        document.querySelectorAll('.theme-option[data-theme]').forEach(option => {
            option.classList.toggle('active', option.dataset.theme === normalized);
        });
    } catch (e) {}

    localStorage.setItem('theme', normalized);
    window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: normalized } }));
}

function initTheme() {
    const savedTheme = (typeof getPreferredTheme === 'function') ? getPreferredTheme() : (localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');
    applyTheme(savedTheme);

    const themeBtn = document.getElementById('themeToggle');
    if (!themeBtn || themeBtn.dataset.themeBound === '1') return;
    themeBtn.dataset.themeBound = '1';

    themeBtn.addEventListener('click', () => {
        const currentTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        const newTheme = currentTheme === 'light' ? 'dark' : 'light';
        themeBtn.classList.add('rotate');
        setTimeout(() => applyTheme(newTheme), 30);
        setTimeout(() => themeBtn.classList.remove('rotate'), 300);
    });
}

// ========== ИНИЦИАЛИЗАЦИЯ ВЫПАДАЮЩЕГО МЕНЮ АВАТАРА ==========
function initUserDropdown() {
    const avatarBtn = document.getElementById('userAvatarBtn');
    const dropdown = document.getElementById('userDropdown');
    const userMenu = document.getElementById('userMenu');
    
    if (avatarBtn && dropdown && userMenu) {
        if (avatarBtn.dataset.bound === '1') return;
        avatarBtn.dataset.bound = '1';
        avatarBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            const isOpen = userMenu.classList.toggle('open');
            dropdown.classList.toggle('show', isOpen);
        });
        
        // Закрываем при клике вне
        document.addEventListener('click', (e) => {
            if (!userMenu.contains(e.target)) {
                userMenu.classList.remove('open');
                dropdown.classList.remove('show');
            }
        });
        
        // Закрываем при клике на пункты (кроме шапки — она ведёт на профиль)
        userMenu.querySelectorAll('.dropdown-item').forEach(item => {
            item.addEventListener('click', () => {
                userMenu.classList.remove('open');
                dropdown.classList.remove('show');
            });
        });
        
        // Не вешаем обработчик на .dropdown-header — браузер сам переходит по ссылке
    }
}

// ========== ВЫХОД ИЗ СИСТЕМЫ ==========
 async function logout() {
    try {
        const token = localStorage.getItem('token');
        if (token) {
            await fetch('/api/auth/logout', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
        }
    } catch (error) {
        console.error('Logout error:', error);
    } finally {
        localStorage.removeItem('token');
        localStorage.removeItem('kisLastUserActivityAt');
        localStorage.removeItem('kisLastSessionPingAt');
        window.location.href = '/html/login.html';
    }
}

function initLogout() {
    // Кнопка выхода в старом меню (если есть)
    const oldLogoutBtn = document.querySelector('.logout-item .left_menu_pagelink');
    if (oldLogoutBtn) {
        oldLogoutBtn.addEventListener('click',  async (e) => {
            e.preventDefault();
            await logout();
        });
    }
    
    // Кнопка выхода в новом выпадающем меню
    const dropdownLogoutBtn = document.getElementById('dropdownLogoutBtn');
    if (dropdownLogoutBtn) {
        dropdownLogoutBtn.addEventListener('click',  async (e) => {
            e.preventDefault();
            await logout();
        });
    }
}

// ========== ИНИЦИАЛИЗАЦИЯ ==========
// Apply saved accent early for all pages
try { initAccentColorGlobal(); } catch (e) {}

// ========== Initialization ==========
document.addEventListener('DOMContentLoaded',  async () => {
    try { initAccentColorGlobal(); } catch (e) {}
    try { await loadUserDataForMenu(); } catch (e) { console.error('loadUserDataForMenu error:', e); }
    try { loadUnreadCount(); } catch (e) { console.error('loadUnreadCount error:', e); }
    try { highlightActivePage(); } catch (e) { console.error('highlightActivePage error:', e); }
    try { initTheme(); } catch (e) { console.error('initTheme error:', e); }
    try { initUserDropdown(); } catch (e) { console.error('initUserDropdown error:', e); }
    try { initLogout(); } catch (e) { console.error('initLogout error:', e); }

    setInterval(() => {
        try { loadUnreadCount(); } catch (e) {}
    }, 30000);
});

// ========== РЕПОРТЫ ТЕСТИРОВЩИКОВ ==========
// Подключаем плавающую кнопку на всех страницах, где есть main.js.
(function loadBugReporter() {
    if (window.__kisBugReporterLoaded || document.querySelector('script[data-bug-reporter]')) return;
    const script = document.createElement('script');
    script.src = '/scripts/bug-report.js';
    script.defer = true;
    script.dataset.bugReporter = '1';
    document.head.appendChild(script);
})();

// ========== АВТОМАТИЧЕСКИЙ ВЫХОД ПОСЛЕ ЧАСА БЕЗДЕЙСТВИЯ ==========
// Сервер тоже завершает такую сессию, но таймер в браузере нужен, чтобы
// фоновые опросы счётчиков не удерживали открытую вкладку авторизованной.
(function initSessionIdleGuard() {
    const IDLE_LIMIT_MS = 60 * 60 * 1000;
    const ACTIVITY_KEY = 'kisLastUserActivityAt';
    // Пока пользователь действительно работает, раз в 5 минут продлеваем
    // серверную сессию. Фоновые опросы счётчиков этого не делают.
    const PING_KEY = 'kisLastSessionPingAt';
    const PING_INTERVAL_MS = 5 * 60 * 1000;
    if (window.location.pathname.includes('/login.html')) return;
    if (!localStorage.getItem('token')) return;

    if (!localStorage.getItem(ACTIVITY_KEY)) {
        localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
    }

    const pingSession = async () => {
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            const response = await fetch('/api/auth/me', {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (response.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem(ACTIVITY_KEY);
                localStorage.removeItem(PING_KEY);
                window.location.replace('/html/login.html?error=unauthorized');
            }
        } catch (e) {}
    };

    let lastWrite = 0;
    const markActivity = () => {
        const now = Date.now();
        if (now - lastWrite < 5000) return;
        lastWrite = now;
        try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch (e) {}
        const lastPing = Number(localStorage.getItem(PING_KEY)) || 0;
        if (now - lastPing >= PING_INTERVAL_MS) {
            try { localStorage.setItem(PING_KEY, String(now)); } catch (e) {}
            pingSession();
        }
    };

    ['pointerdown', 'keydown', 'mousemove', 'wheel', 'touchstart', 'scroll'].forEach(eventName => {
        window.addEventListener(eventName, markActivity, { passive: true, capture: true });
    });

    let timer = null;
    const finishIdleSession = async () => {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        const token = localStorage.getItem('token');
        if (!token) return;
        try {
            await fetch('/api/auth/logout', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}` }
            });
        } catch (e) {}
        localStorage.removeItem('token');
        localStorage.removeItem(ACTIVITY_KEY);
        localStorage.removeItem(PING_KEY);
        if (!window.location.pathname.includes('/login.html')) {
            window.location.replace('/html/login.html?error=idle');
        }
    };

    const checkIdle = () => {
        if (!localStorage.getItem('token')) {
            if (timer) clearInterval(timer);
            return;
        }
        const lastActivity = Number(localStorage.getItem(ACTIVITY_KEY)) || 0;
        if (!lastActivity) {
            markActivity();
            return;
        }
        if (Date.now() - lastActivity >= IDLE_LIMIT_MS) {
            finishIdleSession();
        }
    };

    timer = setInterval(checkIdle, 30000);
    checkIdle();
})();