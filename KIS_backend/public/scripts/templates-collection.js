/* =====================================================
   СБОРНИК ШАБЛОНОВ
   Единая витрина личных, отдельских и общих шаблонов
   задач, документов и процессов.
   ===================================================== */
(function () {
    'use strict';

    if (window.KisTemplates) return;

    const TYPE_META = {
        task: {
            label: 'Задача',
            icon: '../materials/icons8-задачи-96.png',
            empty: 'Шаблоны задач'
        },
        document: {
            label: 'Документ',
            icon: '../materials/icons8-документ-96.png',
            empty: 'Шаблоны документов'
        },
        workflow: {
            label: 'Процесс',
            icon: '../materials/icons8-процесс-96.png',
            empty: 'Шаблоны процессов'
        }
    };

    const SCOPE_ORDER = { all: 0, department: 1, restricted: 2, personal: 3 };
    const ALL_KINDS = ['task', 'document', 'workflow'];

    const DETAIL_ENDPOINTS = {
        task: '/api/task-templates/',
        document: '/api/document-templates/',
        workflow: '/api/workflow-templates/'
    };

    const FIELD_TYPE_LABELS = {
        text: 'Текст',
        textarea: 'Многострочный текст',
        date: 'Дата',
        datetime: 'Дата и время',
        select: 'Список',
        checkbox: 'Флажок',
        number: 'Число',
        user: 'Пользователь',
        'multi-user': 'Несколько пользователей',
        file: 'Файл'
    };

    const STEP_TYPE_LABELS = {
        approval: 'Согласование',
        signature: 'Подписание',
        review: 'Рассмотрение',
        visa: 'Виза',
        notification: 'Уведомление'
    };

    const ASSIGNEE_TYPE_LABELS = {
        user: 'Пользователь',
        author: 'Автор документа',
        department_manager: 'Руководитель отдела',
        post: 'Должность',
        role: 'Роль'
    };

    const state = {
        items: [],
        scope: 'all',
        type: 'all',
        query: '',
        kinds: ALL_KINDS.slice(),
        loading: null,
        initialized: false,
        loadedAt: 0
    };

    function readAllowedKinds() {
        const holders = document.querySelectorAll('[data-template-kinds]');
        if (!holders.length) return ALL_KINDS.slice();
        const kinds = [];
        holders.forEach(holder => {
            String(holder.dataset.templateKinds || '')
                .split(',')
                .map(value => value.trim())
                .filter(value => ALL_KINDS.includes(value))
                .forEach(value => {
                    if (!kinds.includes(value)) kinds.push(value);
                });
        });
        return kinds.length ? kinds : ALL_KINDS.slice();
    }

    function kindAllowed(kind) {
        return state.kinds.includes(kind);
    }

    function escapeHtml(value) {
        if (typeof window.escapeHtml === 'function') {
            try { return window.escapeHtml(value); } catch (error) { /* fallback ниже */ }
        }
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function notify(message, type) {
        if (typeof window.showToast === 'function') {
            window.showToast(message, type || 'info');
        } else {
            console[type === 'error' ? 'error' : 'log'](message);
        }
    }

    function token() {
        return localStorage.getItem('token') || '';
    }

    async function api(path, options) {
        const opts = options || {};
        const headers = Object.assign({}, opts.headers || {});
        const jwt = token();
        if (jwt) headers.Authorization = 'Bearer ' + jwt;
        if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
        }
        const response = await fetch(path, Object.assign({}, opts, { headers }));
        let data = null;
        try { data = await response.json(); } catch (error) { data = null; }
        if (!response.ok) {
            const message = (data && (data.error || data.message)) || 'Ошибка запроса';
            const err = new Error(message);
            err.status = response.status;
            throw err;
        }
        return data || {};
    }

    function normalizeScope(item, kind) {
        const raw = String(item && item.scope ? item.scope : '').toLowerCase();
        if (raw === 'personal' || raw === 'department' || raw === 'all' || raw === 'restricted') {
            return raw;
        }
        if (raw === 'company' || raw === 'corporate' || raw === 'public' || raw === 'global') return 'all';
        if (item && item.is_shared === true) return 'department';

        const access = String(item && item.access_mode ? item.access_mode : '').toLowerCase();
        if (access === 'all') return 'all';
        if (access === 'department') return 'department';
        if (access === 'role' || access === 'users') return 'restricted';

        return kind === 'task' ? 'personal' : 'personal';
    }

    function scopeLabel(scope) {
        switch (scope) {
            case 'all': return 'Общий';
            case 'department': return 'Для отдела';
            case 'restricted': return 'Ограниченный';
            default: return 'Личный';
        }
    }

    function ownerName(item, kind) {
        if (item.owner_name) return item.owner_name;
        if (item.created_by_name) return item.created_by_name;
        if (item.owner_surname) {
            return [item.owner_surname, item.owner_name].filter(Boolean).join(' ');
        }
        return '';
    }

    function normalizeItem(item, kind) {
        const meta = TYPE_META[kind];
        const scope = normalizeScope(item, kind);
        return Object.assign({}, item, {
            _kind: kind,
            _scope: scope,
            _typeLabel: meta.label,
            _icon: meta.icon,
            _owner: ownerName(item, kind),
            _department: item.department_name || '',
            _usage: Number(item.usage_count) || 0,
            _description: item.description || ''
        });
    }

    async function fetchAll(force) {
        if (!force && state.loadedAt && Date.now() - state.loadedAt < 60 * 1000) {
            return state.items;
        }
        const requests = [];
        const labels = [];
        if (kindAllowed('task')) {
            requests.push(api('/api/task-templates?limit=500').then(data => (data.templates || []).map(t => normalizeItem(t, 'task'))));
            labels.push('задач');
        }
        if (kindAllowed('document')) {
            requests.push(api('/api/document-templates?limit=500&active_only=true').then(data => (data.templates || []).map(t => normalizeItem(t, 'document'))));
            labels.push('документов');
        }
        if (kindAllowed('workflow')) {
            requests.push(api('/api/workflow-templates?limit=500&active_only=true').then(data => (data.templates || []).map(t => normalizeItem(t, 'workflow'))));
            labels.push('процессов');
        }
        const results = await Promise.allSettled(requests);
        const items = [];
        const failed = [];
        results.forEach((result, index) => {
            if (result.status === 'fulfilled') {
                items.push.apply(items, result.value);
            } else {
                failed.push(labels[index] || 'шаблонов');
            }
        });
        state.items = items;
        state.loadedAt = Date.now();
        if (failed.length) {
            notify('Не удалось загрузить шаблоны ' + failed.join(', '), 'error');
        }
        return items;
    }

    function ensureLoaded(force) {
        if (!state.loading || force) {
            state.loading = fetchAll(force).finally(() => { state.loading = null; });
        }
        return state.loading;
    }

    function matchesType(item, type) {
        if (!kindAllowed(item._kind)) return false;
        return !type || type === 'all' || item._kind === type;
    }

    function matchesScope(item, scope) {
        if (!scope || scope === 'all') return true;
        if (scope === 'shared') return item._scope === 'all' || item._scope === 'department';
        if (scope === 'company') return item._scope === 'all';
        return item._scope === scope;
    }

    function matchesQuery(item) {
        const query = String(state.query || '').trim().toLowerCase();
        if (!query) return true;
        const haystack = [
            item.name,
            item._description,
            item._owner,
            item._department,
            item._typeLabel
        ].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(query);
    }

    function filtered(type, scope) {
        return state.items
            .filter(item => matchesType(item, type) && matchesScope(item, scope) && matchesQuery(item))
            .sort((a, b) => {
                const byScope = (SCOPE_ORDER[a._scope] ?? 9) - (SCOPE_ORDER[b._scope] ?? 9);
                if (byScope !== 0) return byScope;
                return b._usage - a._usage;
            });
    }

    function actionButtons(item, compact, mode) {
        const canEdit = item.can_edit !== false && item.can_manage !== false;
        if (mode === 'admin') {
            const buttons = [];
            const preview = item._kind === 'task' ? 'Использовать шаблон' : 'Открыть в делопроизводстве';
            buttons.push('<button type="button" class="template-action" data-action="use" title="' + preview + '"><img src="../materials/icons8-просмотр-96.png" class="ui-icon ui-icon-sm" alt="' + preview + '"></button>');
            if (canEdit) {
                buttons.push('<button type="button" class="template-action" data-action="edit" title="Редактировать шаблон"><img src="../materials/icons8-карандаш-96.png" class="ui-icon ui-icon-sm" alt="Редактировать"></button>');
                buttons.push('<button type="button" class="template-action" data-action="delete" title="Удалить шаблон"><img src="../materials/icons8-удалить-96.png" class="ui-icon ui-icon-sm" alt="Удалить"></button>');
            }
            return buttons.join('');
        }
        if (item._kind === 'task') {
            const buttons = [
                '<button type="button" class="template-action" data-action="use" title="Использовать шаблон"><img src="../materials/icons8-просмотр-96.png" class="ui-icon ui-icon-sm" alt="Использовать"></button>'
            ];
            if (canEdit) {
                buttons.push('<button type="button" class="template-action" data-action="edit" title="Редактировать шаблон"><img src="../materials/icons8-карандаш-96.png" class="ui-icon ui-icon-sm" alt="Редактировать"></button>');
                buttons.push('<button type="button" class="template-action" data-action="delete" title="Удалить шаблон"><img src="../materials/icons8-удалить-96.png" class="ui-icon ui-icon-sm" alt="Удалить"></button>');
            }
            return buttons.join('');
        }
        const tab = item._kind === 'workflow' ? 'workflows' : 'templates';
        const label = item._kind === 'workflow' ? 'Открыть шаблоны процессов' : 'Открыть шаблоны документов';
        return '<a class="template-action" href="/html/docflow.html?tab=' + tab + '" title="' + label + '"><img src="../materials/icons8-ссылка-96.png" class="ui-icon ui-icon-sm" alt="Открыть"></a>';
    }

    function cardHtml(item, compact, mode) {
        const owner = item._owner ? '<span class="template-owner">' + escapeHtml(item._owner) + '</span>' : '';
        const department = item._department && item._scope === 'department'
            ? '<span class="template-owner">' + escapeHtml(item._department) + '</span>'
            : '';
        return ''
            + '<article class="template-card template-card-' + item._kind + (compact ? ' template-card-compact' : '') + '" data-template-id="' + escapeHtml(item.id) + '" data-template-kind="' + item._kind + '" role="button" tabindex="0" aria-label="Просмотреть шаблон ' + escapeHtml(item.name || '') + '">'
            + '  <div class="template-card-header">'
            + '    <div class="template-card-icon"><img src="' + item._icon + '" class="ui-icon ui-icon-lg" alt=""></div>'
            + '    <span class="template-card-type">' + escapeHtml(item._typeLabel) + '</span>'
            + '  </div>'
            + '  <h3 class="template-card-title">' + escapeHtml(item.name || 'Без названия') + '</h3>'
            + '  <p class="template-card-desc">' + escapeHtml(item._description || 'Нет описания') + '</p>'
            + '  <div class="template-card-tags">'
            + '    <span class="template-scope-badge" data-scope="' + item._scope + '">' + escapeHtml(scopeLabel(item._scope)) + '</span>'
            + owner + department
            + '  </div>'
            + '  <div class="template-card-meta">'
            + '    <span>' + item._usage + ' использований</span>'
            + '    <div class="template-card-actions">' + actionButtons(item, compact, mode) + '</div>'
            + '  </div>'
            + '</article>';
    }

    function emptyHtml(text, withButton) {
        return ''
            + '<div class="empty-templates">'
            + '  <div class="empty-icon"><img src="../materials/icons8-шаблон-64.png" class="ui-icon ui-icon-xl" alt=""></div>'
            + '  <h3>' + escapeHtml(text) + '</h3>'
            + '  <p>Измените фильтр или создайте новый шаблон</p>'
            + (withButton ? '<button type="button" class="buttonbase" data-action="create">+ Создать шаблон</button>' : '')
            + '</div>';
    }

    function renderGrid(containerId, options) {
        const container = document.getElementById(containerId);
        if (!container) return;
        const opts = options || {};
        const list = filtered(opts.type || state.type, opts.scope || state.scope);
        const limited = opts.limit ? list.slice(0, opts.limit) : list;
        if (!list.length) {
            container.innerHTML = emptyHtml(opts.emptyText || 'Шаблоны не найдены', opts.emptyButton !== false);
            return;
        }
        container.innerHTML = '<div class="templates-grid' + (opts.compact ? ' templates-grid-compact' : '') + '">'
            + limited.map(item => cardHtml(item, opts.compact)).join('')
            + '</div>';
    }

    function renderLibrary() {
        renderGrid('templatesGridContainer', { emptyText: 'Нет доступных шаблонов' });
    }

    // Витрина общих шаблонов в панели администратора.
    function renderAdminGrid() {
        const container = document.getElementById('adminTemplatesGrid');
        if (!container) return;
        const list = filtered(state.type, state.scope);
        if (!list.length) {
            container.innerHTML = emptyHtml('Общие шаблоны не найдены', false);
            return;
        }
        container.innerHTML = '<div class="templates-grid">'
            + list.map(item => cardHtml(item, false, 'admin')).join('')
            + '</div>';
    }

    function renderAll() {
        renderLibrary();
        renderAdminGrid();
    }

    function setScope(scope) {
        state.scope = scope || 'all';
        document.querySelectorAll('.template-scope-tab').forEach(tab => {
            const active = (tab.dataset.scope || 'all') === state.scope;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderAll();
    }

    function setType(type) {
        const next = type || 'all';
        state.type = next !== 'all' && !kindAllowed(next) ? 'all' : next;
        document.querySelectorAll('.template-type-filter .filter-btn').forEach(btn => {
            btn.classList.toggle('active', (btn.dataset.type || 'all') === state.type);
        });
        renderAll();
    }

    function applyPageScope() {
        state.kinds = readAllowedKinds();
        state.type = 'all';
        const defaultHolder = document.querySelector('[data-template-default-scope]');
        if (defaultHolder && defaultHolder.dataset.templateDefaultScope) {
            state.scope = defaultHolder.dataset.templateDefaultScope;
        }
        document.querySelectorAll('.template-scope-tab').forEach(tab => {
            const scope = tab.dataset.scope || 'all';
            const active = scope === state.scope;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll('.template-type-filter .filter-btn').forEach(btn => {
            const type = btn.dataset.type || 'all';
            const visible = type === 'all' ? state.kinds.length > 1 : kindAllowed(type);
            btn.hidden = !visible;
            btn.classList.toggle('active', type === 'all');
        });
        document.querySelectorAll('.template-type-filter').forEach(filter => {
            filter.hidden = state.kinds.length <= 1;
        });
        // Ограниченный доступ есть только у документов и процессов;
        // на странице задач эта вкладка всегда была бы пустой.
        const supportsRestricted = kindAllowed('document') || kindAllowed('workflow');
        document.querySelectorAll('.template-scope-tab').forEach(tab => {
            if ((tab.dataset.scope || '') === 'restricted') tab.hidden = !supportsRestricted;
        });
    }

    function wireControls() {
        document.querySelectorAll('.template-scope-tab').forEach(tab => {
            if (tab.dataset.kisBound === '1') return;
            tab.dataset.kisBound = '1';
            tab.addEventListener('click', () => setScope(tab.dataset.scope || 'all'));
        });
        document.querySelectorAll('.template-type-filter .filter-btn').forEach(btn => {
            if (btn.dataset.kisBound === '1') return;
            btn.dataset.kisBound = '1';
            btn.addEventListener('click', () => setType(btn.dataset.type || 'all'));
        });
        document.querySelectorAll('[data-action="create"]').forEach(btn => {
            if (btn.dataset.kisBound === '1') return;
            btn.dataset.kisBound = '1';
            btn.addEventListener('click', openCreate);
        });
    }

    function findItem(card) {
        const id = Number(card.dataset.templateId);
        const kind = card.dataset.templateKind;
        return state.items.find(item => Number(item.id) === id && item._kind === kind);
    }

    // =================================================
    // КАРТОЧКА ШАБЛОНА: ПРОСМОТР ХАРАКТЕРИСТИК
    // =================================================

    let detailsModal = null;
    let detailsItem = null;

    function detailsValue(value) {
        if (value === null || value === undefined || value === '') return '—';
        return escapeHtml(String(value));
    }

    function formatDetailsDate(value) {
        if (!value) return '';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleDateString('ru-RU');
    }

    function detailsRow(label, value) {
        return ''
            + '<div class="template-details-row">'
            + '  <span class="template-details-label">' + escapeHtml(label) + '</span>'
            + '  <span class="template-details-value">' + detailsValue(value) + '</span>'
            + '</div>';
    }

    function detailsFields(fields) {
        if (!Array.isArray(fields) || fields.length === 0) {
            return '<p class="template-details-empty">Дополнительные поля не заданы</p>';
        }
        return '<div class="template-details-fields">' + fields.map(field => {
            const type = FIELD_TYPE_LABELS[field.type] || field.type || 'Поле';
            const options = Array.isArray(field.options) && field.options.length
                ? '<span class="template-details-field-options">' + field.options.map(opt => escapeHtml(String(opt))).join(' · ') + '</span>'
                : '';
            const required = field.required
                ? '<span class="template-details-required">обязательное</span>'
                : '';
            return ''
                + '<div class="template-details-field">'
                + '  <div class="template-details-field-head">'
                + '    <span class="template-details-field-label">' + escapeHtml(field.label || field.key || 'Поле') + '</span>'
                + '    <span class="template-details-field-type">' + escapeHtml(type) + '</span>'
                + '  </div>'
                + '  <div class="template-details-field-meta">' + required + options + '</div>'
                + '</div>';
        }).join('') + '</div>';
    }

    function detailsSteps(steps) {
        if (!Array.isArray(steps) || steps.length === 0) {
            return '<p class="template-details-empty">Этапы не заданы</p>';
        }
        return '<ol class="template-details-steps">' + steps.map((step, index) => {
            const typeLabel = STEP_TYPE_LABELS[step.type] || '';
            const target = (step.user && step.user.full_name)
                || (step.post && step.post.name)
                || (step.role && step.role.name)
                || ASSIGNEE_TYPE_LABELS[step.assignee_type]
                || '';
            const title = step.role_label || typeLabel || ('Этап ' + (index + 1));
            const metaParts = [];
            if (step.role_label && typeLabel) metaParts.push(typeLabel);
            if (target) metaParts.push(target);
            if (step.department && step.department.name) metaParts.push(step.department.name);
            return ''
                + '<li class="template-details-step">'
                + '  <span class="template-details-step-index">' + (index + 1) + '</span>'
                + '  <div class="template-details-step-body">'
                + '    <span class="template-details-step-title">' + escapeHtml(title) + '</span>'
                + (metaParts.length ? '<span class="template-details-step-meta">' + escapeHtml(metaParts.join(' · ')) + '</span>' : '')
                + '  </div>'
                + '</li>';
        }).join('') + '</ol>';
    }

    function renderDetails(item, full) {
        const data = Object.assign({}, item, full || {});
        const kind = item._kind;
        const scope = normalizeScope(data, kind);
        const owner = ownerName(data, kind);
        const usage = Number(data.usage_count) || 0;
        const description = data.description || '';

        const rows = [
            detailsRow('Тип', item._typeLabel),
            detailsRow('Доступ', scopeLabel(scope))
        ];
        if (owner) rows.push(detailsRow('Автор', owner));
        if (data.department_name) rows.push(detailsRow('Отдел', data.department_name));
        if (usage) rows.push(detailsRow('Использований', usage));

        if (kind === 'document') {
            if (data.document_type_name) rows.push(detailsRow('Тип документа', data.document_type_name));
            if (data.version) rows.push(detailsRow('Версия', 'v' + data.version));
            if (data.default_workflow_name) rows.push(detailsRow('Маршрут по умолчанию', data.default_workflow_name));
            if (data.template_file_name) rows.push(detailsRow('Файл шаблона', data.template_file_name));
        } else if (kind === 'workflow') {
            const stepCount = data.steps_count != null
                ? Number(data.steps_count)
                : (Array.isArray(data.steps) ? data.steps.length : 0);
            rows.push(detailsRow('Количество этапов', stepCount));
        } else if (data.created_at) {
            rows.push(detailsRow('Создан', formatDetailsDate(data.created_at)));
        }

        const templateData = data.template_data || {};
        const extraRows = [];
        if (kind === 'task') {
            if (templateData.defaultPriority) {
                extraRows.push(detailsRow('Приоритет по умолчанию', templateData.defaultPriority));
            }
            if (templateData.defaultDeadlineDays) {
                extraRows.push(detailsRow('Срок по умолчанию', templateData.defaultDeadlineDays + ' дн.'));
            }
            if (templateData.fixedDeadline) {
                extraRows.push(detailsRow('Фиксированный срок', formatDetailsDate(templateData.fixedDeadline)));
            }
        }

        const editBtn = detailsModal.querySelector('#templateDetailsEditBtn');
        const canEdit = item.can_edit !== false && item.can_manage !== false;
        if (editBtn) editBtn.hidden = !canEdit;

        const body = detailsModal.querySelector('#templateDetailsBody');
        if (!body) return;
        body.innerHTML = ''
            + '<div class="template-details-top">'
            + '  <div class="template-details-icon"><img src="' + item._icon + '" class="ui-icon ui-icon-xl" alt=""></div>'
            + '  <div class="template-details-intro">'
            + '    <p class="template-details-desc">' + (description ? escapeHtml(description) : 'Без описания') + '</p>'
            + '    <div class="template-details-badges">'
            + '      <span class="template-scope-badge" data-scope="' + scope + '">' + escapeHtml(scopeLabel(scope)) + '</span>'
            + '      <span class="template-card-type">' + escapeHtml(item._typeLabel) + '</span>'
            + '      <span class="template-details-usage">' + usage + ' использований</span>'
            + '    </div>'
            + '  </div>'
            + '</div>'
            + '<div class="template-details-grid">' + rows.join('') + '</div>'
            + (extraRows.length ? '<div class="template-details-grid template-details-grid-extra">' + extraRows.join('') + '</div>' : '')
            + (kind === 'workflow'
                ? '<section class="template-details-section"><h3>Этапы</h3>' + detailsSteps(data.steps) + '</section>'
                : '<section class="template-details-section"><h3>Поля шаблона</h3>' + detailsFields(templateData.fields) + '</section>');
    }

    function ensureDetailsModal() {
        if (detailsModal) return detailsModal;
        detailsModal = document.createElement('div');
        detailsModal.id = 'templateDetailsModal';
        detailsModal.className = 'modal-overlay template-details-modal';
        detailsModal.innerHTML = ''
            + '<div class="modal-content modal-lg template-details-content" role="dialog" aria-modal="true" aria-labelledby="templateDetailsTitle">'
            + '  <div class="modal-header">'
            + '    <h2 id="templateDetailsTitle">Шаблон</h2>'
            + '    <button type="button" class="modal-close" data-details-close aria-label="Закрыть"><img src="../materials/icons8-закрыть-96.png" class="ui-icon ui-icon-sm" alt=""></button>'
            + '  </div>'
            + '  <div class="modal-body template-details-body" id="templateDetailsBody"></div>'
            + '  <div class="modal-footer">'
            + '    <button type="button" class="buttonbase buttonbase-outline" data-details-close>Закрыть</button>'
            + '    <button type="button" class="buttonbase" id="templateDetailsEditBtn" hidden>Редактировать</button>'
            + '  </div>'
            + '</div>';
        document.body.appendChild(detailsModal);

        detailsModal.addEventListener('click', event => {
            if (event.target === detailsModal || event.target.closest('[data-details-close]')) {
                closeDetails();
            }
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && detailsModal && detailsModal.classList.contains('active')) {
                event.stopPropagation();
                closeDetails();
            }
        });
        detailsModal.querySelector('#templateDetailsEditBtn').addEventListener('click', editFromDetails);
        return detailsModal;
    }

    function closeDetails() {
        if (!detailsModal) return;
        detailsModal.classList.remove('active');
        detailsItem = null;
        if (detailsModal.contains(document.activeElement)) {
            document.activeElement.blur();
        }
    }

    async function openDetails(item) {
        ensureDetailsModal();
        detailsItem = item;
        const title = detailsModal.querySelector('#templateDetailsTitle');
        const body = detailsModal.querySelector('#templateDetailsBody');
        const editBtn = detailsModal.querySelector('#templateDetailsEditBtn');
        if (title) title.textContent = item.name || 'Шаблон';
        if (body) body.innerHTML = '<div class="template-details-loading">Загрузка характеристик...</div>';
        if (editBtn) editBtn.hidden = true;
        detailsModal.classList.add('active');

        const endpoint = DETAIL_ENDPOINTS[item._kind];
        let full = {};
        if (endpoint) {
            try {
                const result = await api(endpoint + encodeURIComponent(item.id));
                full = (result && result.template) || {};
            } catch (error) {
                console.warn('Template details load failed:', error);
            }
        }
        if (detailsItem !== item || !detailsModal.classList.contains('active')) return;
        if (title && full.name) title.textContent = full.name;
        renderDetails(item, full);
    }

    async function editFromDetails() {
        const item = detailsItem;
        if (!item) return;
        closeDetails();
        if (item._kind === 'task') {
            await editTaskTemplate(item);
            return;
        }
        const tab = item._kind === 'workflow' ? 'workflows' : 'templates';
        window.location.href = '/html/docflow.html?tab=' + tab + '&edit=' + encodeURIComponent(item.id);
    }

    async function useTaskTemplate(item) {
        if (typeof window.openTaskFromTemplate !== 'function') {
            notify('Форма задачи недоступна на этой странице', 'error');
            return;
        }
        if (typeof window.closeWindow === 'function') {
            window.closeWindow('base-section-templates');
        }
        await window.openTaskFromTemplate(item.id);
        state.loadedAt = 0;
    }

    async function editTaskTemplate(item) {
        if (typeof window.editTemplate === 'function') {
            await window.editTemplate(item.id, 'task');
            state.loadedAt = 0;
        } else {
            // На страницах без конструктора задач открываем его отдельной страницей.
            window.location.href = '/html/tasks.html?editTemplate=' + encodeURIComponent(item.id);
        }
    }

    async function openTemplateEditor(item) {
        if (item._kind === 'task') {
            await editTaskTemplate(item);
            return;
        }
        const tab = item._kind === 'workflow' ? 'workflows' : 'templates';
        window.location.href = '/html/docflow.html?tab=' + tab + '&edit=' + encodeURIComponent(item.id);
    }

    function previewTemplate(item) {
        if (item._kind === 'task') {
            return useTaskTemplate(item);
        }
        const tab = item._kind === 'workflow' ? 'workflows' : 'templates';
        window.location.href = '/html/docflow.html?tab=' + tab;
    }

    async function deleteTemplateItem(item) {
        let confirmed = true;
        if (typeof window.uiConfirm === 'function') {
            confirmed = await window.uiConfirm('Удалить шаблон «' + (item.name || '') + '»?');
        }
        if (!confirmed) return;
        try {
            await api(DETAIL_ENDPOINTS[item._kind] + encodeURIComponent(item.id), { method: 'DELETE' });
            notify('Шаблон удалён', 'success');
            await ensureLoaded(true);
            renderAll();
        } catch (error) {
            notify(error.message || 'Не удалось удалить шаблон', 'error');
        }
    }

    async function deleteTaskTemplate(item) {
        return deleteTemplateItem(item);
    }

    async function onGridClick(event) {
        const action = event.target.closest('[data-action]');
        if (action && action.dataset.action === 'create') {
            openCreate();
            return;
        }
        const card = event.target.closest('.template-card');
        if (!card) return;
        const item = findItem(card);
        if (!item) return;

        if (action) {
            event.preventDefault();
            try {
                if (action.dataset.action === 'use') await previewTemplate(item);
                if (action.dataset.action === 'edit') await openTemplateEditor(item);
                if (action.dataset.action === 'delete') await deleteTemplateItem(item);
            } catch (error) {
                notify(error.message || 'Ошибка выполнения действия', 'error');
            }
            return;
        }

        // Ссылки внутри карточки (например, переход в делопроизводство)
        // оставляем обычной навигацией.
        if (event.target.closest('a')) return;
        await openDetails(item);
    }

    function onCardKeydown(event) {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const card = event.target.closest('.template-card');
        if (!card) return;
        // Enter/Space на кнопках действий внутри карточки не должны
        // открывать окно характеристик.
        if (event.target !== card) return;
        const item = findItem(card);
        if (!item) return;
        event.preventDefault();
        openDetails(item);
    }

    function openCreate() {
        if (typeof window.openTemplateTypeSelector === 'function') {
            window.openTemplateTypeSelector();
            return;
        }
        if (kindAllowed('document') && !kindAllowed('workflow')) {
            window.location.href = '/html/docflow.html?tab=templates&new=1';
            return;
        }
        if (kindAllowed('workflow') && !kindAllowed('document')) {
            window.location.href = '/html/docflow.html?tab=workflows&new=1';
            return;
        }
        notify('Создание шаблонов доступно на странице задач или в делопроизводстве', 'info');
    }

    async function openLibrary() {
        const section = document.getElementById('base-section-templates');
        if (!section) {
            await ensureLoaded();
            return;
        }
        if (typeof window.openWindow === 'function') {
            window.openWindow('base-section-templates');
        }
        await ensureLoaded();
        renderLibrary();
    }

    // Оставлено для обратной совместимости: отдельной вкладки-сборника больше нет.
    async function openCollection() {
        return openLibrary();
    }

    function init() {
        if (state.initialized) return;
        state.initialized = true;

        applyPageScope();

        const libraryBtn = document.getElementById('top-menu-btn-templates');
        if (libraryBtn) {
            libraryBtn.addEventListener('click', event => {
                event.stopPropagation();
                openLibrary();
            });
        }

        const createBtn = document.getElementById('createNewTemplateBtn');
        if (createBtn) createBtn.addEventListener('click', openCreate);

        document.addEventListener('click', event => {
            if (event.target.closest('#templatesGridContainer, #adminTemplatesGrid')) {
                onGridClick(event);
            }
        });
        document.addEventListener('keydown', event => {
            if (event.target.closest('#templatesGridContainer, #adminTemplatesGrid')) {
                onCardKeydown(event);
            }
        });

        wireControls();

        if (!token()) {
            return;
        }
        ensureLoaded().then(() => {
            renderAll();
            wireControls();
            const librarySection = document.getElementById('base-section-templates');
            if (librarySection && librarySection.classList.contains('active')) renderLibrary();
        }).catch(error => {
            console.warn('Templates collection load failed:', error);
        });
    }

    function setQuery(query) {
        state.query = String(query || '');
        renderAdminGrid();
    }

    window.KisTemplates = {
        init: init,
        openLibrary: openLibrary,
        openCollection: openCollection,
        setScope: setScope,
        setType: setType,
        setQuery: setQuery,
        load: async function (force) {
            await ensureLoaded(force !== false);
            renderAll();
        },
        reload: async function () {
            await ensureLoaded(true);
            renderAll();
        }
    };

    document.addEventListener('DOMContentLoaded', init);
})();
