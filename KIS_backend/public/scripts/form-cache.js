// =====================================================
// КЭШ НЕСОХРАНЁННЫХ ФОРМ (АВТОСОХРАНЕНИЕ ВВЕДЁННЫХ ДАННЫХ)
// =====================================================
// Хранит заполненные поля в localStorage на ограниченное время (TTL),
// чтобы при потере сети, перезагрузке или случайном закрытии карточки
// введённые данные не пропадали. Пароли и файлы никогда не кэшируются.

(function () {
    'use strict';

    const PREFIX = 'kis_form_cache_v1';
    const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 часа
    const SAVE_DEBOUNCE_MS = 350;

    function getCurrentUserId() {
        if (window.currentUser && window.currentUser.id) return String(window.currentUser.id);
        const direct = localStorage.getItem('userId');
        if (direct) return String(direct);
        try {
            const token = localStorage.getItem('token');
            if (token && token.split('.').length === 3) {
                const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
                if (payload && payload.id) return String(payload.id);
            }
        } catch (_) {}
        return 'guest';
    }

    function getStorageKey(key) {
        return `${PREFIX}:${getCurrentUserId()}:${String(key)}`;
    }

    function prune() {
        try {
            const prefix = `${PREFIX}:${getCurrentUserId()}:`;
            const now = Date.now();
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (!k || !k.startsWith(prefix)) continue;
                try {
                    const entry = JSON.parse(localStorage.getItem(k) || 'null');
                    if (!entry || !entry.expiresAt || entry.expiresAt <= now) {
                        localStorage.removeItem(k);
                    }
                } catch (_) {
                    localStorage.removeItem(k);
                }
            }
        } catch (_) {}
    }

    function save(key, data, ttlMs = DEFAULT_TTL_MS) {
        try {
            const now = Date.now();
            const entry = {
                key: String(key),
                savedAt: now,
                expiresAt: now + Math.max(60 * 1000, Number(ttlMs) || DEFAULT_TTL_MS),
                data: JSON.parse(JSON.stringify(data))
            };
            localStorage.setItem(getStorageKey(key), JSON.stringify(entry));
            return true;
        } catch (error) {
            console.warn('Не удалось сохранить черновик формы:', error);
            return false;
        }
    }

    function load(key) {
        try {
            const raw = localStorage.getItem(getStorageKey(key));
            if (!raw) return null;
            const entry = JSON.parse(raw);
            if (!entry || !entry.data) return null;
            if (!entry.expiresAt || entry.expiresAt <= Date.now()) {
                localStorage.removeItem(getStorageKey(key));
                return null;
            }
            return entry;
        } catch (_) {
            try { localStorage.removeItem(getStorageKey(key)); } catch (_) {}
            return null;
        }
    }

    function clear(key) {
        try {
            localStorage.removeItem(getStorageKey(key));
        } catch (_) {}
    }

    function clearAll() {
        try {
            const prefix = `${PREFIX}:${getCurrentUserId()}:`;
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith(prefix)) keys.push(k);
            }
            keys.forEach(k => localStorage.removeItem(k));
        } catch (_) {}
    }

    function getFieldId(el) {
        if (el.dataset.fieldKey) return `fk:${el.dataset.fieldKey}`;
        if (el.dataset.cacheKey) return `ck:${el.dataset.cacheKey}`;
        if (el.name) return `name:${el.name}`;
        if (el.id) return `id:${el.id}`;
        return null;
    }

    function isCacheable(el) {
        if (!el || el.disabled || el.readOnly) return false;
        if (el.closest('[data-no-cache]')) return false;
        const tag = el.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
        const type = String(el.type || '').toLowerCase();
        if (type === 'file' || type === 'password' || type === 'button' || type === 'submit' || type === 'reset' || type === 'image') return false;
        if (!getFieldId(el)) return false;
        return true;
    }

    function capture(container) {
        const values = {};
        if (!container) return values;
        container.querySelectorAll('input, textarea, select').forEach(el => {
            if (!isCacheable(el)) return;
            const id = getFieldId(el);
            if (el.type === 'checkbox') {
                values[id] = Boolean(el.checked);
            } else if (el.type === 'radio') {
                if (el.checked) values[id] = el.value;
                else if (!(id in values)) values[id] = null;
            } else if (el.multiple && el.tagName === 'SELECT') {
                values[id] = Array.from(el.selectedOptions).map(o => o.value);
            } else {
                values[id] = el.value;
            }
        });
        return values;
    }

    function restore(container, values) {
        if (!container || !values) return 0;
        let restored = 0;
        container.querySelectorAll('input, textarea, select').forEach(el => {
            if (!isCacheable(el)) return;
            const id = getFieldId(el);
            if (!(id in values)) return;
            const value = values[id];
            let changed = false;
            if (el.type === 'checkbox') {
                const next = Boolean(value);
                changed = el.checked !== next;
                el.checked = next;
            } else if (el.type === 'radio') {
                const next = value !== null && String(value) === String(el.value);
                changed = el.checked !== next;
                el.checked = next;
            } else if (el.multiple && el.tagName === 'SELECT') {
                const wanted = new Set(Array.isArray(value) ? value.map(String) : []);
                Array.from(el.options).forEach(opt => {
                    const next = wanted.has(opt.value);
                    if (opt.selected !== next) { opt.selected = next; changed = true; }
                });
            } else if (el.value !== String(value ?? '')) {
                el.value = value == null ? '' : String(value);
                changed = true;
            }
            if (changed) {
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                restored += 1;
            }
        });
        return restored;
    }

    function bind(containerOrSelector, key, options = {}) {
        const container = typeof containerOrSelector === 'string'
            ? document.querySelector(containerOrSelector)
            : containerOrSelector;
        if (!container) return { save: () => false, restore: () => 0, clear: () => {}, detach: () => {} };

        const ttlMs = options.ttlMs || DEFAULT_TTL_MS;
        const onRestore = typeof options.onRestore === 'function' ? options.onRestore : null;
        let timer = null;

        const flush = () => {
            if (timer) { clearTimeout(timer); timer = null; }
            const values = capture(container);
            if (Object.keys(values).length === 0) return false;
            return save(key, values, ttlMs);
        };

        const schedule = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(flush, options.debounceMs || SAVE_DEBOUNCE_MS);
        };

        const onEvent = (event) => {
            if (isCacheable(event.target)) schedule();
        };

        const onPageHide = () => { if (timer) flush(); };

        container.addEventListener('input', onEvent);
        container.addEventListener('change', onEvent);
        window.addEventListener('pagehide', onPageHide);
        document.addEventListener('visibilitychange', onPageHide);
        window.addEventListener('offline', onPageHide);

        return {
            key: String(key),
            flush,
            save: flush,
            restore() {
                const entry = load(key);
                if (!entry) return null;
                const count = restore(container, entry.data);
                if (onRestore) onRestore(entry, count);
                return entry;
            },
            clear() {
                if (timer) { clearTimeout(timer); timer = null; }
                clear(key);
            },
            detach() {
                onPageHide();
                container.removeEventListener('input', onEvent);
                container.removeEventListener('change', onEvent);
                window.removeEventListener('pagehide', onPageHide);
                document.removeEventListener('visibilitychange', onPageHide);
                window.removeEventListener('offline', onPageHide);
            }
        };
    }

    // Восстановление визуальных тегов выбранных пользователей в формах задач
    // (скрытые поля form_field_assignee / form_field_observers уже заполнены restore()).
    function restoreTaskUserTags(data) {
        if (!data || typeof window.updateSelectedUsersDisplay !== 'function') return;
        const users = Array.isArray(window.allUsersList) ? window.allUsersList : [];
        ['assignee', 'observers'].forEach(fieldKey => {
            const cacheId = `id:form_field_${fieldKey}`;
            if (!(cacheId in data)) return;
            const ids = String(data[cacheId] || '')
                .split(',')
                .map(x => parseInt(x, 10))
                .filter(x => !isNaN(x) && x > 0);
            const selected = ids.map(uid => users.find(u => u.id === uid) || {
                id: uid,
                surname: 'Пользователь',
                name: String(uid)
            });
            window.updateSelectedUsersDisplay(fieldKey, selected, ids, fieldKey === 'observers');
        });
    }

    function formatSavedAt(savedAt) {
        const diff = Math.max(0, Date.now() - Number(savedAt || 0));
        const minutes = Math.floor(diff / 60000);
        if (minutes < 1) return 'только что';
        if (minutes < 60) return `${minutes} ${minutes === 1 ? 'минуту' : 'минут'} назад`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} ${hours === 1 ? 'час' : 'часов'} назад`;
        return new Date(savedAt).toLocaleDateString('ru-RU');
    }

    prune();

    window.KISFormCache = {
        TTL_MS: DEFAULT_TTL_MS,
        save,
        load,
        clear,
        clearAll,
        prune,
        capture,
        restore,
        bind,
        restoreTaskUserTags,
        formatSavedAt,
        getCurrentUserId
    };
})();
