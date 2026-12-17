// Fallbacks when loaded outside full admin page
if (typeof openAdminSection !== 'function') window.openAdminSection = function(id){ document.querySelectorAll('.admin-section').forEach(s=>s.classList.remove('active')); document.getElementById(id)?.classList.add('active'); };
if (typeof setActiveNavButton !== 'function') window.setActiveNavButton = function(btn){ document.querySelectorAll('.nav-btn').forEach(b=>b.classList.remove('active')); btn?.classList.add('active'); };
if (typeof showToast !== 'function') {
    window.showToast = function(message, type = 'info') {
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
        setTimeout(() => toast.remove(), 3000);
    };
}
if (typeof debounce !== 'function') window.debounce = function(fn,ms=300){ let t; return (...a)=>{ clearTimeout(t); t=setTimeout(()=>fn(...a),ms); }; };
if (typeof escapeHtml !== 'function') window.escapeHtml = function(str){ return String(str??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); };
if (typeof openDocSingleModal !== 'function') window.openDocSingleModal = function(id){ const m=document.getElementById(id); if(!m) return; document.querySelectorAll('.admin-modal.active').forEach(x=>{ if(x.id!==id) x.classList.remove('active'); }); m.classList.add('active'); document.body.classList.add('modal-open'); };
if (typeof closeDocModal !== 'function') window.closeDocModal = function(id){ const m=document.getElementById(id); if(!m) return; m.classList.remove('active'); if(!document.querySelectorAll('.admin-modal.active').length) document.body.classList.remove('modal-open'); };

// =====================================================
// АДМИН-ПАНЕЛЬ: МОДУЛЬ ДОКУМЕНТООБОРОТА
// =====================================================

// =====================================================
// СОСТОЯНИЕ
// =====================================================

let documentTypesList = [];
let documentTemplatesList = [];
let counterpartiesList = [];
let workflowTemplatesList = [];

let currentEditingDocumentTypeId = null;
let currentEditingDocumentTemplateId = null;
let currentEditingCounterpartyId = null;
let currentEditingWorkflowTemplateId = null;

// Фильтры видимости шаблонов (личные / отдела / общие / ограниченные)
let currentDocTemplateScopeFilter = 'all';
let currentWorkflowTemplateScopeFilter = 'all';

// Доступные области создания шаблонов (приходят с сервера вместе со списком)
let documentTemplateCapabilities = { create_department: false, create_all: false };
let workflowTemplateCapabilities = { create_department: false, create_all: false };

let currentTemplateFields = [];
let currentTemplatePlaceholders = {};
let currentTemplateDetectedPlaceholders = [];

// Справочники и выбранные получатели для ограниченного доступа
let documentTemplateAccessOptions = null;
let documentTemplateAccessDepartmentIds = new Set();
let documentTemplateAccessRoleIds = new Set();
let documentTemplateAccessUserIds = new Set();

let currentWorkflowSteps = [];
let currentEditingWorkflowStepIndex = null;

let counterpartiesPage = 1;
let documentsRegistryPage = 1;
let documentsRegistryData = [];
const documentsRegistryPerPage = 20;
let archivedDocsPage = 1;
const archivedDocsPerPage = 20;
let deadlineDocsPage = 1;
const deadlineDocsPerPage = 20;
let stepEditorPosts = [];
let stepEditorRoles = [];
let stepEditorDepartments = [];
const counterpartiesPerPage = 20;

// =====================================================
// ИНИЦИАЛИЗАЦИЯ
// =====================================================

function initDocumentAdmin() {
    // Показ/скрытие кнопки в навигации по правам

    // Обработчики вкладок внутри секции
    document.querySelectorAll('.doc-tab').forEach(tab => {
        tab.addEventListener('click', () => switchDocTab(tab.dataset.docTab));
    });

    // Кнопки создания
    document.getElementById('addDocumentTypeBtn')?.addEventListener('click', () => openDocumentTypeModal());
    document.getElementById('addDocumentTemplateBtn')?.addEventListener('click', () => openDocumentTemplateModal());
    document.getElementById('addCounterpartyBtn')?.addEventListener('click', () => openCounterpartyModal());
    document.getElementById('addWorkflowTemplateBtn')?.addEventListener('click', () => openWorkflowTemplateEditor());
    bindTemplateCardActivation('docTemplatesGrid', '[data-doc-template-open]', id => openDocumentTemplateModal(id));
    bindTemplateCardActivation('workflowTemplatesGrid', '[data-workflow-template-open]', id => openWorkflowTemplateEditor(id));
    document.getElementById('saveDocflowSettingsBtn')?.addEventListener('click', saveDocflowSettings);
    document.getElementById('runAutoArchiveBtn')?.addEventListener('click', runAutoArchiveNow);
    document.getElementById('refreshDocsRegistryBtn')?.addEventListener('click', () => loadDocumentsRegistry());
    document.getElementById('refreshMyApprovalsBtn')?.addEventListener('click', () => loadMyApprovals());
    document.getElementById('refreshArchiveBtn')?.addEventListener('click', () => loadArchivedDocuments());
    document.getElementById('refreshDeadlineDocsBtn')?.addEventListener('click', () => loadDeadlineControlDocuments());
    document.getElementById('refreshDocumentStatsBtn')?.addEventListener('click', () => loadDocumentStats());
    document.getElementById('deadlineSearch')?.addEventListener('input', debounce(() => {
        deadlineDocsPage = 1;
        loadDeadlineControlDocuments();
    }, 400));
    ['deadlineTypeFilter', 'deadlineStatusFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
            deadlineDocsPage = 1;
            loadDeadlineControlDocuments();
        });
    });
    document.getElementById('deadlinePrevBtn')?.addEventListener('click', () => {
        if (deadlineDocsPage > 1) { deadlineDocsPage--; loadDeadlineControlDocuments(); }
    });
    document.getElementById('deadlineNextBtn')?.addEventListener('click', () => {
        deadlineDocsPage++;
        loadDeadlineControlDocuments();
    });
    document.getElementById('saveDeadlineThresholdBtn')?.addEventListener('click', saveDeadlineThreshold);
    document.getElementById('deadlineDocsTableBody')?.addEventListener('click', (e) => {
        const openBtn = e.target.closest('[data-open-deadline-doc-id]');
        if (openBtn) {
            window.location.href = `/html/documents.html?docId=${openBtn.dataset.openDeadlineDocId}`;
            return;
        }

        const historyBtn = e.target.closest('[data-history-deadline-doc-id]');
        if (historyBtn) {
            openDocumentHistory(Number(historyBtn.dataset.historyDeadlineDocId));
            return;
        }

        const assignBtn = e.target.closest('[data-assign-deadline-doc-id]');
        if (assignBtn) {
            openDocumentAssign(Number(assignBtn.dataset.assignDeadlineDocId));
        }
    });
    document.getElementById('refreshDocumentHistoryBtn')?.addEventListener('click', () => loadDocumentHistory());
    document.getElementById('archiveSearch')?.addEventListener('input', debounce(() => {
        archivedDocsPage = 1;
        loadArchivedDocuments();
    }, 400));
    document.getElementById('archiveTypeFilter')?.addEventListener('change', () => {
        archivedDocsPage = 1;
        loadArchivedDocuments();
    });
    document.getElementById('archivePrevBtn')?.addEventListener('click', () => {
        if (archivedDocsPage > 1) { archivedDocsPage--; loadArchivedDocuments(); }
    });
    document.getElementById('archiveNextBtn')?.addEventListener('click', () => {
        archivedDocsPage++;
        loadArchivedDocuments();
    });
    document.getElementById('confirmApprovalActionBtn')?.addEventListener('click', confirmApprovalAction);
    document.getElementById('docsRegistrySearch')?.addEventListener('input', debounce(() => {
        documentsRegistryPage = 1;
        loadDocumentsRegistry();
    }, 400));
    ['docsRegistryTypeFilter', 'docsRegistryStatusFilter', 'docsRegistryMineOnly', 'docsRegistryPendingRegistration'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
            documentsRegistryPage = 1;
            loadDocumentsRegistry();
        });
    });
    document.getElementById('docsRegistryPrevBtn')?.addEventListener('click', () => {
        if (documentsRegistryPage > 1) { documentsRegistryPage--; loadDocumentsRegistry(); }
    });
    document.getElementById('docsRegistryNextBtn')?.addEventListener('click', () => {
        documentsRegistryPage++;
        loadDocumentsRegistry();
    });
    document.getElementById('documentsRegistryTableBody')?.addEventListener('click', (e) => {
        const registerBtn = e.target.closest('[data-register-doc-id]');
        if (registerBtn) { openRegisterDocumentModal(Number(registerBtn.dataset.registerDocId)); return; }

        const historyBtn = e.target.closest('[data-history-doc-id]');
        if (historyBtn) { openDocumentHistory(Number(historyBtn.dataset.historyDocId)); return; }

        const assignBtn = e.target.closest('[data-assign-doc-id]');
        if (assignBtn) openDocumentAssign(Number(assignBtn.dataset.assignDocId));
    });
    document.getElementById('myApprovalsTableBody')?.addEventListener('click', (e) => {
        const approveBtn = e.target.closest('[data-approve-doc-id]');
        if (approveBtn) { openApprovalActionModal(Number(approveBtn.dataset.approveDocId), 'approve'); return; }

        const rejectBtn = e.target.closest('[data-reject-doc-id]');
        if (rejectBtn) { openApprovalActionModal(Number(rejectBtn.dataset.rejectDocId), 'reject'); return; }

        const historyBtn = e.target.closest('[data-history-approval-doc-id]');
        if (historyBtn) { openDocumentHistory(Number(historyBtn.dataset.historyApprovalDocId)); return; }

        const openBtn = e.target.closest('[data-open-approval-doc-id]');
        if (openBtn) window.location.href = `/html/documents.html?docId=${openBtn.dataset.openApprovalDocId}`;
    });

    // Сохранение
    document.getElementById('saveDocumentTypeBtn')?.addEventListener('click', saveDocumentType);
    document.getElementById('saveDocumentTemplateBtn')?.addEventListener('click', saveDocumentTemplate);
    document.getElementById('saveCounterpartyBtn')?.addEventListener('click', saveCounterparty);
    document.getElementById('saveWorkflowTemplateBtn')?.addEventListener('click', saveWorkflowTemplate);

    // Поля шаблона
    document.getElementById('addTemplateFieldBtn')?.addEventListener('click', () => openTemplateFieldModal());
    document.getElementById('saveDocumentTemplateFieldBtn')?.addEventListener('click', saveTemplateField);
    document.getElementById('dtFieldType')?.addEventListener('change', (e) => toggleDtFieldOptions(e.target.value));
    document.getElementById('addDtFieldOptionBtn')?.addEventListener('click', () => addDtFieldOption());
    document.getElementById('dtFieldLabel')?.addEventListener('input', autoGenerateDtFieldKey);

    // Файл шаблона
    document.getElementById('documentTemplateFile')?.addEventListener('change', handleTemplateFileSelect);

    // Этапы процесса
    document.getElementById('addWorkflowStepBtn')?.addEventListener('click', () => openWorkflowStepModal());
    document.getElementById('saveWorkflowStepBtn')?.addEventListener('click', saveWorkflowStep);

    // Фильтры
    document.getElementById('docTemplatesTypeFilter')?.addEventListener('change', loadDocumentTemplates);
    document.getElementById('docTemplatesSearch')?.addEventListener('input', debounce(loadDocumentTemplates, 400));
    initTemplateScopeTabs('docTemplatesScopeTabs', (scope) => {
        currentDocTemplateScopeFilter = scope;
        renderDocumentTemplates();
    });
    initTemplateScopeTabs('workflowTemplatesScopeTabs', (scope) => {
        currentWorkflowTemplateScopeFilter = scope;
        renderWorkflowTemplates();
    });
    document.getElementById('counterpartiesSearch')?.addEventListener('input', debounce(() => {
        counterpartiesPage = 1;
        loadCounterparties();
    }, 400));
    document.getElementById('counterpartiesActiveOnly')?.addEventListener('change', () => {
        counterpartiesPage = 1;
        loadCounterparties();
    });

    // Превью номера — живое
    ['documentTypeNumberingPattern', 'documentTypeResetPeriod', 'documentTypeNext'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', updateNumberingPreview);
        document.getElementById(id)?.addEventListener('change', updateNumberingPreview);
    });
    document.getElementById('documentTypeCode')?.addEventListener('input', updateNumberingPreview);
    document.getElementById('documentTypeNumberingEnabled')?.addEventListener('change', toggleNumberingFields);

    // Закрытие по клику на фон — глобальный обработчик уже есть, но добавим явно для наших модалок
    document.querySelectorAll('.doc-modal').forEach(modal => {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeDocModal(modal.id);
        });
    });
    const scopeSelect = document.getElementById('documentTemplateScope');
    if (scopeSelect && scopeSelect.dataset.accessModeBound !== '1') {
        scopeSelect.dataset.accessModeBound = '1';
        scopeSelect.addEventListener('change', () => {
            if (scopeSelect.value === 'restricted') {
                const accessModeSelect = document.getElementById('documentTemplateAccessMode');
                if (accessModeSelect && accessModeSelect.value === 'all') {
                    accessModeSelect.value = 'users';
                }
            }
            syncDocumentTemplateAccessMode();
        });
    }
    const accessModeSelect = document.getElementById('documentTemplateAccessMode');
    if (accessModeSelect && accessModeSelect.dataset.accessModeBound !== '1') {
        accessModeSelect.dataset.accessModeBound = '1';
        accessModeSelect.addEventListener('change', syncDocumentTemplateAccessMode);
    }
    document.getElementById('documentTemplateAccessDepartmentsAllBtn')?.addEventListener('click', selectAllDocumentTemplateAccessDepartments);
    document.getElementById('documentTemplateAccessDepartmentsClearBtn')?.addEventListener('click', clearDocumentTemplateAccessDepartments);
    document.getElementById('documentTemplateAccessRolesClearBtn')?.addEventListener('click', clearDocumentTemplateAccessRoles);
    document.getElementById('documentTemplateAccessUsersBtn')?.addEventListener('click', openDocumentTemplateUserPicker);
    initUserSelectorHandlers();
    syncDocumentTemplateAccessMode();

    initNumberingVarButtons();
    loadPostsForStepEditor();
    loadRolesForStepEditor();
    loadDepartmentsForStepEditor();
    loadDocumentsRegistry();
    loadDocumentTypesForSelects();

    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get('tab');
    if (requestedTab && document.getElementById('doc-subsection-' + requestedTab)) {
        switchDocTab(requestedTab);
    }

    // Переход из сборника шаблонов: сразу открываем нужный редактор.
    const editId = Number(params.get('edit'));
    const createNew = params.get('new') === '1';
    if ((requestedTab === 'templates' || requestedTab === 'workflows') && (createNew || (Number.isInteger(editId) && editId > 0))) {
        const templateId = Number.isInteger(editId) && editId > 0 ? editId : null;
        params.delete('edit');
        params.delete('new');
        const nextQuery = params.toString();
        window.history.replaceState({}, '', window.location.pathname + (nextQuery ? '?' + nextQuery : '') + window.location.hash);
        setTimeout(() => {
            try {
                if (requestedTab === 'templates') {
                    openDocumentTemplateModal(templateId);
                } else {
                    openWorkflowTemplateEditor(templateId);
                }
            } catch (error) {
                console.warn('Deep link template editor failed:', error);
            }
        }, 0);
    }
}

function syncDocumentTemplateAccessMode() {
    const scopeSelect = document.getElementById('documentTemplateScope');
    const accessSelect = document.getElementById('documentTemplateAccessMode');
    if (!scopeSelect || !accessSelect) return;
    const restricted = scopeSelect.value === 'restricted';
    accessSelect.disabled = !restricted;
    const group = accessSelect.closest('.form-group');
    if (group) group.style.display = restricted ? '' : 'none';

    if (restricted && !['department', 'role', 'users'].includes(accessSelect.value)) {
        accessSelect.value = 'users';
    }

    const mode = accessSelect.value;
    const showDetails = restricted && mode !== 'all';
    const details = document.getElementById('documentTemplateAccessDetails');
    if (details) details.hidden = !showDetails;

    setAccessGroupVisibility('documentTemplateAccessDepartmentGroup', showDetails && mode === 'department');
    setAccessGroupVisibility('documentTemplateAccessRoleGroup', showDetails && mode === 'role');
    setAccessGroupVisibility('documentTemplateAccessUserGroup', showDetails && mode === 'users');

    if (showDetails && !documentTemplateAccessOptions) {
        ensureDocumentTemplateAccessOptions()
            .then(() => renderDocumentTemplateAccessPickers())
            .catch(error => console.warn('Load template access options error:', error));
    }
}

function setAccessGroupVisibility(id, visible) {
    const element = document.getElementById(id);
    if (element) element.hidden = !visible;
}

async function ensureDocumentTemplateAccessOptions() {
    if (documentTemplateAccessOptions) return documentTemplateAccessOptions;
    const data = await apiRequest('/api/document-templates/access-options');
    documentTemplateAccessOptions = {
        departments: Array.isArray(data.departments) ? data.departments : [],
        roles: Array.isArray(data.roles) ? data.roles : [],
        users: Array.isArray(data.users) ? data.users : []
    };
    return documentTemplateAccessOptions;
}

function renderDocumentTemplateAccessPickers() {
    const departments = documentTemplateAccessOptions?.departments || [];
    const roles = documentTemplateAccessOptions?.roles || [];

    const departmentList = document.getElementById('documentTemplateAccessDepartmentList');
    if (departmentList) {
        departmentList.innerHTML = departments.length
            ? departments.map(department => `
                <label class="access-picker-option">
                    <input type="checkbox" value="${Number(department.id)}"
                        ${documentTemplateAccessDepartmentIds.has(Number(department.id)) ? 'checked' : ''}
                        onchange="toggleDocumentTemplateAccessDepartment(${Number(department.id)}, this.checked)">
                    <span>${escapeHtml(department.name)}</span>
                </label>
            `).join('')
            : '<span class="access-picker-empty">Нет доступных отделов</span>';
    }

    const roleList = document.getElementById('documentTemplateAccessRoleList');
    if (roleList) {
        roleList.innerHTML = roles.length
            ? roles.map(role => {
                const displayName = typeof roleDisplayName === 'function'
                    ? roleDisplayName(role)
                    : (role.name || '');
                return `
                    <label class="access-picker-option">
                        <input type="checkbox" value="${Number(role.id)}"
                            ${documentTemplateAccessRoleIds.has(Number(role.id)) ? 'checked' : ''}
                            onchange="toggleDocumentTemplateAccessRole(${Number(role.id)}, this.checked)">
                        <span>${escapeHtml(displayName)}</span>
                    </label>
                `;
            }).join('')
            : '<span class="access-picker-empty">Нет доступных ролей</span>';
    }

    renderDocumentTemplateAccessUserChips();
}

function renderDocumentTemplateAccessUserChips() {
    const container = document.getElementById('documentTemplateAccessUserChips');
    if (!container) return;

    const users = documentTemplateAccessOptions?.users || [];
    const selected = users.filter(user => documentTemplateAccessUserIds.has(Number(user.id)));
    if (selected.length === 0) {
        container.innerHTML = '<span class="access-picker-empty">Сотрудники не выбраны</span>';
        return;
    }

    container.innerHTML = selected.map(user => {
        const fullName = `${user.surname || ''} ${user.name || ''} ${user.patronymic || ''}`.trim()
            || user.username
            || 'Сотрудник';
        return `
            <span class="access-picker-chip">
                <span>${escapeHtml(fullName)}</span>
                <button type="button" class="access-picker-chip-remove"
                    aria-label="Убрать сотрудника"
                    onclick="removeDocumentTemplateAccessUser(${Number(user.id)})">
                    <img src="../materials/icons8-закрыть-96.png" class="ui-icon ui-icon-sm" alt="">
                </button>
            </span>
        `;
    }).join('');
}

function toggleDocumentTemplateAccessDepartment(id, checked) {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) return;
    if (checked) {
        documentTemplateAccessDepartmentIds.add(numericId);
    } else {
        documentTemplateAccessDepartmentIds.delete(numericId);
    }
}

function toggleDocumentTemplateAccessRole(id, checked) {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) return;
    if (checked) {
        documentTemplateAccessRoleIds.add(numericId);
    } else {
        documentTemplateAccessRoleIds.delete(numericId);
    }
}

function selectAllDocumentTemplateAccessDepartments() {
    (documentTemplateAccessOptions?.departments || []).forEach(department => {
        const id = Number(department.id);
        if (Number.isInteger(id) && id > 0) documentTemplateAccessDepartmentIds.add(id);
    });
    renderDocumentTemplateAccessPickers();
}

function clearDocumentTemplateAccessDepartments() {
    documentTemplateAccessDepartmentIds.clear();
    renderDocumentTemplateAccessPickers();
}

function clearDocumentTemplateAccessRoles() {
    documentTemplateAccessRoleIds.clear();
    renderDocumentTemplateAccessPickers();
}

function removeDocumentTemplateAccessUser(id) {
    documentTemplateAccessUserIds.delete(Number(id));
    renderDocumentTemplateAccessUserChips();
}

async function openDocumentTemplateUserPicker() {
    try {
        await ensureDocumentTemplateAccessOptions();
    } catch (error) {
        console.warn('Load template access options error:', error);
        showToast('Не удалось загрузить список сотрудников', 'error');
        return;
    }

    if (typeof openUserSelector !== 'function') {
        showToast('Выбор сотрудников недоступен', 'error');
        return;
    }

    openUserSelector({
        mode: 'multiple',
        preselectedIds: Array.from(documentTemplateAccessUserIds),
        title: 'Сотрудники с доступом к шаблону',
        userPool: documentTemplateAccessOptions?.users || [],
        onConfirm: (selectedUsers, selectedIds) => {
            documentTemplateAccessUserIds = new Set((selectedIds || []).map(Number));
            renderDocumentTemplateAccessUserChips();
        }
    });
}

// При создании нового шаблона прячем области, на которые нет права.
// При редактировании оставляем текущую область доступной, чтобы не потерять её.
function syncTemplateScopeOptions(select, capabilities, isEditing) {
    if (!select) return;
    const caps = capabilities || {};
    // Текущую область при редактировании оставляем доступной, чтобы не потерять её,
    // даже если у роли больше нет права создавать такие шаблоны.
    const current = select.value;
    Array.from(select.options).forEach(option => {
        if (option.value === 'department') {
            option.disabled = caps.create_department !== true && !(isEditing && current === 'department');
        } else if (option.value === 'all') {
            option.disabled = caps.create_all !== true && !(isEditing && current === 'all');
        }
    });
    if (select.selectedOptions && select.selectedOptions[0] && select.selectedOptions[0].disabled) {
        select.value = 'personal';
    }
}

function syncDocumentTemplateScopeOptions() {
    syncTemplateScopeOptions(
        document.getElementById('documentTemplateScope'),
        documentTemplateCapabilities,
        !!currentEditingDocumentTemplateId
    );
}

function syncWorkflowTemplateScopeOptions() {
    syncTemplateScopeOptions(
        document.getElementById('workflowTemplateScope'),
        workflowTemplateCapabilities,
        !!currentEditingWorkflowTemplateId
    );
}

// =====================================================
// ОБЛАСТЬ ВИДИМОСТИ ШАБЛОНОВ
// =====================================================

function initTemplateScopeTabs(containerId, onChange) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.querySelectorAll('.template-scope-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            container.querySelectorAll('.template-scope-tab').forEach(b => {
                b.classList.remove('active');
                b.setAttribute('aria-selected', 'false');
            });
            btn.classList.add('active');
            btn.setAttribute('aria-selected', 'true');
            onChange(btn.dataset.scope || 'all');
        });
    });
}

function normalizeTemplateScope(tmpl, kind) {
    const raw = String(tmpl?.scope || '').toLowerCase();
    if (raw === 'personal' || raw === 'department' || raw === 'all' || raw === 'restricted') {
        return raw;
    }
    if (raw === 'corporate' || raw === 'global' || raw === 'public') return 'all';
    if (tmpl?.is_shared) return 'department';

    const access = String(tmpl?.access_mode || '').toLowerCase();
    if (access === 'all') return 'all';
    if (access === 'department') return 'department';
    if (access) return 'restricted';

    return kind === 'task' ? 'personal' : 'personal';
}

function templateScopeLabel(scope) {
    switch (scope) {
        case 'personal': return 'Личный';
        case 'department': return 'Для отдела';
        case 'all': return 'Общий';
        case 'restricted': return 'Ограниченный';
        default: return 'Личный';
    }
}

function matchesTemplateScopeFilter(tmpl, filter, kind) {
    if (!filter || filter === 'all') return true;
    const scope = normalizeTemplateScope(tmpl, kind);
    if (filter === 'company') return scope === 'all';
    return scope === filter;
}

function templateScopeBadge(tmpl, kind) {
    const scope = normalizeTemplateScope(tmpl, kind);
    return `<span class="template-scope-badge" data-scope="${escapeHtml(scope)}">${escapeHtml(templateScopeLabel(scope))}</span>`;
}

function isTemplateReadOnly(tmpl) {
    return tmpl?.can_edit === false || tmpl?.can_manage === false;
}

// =====================================================
// ПЕРЕКЛЮЧЕНИЕ ВКЛАДОК
// =====================================================

function switchDocTab(tabName) {
    document.querySelectorAll('.doc-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.doc-subsection').forEach(s => s.classList.remove('active'));

    const tab = document.querySelector(`.doc-tab[data-doc-tab="${tabName}"]`);
    const section = document.getElementById(`doc-subsection-${tabName}`);

    if (tab) tab.classList.add('active');
    if (section) section.classList.add('active');

    // Загрузка данных при переключении
    if (tabName === 'registry') loadDocumentsRegistry();
    if (tabName === 'approvals') loadMyApprovals();
    if (tabName === 'archive') { loadArchivedDocuments(); loadDocumentTypesForSelects(); }
    if (tabName === 'deadlines') { loadDeadlineControlDocuments(); loadDocumentTypesForSelects(); }
    if (tabName === 'stats') loadDocumentStats();
    if (tabName === 'types') loadDocumentTypes();
    if (tabName === 'templates') { loadDocumentTemplates(); loadDocumentTypesForSelects(); }
    if (tabName === 'counterparties') loadCounterparties();
    if (tabName === 'workflows') loadWorkflowTemplates();
    if (tabName === 'settings') loadDocflowSettings();
}

// =====================================================
// УТИЛИТЫ
// =====================================================

function debounce(fn, delay) {
    let timeout;
    return function (...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => fn.apply(this, args), delay);
    };
}

async function apiRequest(url, options = {}) {
    const token = localStorage.getItem('token');
    const response = await fetch(url, {
        ...options,
        headers: {
            'Authorization': `Bearer ${token}`,
            ...(options.body && !(options.body instanceof FormData)
                ? { 'Content-Type': 'application/json' }
                : {}),
            ...options.headers
        }
    });

    if (!response.ok) {
        let errorMsg = 'Ошибка запроса';
        try {
            const data = await response.json();
            errorMsg = data.error || errorMsg;
        } catch (e) {}
        throw new Error(errorMsg);
    }

    return response.json();
}



// =====================================================
// НА СОГЛАСОВАНИИ У МЕНЯ
// =====================================================

let approvalActionState = null;

async function loadMyApprovals() {
    const tbody = document.getElementById('myApprovalsTableBody');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="8" class="loading-row">Загрузка...</td></tr>';

    try {
        const data = await apiRequest('/api/documents/my-approvals');
        const documents = data.documents || [];

        tbody.innerHTML = documents.map(doc => {
            const stage = doc.current_step_role || doc.current_step_type || 'Согласование';
            const created = doc.route_created_at
                ? String(doc.route_created_at).replace('T', ' ').slice(0, 16)
                : '—';
            return `
                <tr>
                    <td>${doc.id}</td>
                    <td>${escapeHtml(doc.reg_number || '—')}</td>
                    <td><a href="/html/documents.html?docId=${doc.id}" style="color: inherit;">${escapeHtml(doc.title)}</a></td>
                    <td>${escapeHtml(doc.document_type_name || '—')}</td>
                    <td><span class="status-badge">${escapeHtml(stage)}</span></td>
                    <td>${escapeHtml(doc.created_by_name || '—')}</td>
                    <td>${escapeHtml(created)}</td>
                    <td>
                        <button class="buttonbase btn-outline" data-open-approval-doc-id="${doc.id}"><img src="../materials/icons8-просмотр-96.png" class="ui-icon ui-icon-inline" alt=""> Открыть</button>
                        <button class="buttonbase btn-outline" data-history-approval-doc-id="${doc.id}"><img src="../materials/icons8-история-96.png" class="ui-icon ui-icon-inline" alt=""> История</button>
                        <button class="buttonbase" data-approve-doc-id="${doc.id}"><img src="../materials/icons8-успех-96.png" class="ui-icon ui-icon-inline" alt=""> Согласовать</button>
                        <button class="buttonbase btn-outline" data-reject-doc-id="${doc.id}"><img src="../materials/icons8-cancel-96.png" class="ui-icon ui-icon-inline" alt=""> Отклонить</button>
                    </td>
                </tr>`;
        }).join('') || '<tr><td colspan="8" class="loading-row">Документов на согласовании нет</td></tr>';
    } catch (error) {
        console.error('Load my approvals error:', error);
        tbody.innerHTML = `<tr><td colspan="8" class="loading-row">Ошибка загрузки: ${escapeHtml(error.message)}</td></tr>`;
        showToast('Не удалось загрузить согласования: ' + error.message, 'error');
    }
}

function openApprovalActionModal(docId, action) {
    approvalActionState = { docId, action };

    const isApprove = action === 'approve';
    const title = document.getElementById('docApprovalModalTitle');
    const text = document.getElementById('docApprovalModalText');
    const label = document.getElementById('docApprovalCommentLabel');
    const textarea = document.getElementById('docApprovalComment');
    const confirm = document.getElementById('confirmApprovalActionBtn');

    if (title) {
        title.innerHTML = `<img src="${isApprove ? '../materials/icons8-успех-96.png' : '../materials/icons8-cancel-96.png'}" class="ui-icon ui-icon-inline" alt=""> ${isApprove ? 'Согласовать документ' : 'Отклонить документ'}`;
    }
    if (text) text.textContent = isApprove
        ? `Документ №${docId} будет передан на следующий этап согласования.`
        : `Документ №${docId} вернётся автору на доработку.`;
    if (label) label.textContent = isApprove ? 'Комментарий (необязательно)' : 'Причина отклонения *';
    if (textarea) {
        textarea.value = '';
        textarea.placeholder = isApprove
            ? 'Например: Согласовано, замечаний нет'
            : 'Обязательно укажите, что нужно исправить...';
    }
    if (confirm) {
        confirm.disabled = false;
        confirm.innerHTML = `<img src="${isApprove ? '../materials/icons8-успех-96.png' : '../materials/icons8-cancel-96.png'}" class="ui-icon ui-icon-inline" alt=""> ${isApprove ? 'Согласовать' : 'Отклонить'}`;
    }

    openDocSingleModal('docApprovalModal');
}

function closeApprovalActionModal() {
    closeDocModal('docApprovalModal');
    approvalActionState = null;
}

async function confirmApprovalAction() {
    if (!approvalActionState) return;

    const { docId, action } = approvalActionState;
    const comment = document.getElementById('docApprovalComment')?.value.trim() || '';
    const confirm = document.getElementById('confirmApprovalActionBtn');

    if (action === 'reject' && !comment) {
        showToast('Укажите причину отклонения', 'error');
        return;
    }

    if (confirm) { confirm.disabled = true; confirm.textContent = 'Отправка...'; }

    const restoreButton = () => {
        if (!confirm || !approvalActionState) return;
        confirm.disabled = false;
        const icon = approvalActionState.action === 'approve' ? 'icons8-успех-96.png' : 'icons8-cancel-96.png';
        const label = approvalActionState.action === 'approve' ? 'Согласовать' : 'Отклонить';
        confirm.innerHTML = `<img src="../materials/${icon}" class="ui-icon ui-icon-inline" alt=""> ${label}`;
    };

    try {
        await apiRequest(`/api/documents/${docId}/${action}`, {
            method: 'POST',
            body: JSON.stringify({ comment: comment || null })
        });
        showToast(action === 'approve' ? 'Документ согласован' : 'Документ возвращён на доработку', 'success');
        closeApprovalActionModal();
        await Promise.all([loadMyApprovals(), loadDocumentsRegistry()]);
    } catch (error) {
        console.error('Approval action error:', error);
        showToast(error.message, 'error');
        restoreButton();
    }
}

// =====================================================
// ИСТОРИЯ ДОКУМЕНТА
// =====================================================

let currentHistoryDocId = null;

const DOC_STEP_STATUS_LABELS = {
    pending: 'Ожидает',
    approved: 'Согласован',
    rejected: 'Отклонён',
    cancelled: 'Отменён',
    skipped: 'Пропущен'
};

async function loadDocumentHistory() {
    const tbody = document.getElementById('documentHistoryTableBody');
    const info = document.getElementById('historyRouteInfo');
    if (!tbody || !currentHistoryDocId) return;

    tbody.innerHTML = '<tr><td colspan="7" class="loading-row">Загрузка...</td></tr>';

    try {
        const data = await apiRequest(`/api/documents/${currentHistoryDocId}/route-history`);
        const history = data.history || [];
        const routeInfo = data.route_info || {};

        if (info) {
            const started = routeInfo.started_at
                ? String(routeInfo.started_at).replace('T', ' ').slice(0, 16)
                : null;
            info.textContent = routeInfo.is_started
                ? `Маршрут запущен${started ? ': ' + started : ''}`
                : 'Маршрут не запущен';
        }

        tbody.innerHTML = history.map((step, index) => {
            const statusLabel = DOC_STEP_STATUS_LABELS[step.status] || step.status || '—';
            const assignee = step.user?.full_name
                || (step.assignee_type ? String(step.assignee_type) : '—');
            const completed = step.completed_at
                ? String(step.completed_at).replace('T', ' ').slice(0, 16)
                : '—';
            return `
                <tr>
                    <td>${index + 1}</td>
                    <td>${escapeHtml(step.type || 'approval')}</td>
                    <td>${escapeHtml(step.role || step.type || '—')}</td>
                    <td>${escapeHtml(assignee)}</td>
                    <td><span class="status-badge">${escapeHtml(statusLabel)}</span></td>
                    <td>${escapeHtml(step.comment || '—')}</td>
                    <td>${escapeHtml(completed)}</td>
                </tr>`;
        }).join('') || '<tr><td colspan="7" class="loading-row">История маршрута пуста</td></tr>';
    } catch (error) {
        console.error('Load document history error:', error);
        tbody.innerHTML = `<tr><td colspan="7" class="loading-row">Ошибка загрузки: ${escapeHtml(error.message)}</td></tr>`;
        showToast('Не удалось загрузить историю: ' + error.message, 'error');
    }
}

async function openDocumentHistory(docId) {
    currentHistoryDocId = Number(docId);

    const title = document.getElementById('docHistoryModalTitle');
    if (title) {
        const doc = documentsRegistryData.find(d => Number(d.id) === currentHistoryDocId);
        const label = doc ? `${doc.reg_number ? doc.reg_number + ' — ' : ''}${doc.title}` : `№${currentHistoryDocId}`;
        title.innerHTML = `<img src="../materials/icons8-история-96.png" class="ui-icon ui-icon-inline" alt=""> История: ${escapeHtml(label)}`;
    }

    const info = document.getElementById('historyRouteInfo');
    if (info) info.textContent = '';
    const tbody = document.getElementById('documentHistoryTableBody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="loading-row">Загрузка...</td></tr>';

    openDocSingleModal('docHistoryModal');
    await loadDocumentHistory();
}

function closeDocumentHistoryModal() {
    closeDocModal('docHistoryModal');
    currentHistoryDocId = null;
}

// =====================================================
// АРХИВ ДОКУМЕНТОВ
// =====================================================

async function loadArchivedDocuments() {
    const tbody = document.getElementById('archivedDocsTableBody');
    if (!tbody) return;

    const params = new URLSearchParams({
        status: 'archived',
        limit: String(archivedDocsPerPage),
        offset: String((archivedDocsPage - 1) * archivedDocsPerPage),
        sort_by: 'updated_at',
        sort_dir: 'desc'
    });
    const search = document.getElementById('archiveSearch')?.value.trim();
    const typeId = document.getElementById('archiveTypeFilter')?.value;
    if (search) params.set('search', search);
    if (typeId) params.set('document_type_id', typeId);

    tbody.innerHTML = '<tr><td colspan="8" class="loading-row">Загрузка...</td></tr>';

    try {
        const data = await apiRequest(`/api/documents?${params.toString()}`);
        const documents = data.documents || [];
        const total = Number(data.total || 0);

        if (!documents.length && archivedDocsPage > 1) {
            archivedDocsPage--;
            return loadArchivedDocuments();
        }

        tbody.innerHTML = documents.map(doc => {
            const updated = doc.updated_at ? String(doc.updated_at).replace('T', ' ').slice(0, 16) : '—';
            const assignees = Array.isArray(doc.assignees) && doc.assignees.length
                ? doc.assignees.map(a => escapeHtml(a.full_name || String(a.user_id))).join(', ')
                : '—';
            return `
                <tr>
                    <td>${doc.id}</td>
                    <td>${escapeHtml(doc.reg_number || '—')}</td>
                    <td><a href="/html/documents.html?docId=${doc.id}" style="color: inherit;">${escapeHtml(doc.title)}</a></td>
                    <td>${escapeHtml(doc.document_type_name || '—')}</td>
                    <td>${escapeHtml(doc.created_by_name || '—')}</td>
                    <td>${escapeHtml(updated)}</td>
                    <td>${assignees}</td>
                    <td><button class="buttonbase btn-outline" data-open-archive-doc-id="${doc.id}"><img src="../materials/icons8-просмотр-96.png" class="ui-icon ui-icon-inline" alt=""> Открыть</button></td>
                </tr>`;
        }).join('') || '<tr><td colspan="8" class="loading-row">Архив пуст</td></tr>';

        const from = total ? ((archivedDocsPage - 1) * archivedDocsPerPage + 1) : 0;
        const to = Math.min(archivedDocsPage * archivedDocsPerPage, total);
        const info = document.getElementById('archiveDocsInfo');
        if (info) info.textContent = `Показано ${from}-${to} из ${total}`;
        const prev = document.getElementById('archivePrevBtn');
        const next = document.getElementById('archiveNextBtn');
        if (prev) prev.disabled = archivedDocsPage <= 1;
        if (next) next.disabled = to >= total;
    } catch (error) {
        console.error('Load archive error:', error);
        tbody.innerHTML = `<tr><td colspan="8" class="loading-row">Ошибка загрузки: ${escapeHtml(error.message)}</td></tr>`;
        showToast('Не удалось загрузить архив: ' + error.message, 'error');
    }
}

// =====================================================
// СТАТИСТИКА ДОКУМЕНТОВ
// =====================================================

function setStatValue(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value ?? 0);
}

function renderStatRows(tbodyId, rows, renderRow, emptyText) {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;

    tbody.innerHTML = rows.length
        ? rows.map(renderRow).join('')
        : `<tr><td colspan="2" class="loading-row">${escapeHtml(emptyText)}</td></tr>`;
}

async function loadDocumentStats() {
    const statusBody = document.getElementById('statsStatusBody');
    if (!statusBody) return;

    statusBody.innerHTML = '<tr><td colspan="2" class="loading-row">Загрузка...</td></tr>';

    try {
        const data = await apiRequest('/api/documents/stats');
        const summary = data.summary || {};

        setStatValue('statsTotal', summary.total);
        setStatValue('statsOnApproval', summary.on_approval);
        setStatValue('statsOverdue', summary.overdue);
        setStatValue('statsArchived', summary.archived);
        setStatValue('statsCreated30', summary.created_30_days);

        const info = document.getElementById('statsUpdatedInfo');
        if (info) {
            const time = data.generated_at
                ? new Date(data.generated_at).toLocaleString('ru-RU')
                : new Date().toLocaleString('ru-RU');
            info.textContent = `Обновлено: ${time}. Порог просрочки: ${data.threshold ?? 14} дней.`;
        }

        renderStatRows('statsStatusBody', data.by_status || [], row => `
            <tr>
                <td>${escapeHtml(DOC_STATUS_LABELS[row.status] || row.status || '—')}</td>
                <td>${Number(row.count || 0)}</td>
            </tr>
        `, 'Нет данных');

        renderStatRows('statsTypeBody', data.by_type || [], row => `
            <tr>
                <td>${escapeHtml(row.name || 'Без типа')}</td>
                <td>${Number(row.count || 0)}</td>
            </tr>
        `, 'Нет данных');

        renderStatRows('statsDepartmentBody', data.by_department || [], row => `
            <tr>
                <td>${escapeHtml(row.name || 'Без отдела')}</td>
                <td>${Number(row.count || 0)}</td>
            </tr>
        `, 'Нет данных');

        renderStatRows('statsAssigneeBody', data.by_assignee || [], row => `
            <tr>
                <td>${escapeHtml(row.full_name || 'Пользователь #' + row.user_id)}</td>
                <td>${Number(row.count || 0)}</td>
            </tr>
        `, 'Исполнители не назначены');
    } catch (error) {
        console.error('Load document stats error:', error);
        statusBody.innerHTML = `<tr><td colspan="2" class="loading-row">Ошибка загрузки: ${escapeHtml(error.message)}</td></tr>`;
        showToast('Не удалось загрузить статистику: ' + error.message, 'error');
    }
}

// =====================================================
// КОНТРОЛЬ СРОКОВ
// =====================================================

async function loadDeadlineControlDocuments() {
    const tbody = document.getElementById('deadlineDocsTableBody');
    if (!tbody) return;

    const params = new URLSearchParams({
        limit: String(deadlineDocsPerPage),
        offset: String((deadlineDocsPage - 1) * deadlineDocsPerPage)
    });
    const search = document.getElementById('deadlineSearch')?.value.trim();
    const typeId = document.getElementById('deadlineTypeFilter')?.value;
    const status = document.getElementById('deadlineStatusFilter')?.value;
    const days = parseInt(document.getElementById('deadlineControlDays')?.value, 10);
    if (search) params.set('search', search);
    if (typeId) params.set('document_type_id', typeId);
    if (status) params.set('status', status);
    if (days) params.set('days', String(days));

    tbody.innerHTML = '<tr><td colspan="9" class="loading-row">Загрузка...</td></tr>';

    try {
        const data = await apiRequest(`/api/documents/deadline-control?${params.toString()}`);
        const documents = data.documents || [];
        const total = Number(data.total || 0);
        const threshold = Number(data.threshold || days || 14);

        const thresholdInput = document.getElementById('deadlineControlDays');
        if (thresholdInput && !thresholdInput.value) thresholdInput.value = String(threshold);

        const info = document.getElementById('deadlineControlInfo');
        if (info) info.textContent = `Порог: ${threshold} дней без движения. Учитываются также просроченные даты исполнения.`;

        if (!documents.length && deadlineDocsPage > 1) {
            deadlineDocsPage--;
            return loadDeadlineControlDocuments();
        }

        tbody.innerHTML = documents.map(doc => {
            const statusLabel = DOC_STATUS_LABELS[doc.status] || doc.status || '—';
            const assignees = Array.isArray(doc.assignees) && doc.assignees.length
                ? doc.assignees.map(a => escapeHtml(a.full_name || String(a.user_id))).join(', ')
                : '—';
            const reason = doc.overdue_reason === 'deadline' ? 'Срок исполнения' : 'Нет движения';
            const dueDate = doc.due_date ? new Date(doc.due_date).toLocaleDateString('ru-RU') : '—';
            const reasonText = reason === 'Срок исполнения'
                ? `${reason} (${dueDate})`
                : reason;
            const overdue = Number(doc.overdue_days || 0);

            return `
                <tr>
                    <td>${doc.id}</td>
                    <td>${escapeHtml(doc.reg_number || '—')}</td>
                    <td><a href="/html/documents.html?docId=${doc.id}" style="color: inherit;">${escapeHtml(doc.title)}</a></td>
                    <td>${escapeHtml(doc.document_type_name || '—')}</td>
                    <td><span class="status-badge">${escapeHtml(statusLabel)}</span></td>
                    <td>${assignees}</td>
                    <td>${escapeHtml(reasonText)}</td>
                    <td><span class="status-badge">${overdue} дн.</span></td>
                    <td>
                        <button class="buttonbase btn-outline" data-open-deadline-doc-id="${doc.id}"><img src="../materials/icons8-просмотр-96.png" class="ui-icon ui-icon-inline" alt=""> Открыть</button>
                        <button class="buttonbase btn-outline" data-history-deadline-doc-id="${doc.id}"><img src="../materials/icons8-история-96.png" class="ui-icon ui-icon-inline" alt=""> История</button>
                        <button class="buttonbase btn-outline" data-assign-deadline-doc-id="${doc.id}" title="Назначить исполнителей"><img src="../materials/icons8-настройки-96.png" class="ui-icon ui-icon-inline" alt=""> Назначить</button>
                    </td>
                </tr>`;
        }).join('') || '<tr><td colspan="9" class="loading-row">Просроченных документов нет</td></tr>';

        const from = total ? ((deadlineDocsPage - 1) * deadlineDocsPerPage + 1) : 0;
        const to = Math.min(deadlineDocsPage * deadlineDocsPerPage, total);
        const pageInfo = document.getElementById('deadlineDocsInfo');
        if (pageInfo) pageInfo.textContent = `Показано ${from}-${to} из ${total}`;
        const prev = document.getElementById('deadlinePrevBtn');
        const next = document.getElementById('deadlineNextBtn');
        if (prev) prev.disabled = deadlineDocsPage <= 1;
        if (next) next.disabled = to >= total;
    } catch (error) {
        console.error('Load deadline control error:', error);
        tbody.innerHTML = `<tr><td colspan="9" class="loading-row">Ошибка загрузки: ${escapeHtml(error.message)}</td></tr>`;
        showToast('Не удалось загрузить контроль сроков: ' + error.message, 'error');
    }
}

async function saveDeadlineThreshold() {
    const input = document.getElementById('deadlineControlDays');
    const settingsInput = document.getElementById('dfDeadlineControlDays');
    const days = parseInt(input?.value || settingsInput?.value, 10);

    if (!Number.isFinite(days) || days < 1 || days > 365) {
        showToast('Укажите порог от 1 до 365 дней', 'error');
        return;
    }

    try {
        await apiRequest('/api/admin/docflow/settings', {
            method: 'PUT',
            body: JSON.stringify({ deadline_control_days: days })
        });
        if (input) input.value = String(days);
        if (settingsInput) settingsInput.value = String(days);
        deadlineDocsPage = 1;
        showToast('Порог контроля сроков сохранён', 'success');
        await loadDeadlineControlDocuments();
    } catch (error) {
        console.error('Save deadline threshold error:', error);
        showToast('Не удалось сохранить порог: ' + error.message, 'error');
    }
}

// =====================================================
// РЕЕСТР ДОКУМЕНТОВ
// =====================================================

const DOC_STATUS_LABELS = {
    draft: 'Черновик',
    on_approval: 'На согласовании',
    revision: 'На доработке',
    approved: 'Согласован',
    signed: 'Подписан',
    registered: 'Зарегистрирован',
    archived: 'В архиве',
    cancelled: 'Отменён'
};

function canRegisterDocuments() {
    if (window.currentUser?.is_super_admin) return true;
    const perms = window.currentUser?.permissions || {};
    if (perms.all === true) return true;
    const documents = perms.documents || {};
    return documents.register === true || documents.register === 'all';
}

async function loadDocumentsRegistry() {
    const tbody = document.getElementById('documentsRegistryTableBody');
    if (!tbody) return;

    const params = new URLSearchParams({
        limit: String(documentsRegistryPerPage),
        offset: String((documentsRegistryPage - 1) * documentsRegistryPerPage),
        sort_by: 'created_at',
        sort_dir: 'desc'
    });
    const search = document.getElementById('docsRegistrySearch')?.value.trim();
    const typeId = document.getElementById('docsRegistryTypeFilter')?.value;
    const status = document.getElementById('docsRegistryStatusFilter')?.value;
    const mineOnly = document.getElementById('docsRegistryMineOnly')?.checked;
    const pendingOnly = document.getElementById('docsRegistryPendingRegistration')?.checked;
    if (search) params.set('search', search);
    if (typeId) params.set('document_type_id', typeId);
    if (status) params.set('status', status);
    if (mineOnly) params.set('created_by_me', 'true');
    if (pendingOnly) params.set('pending_registration', 'true');

    tbody.innerHTML = '<tr><td colspan="9" class="loading-row">Загрузка...</td></tr>';
    try {
        const data = await apiRequest(`/api/documents?${params.toString()}`);
        const documents = data.documents || [];
        const total = Number(data.total || 0);
        documentsRegistryData = documents;

        if (!documents.length && documentsRegistryPage > 1) {
            documentsRegistryPage--;
            return loadDocumentsRegistry();
        }

        tbody.innerHTML = documents.map(doc => {
            const statusLabel = DOC_STATUS_LABELS[doc.status] || doc.status || '—';
            const created = doc.created_at ? String(doc.created_at).replace('T', ' ').slice(0, 16) : '—';
            const assignees = Array.isArray(doc.assignees) && doc.assignees.length
                ? doc.assignees.map(a => escapeHtml(a.full_name || a.name || String(a.user_id))).join(', ')
                : '—';
            const canRegisterRow = canRegisterDocuments()
                && ['approved', 'signed'].includes(doc.status)
                && !doc.reg_number;
            return `
                <tr>
                    <td>${doc.id}</td>
                    <td>${escapeHtml(doc.reg_number || '—')}</td>
                    <td><a href="/html/documents.html?docId=${doc.id}" style="color: inherit;">${escapeHtml(doc.title)}</a></td>
                    <td>${escapeHtml(doc.document_type_name || '—')}</td>
                    <td><span class="status-badge">${escapeHtml(statusLabel)}</span></td>
                    <td>${escapeHtml(doc.created_by_name || '—')}</td>
                    <td>${escapeHtml(created)}</td>
                    <td data-assignees-for="${doc.id}">${assignees}</td>
                    <td>
                        ${canRegisterRow ? `
                        <button class="buttonbase btn-outline" data-register-doc-id="${doc.id}" title="Зарегистрировать документ">
                            <img src="../materials/icons8-документ-96.png" class="ui-icon ui-icon-inline" alt=""> Зарегистрировать
                        </button>` : ''}
                        <button class="buttonbase btn-outline" data-history-doc-id="${doc.id}" title="История документа">
                            <img src="../materials/icons8-история-96.png" class="ui-icon ui-icon-inline" alt=""> История
                        </button>
                        <button class="buttonbase btn-outline" data-assign-doc-id="${doc.id}" title="Назначить исполнителей">
                            <img src="../materials/icons8-настройки-96.png" class="ui-icon ui-icon-inline" alt=""> Назначить
                        </button>
                    </td>
                </tr>`;
        }).join('') || '<tr><td colspan="9" class="loading-row">Документы не найдены</td></tr>';

        const from = total ? ((documentsRegistryPage - 1) * documentsRegistryPerPage + 1) : 0;
        const to = Math.min(documentsRegistryPage * documentsRegistryPerPage, total);
        const info = document.getElementById('docsRegistryInfo');
        if (info) info.textContent = `Показано ${from}-${to} из ${total}`;
        const prev = document.getElementById('docsRegistryPrevBtn');
        const next = document.getElementById('docsRegistryNextBtn');
        if (prev) prev.disabled = documentsRegistryPage <= 1;
        if (next) next.disabled = to >= total;
    } catch (error) {
        console.error('Load documents registry error:', error);
        tbody.innerHTML = `<tr><td colspan="9" class="loading-row">Ошибка загрузки: ${escapeHtml(error.message)}</td></tr>`;
        showToast('Не удалось загрузить реестр документов: ' + error.message, 'error');
    }
}

async function openRegisterDocumentModal(docId) {
    let nextNumber = '...';
    try {
        const preview = await apiRequest(`/api/documents/${docId}/preview-reg-number`);
        nextNumber = preview.next_reg_number || '...';
    } catch (error) {
        showToast(error.message, 'error');
        return;
    }

    document.getElementById('registerDocumentModal')?.remove();

    const modal = document.createElement('div');
    modal.id = 'registerDocumentModal';
    modal.className = 'admin-modal active';
    modal.style.display = 'flex';
    modal.innerHTML = `
        <div class="modal-content" style="max-width: 640px;">
            <div class="modal-header">
                <h2>Регистрация документа</h2>
                <button class="modal-close" onclick="closeRegisterDocumentModal()">
                    <img src="../materials/icons8-закрыть-96.png" class="ui-icon ui-icon-sm" alt="Закрыть">
                </button>
            </div>
            <div class="modal-body" style="padding: 20px;">
                <p style="margin: 0 0 16px 0; color: var(--c_bg_txt);">
                    Документу будет присвоен регистрационный номер и текущая дата.
                </p>
                <div class="sa-field">
                    <label class="sa-label">Следующий номер</label>
                    <div style="padding: 12px 16px; background: var(--c_acchalf); color: var(--c_acc); border-radius: 8px; font-size: 20px; font-weight: 700; font-family: monospace; text-align: center;">
                        ${escapeHtml(nextNumber)}
                    </div>
                </div>
                <p style="margin: 16px 0 0 0; font-size: 12px; color: var(--c_surf_txt);">
                    Номер присваивается автоматически на основе настроек типа документа.
                </p>
            </div>
            <div class="modal-footer">
                <button class="buttonbase" onclick="closeRegisterDocumentModal()">
                    <img src="../materials/icons8-cancel-96.png" class="ui-icon ui-icon-inline" alt=""> Отмена
                </button>
                <button class="buttonbase" id="confirmRegisterDocBtn" style="background: #8b5cf6;">Зарегистрировать</button>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    const confirmBtn = document.getElementById('confirmRegisterDocBtn');
    confirmBtn.onclick = async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Регистрация...';

        try {
            const result = await apiRequest(`/api/documents/${docId}/register`, { method: 'POST' });
            showToast(`Документ зарегистрирован. Номер: ${result.reg_number}`, 'success');
            closeRegisterDocumentModal();
            await loadDocumentsRegistry();
        } catch (error) {
            showToast(error.message, 'error');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Зарегистрировать';
        }
    };
}

function closeRegisterDocumentModal() {
    document.getElementById('registerDocumentModal')?.remove();
}

async function openDocumentAssign(docId) {
    let currentIds = [];
    try {
        const data = await apiRequest(`/api/documents/${docId}/assignees`);
        currentIds = (data.assignees || []).map(a => a.user_id);
    } catch (error) {
        console.error('Load assignees error:', error);
    }

    openUserSelector({
        mode: 'multiple',
        preselectedIds: currentIds,
        title: 'Назначить исполнителей документа',
        onConfirm: async (users, ids) => {
            try {
                await apiRequest(`/api/documents/${docId}/assignees`, {
                    method: 'PUT',
                    body: JSON.stringify({ user_ids: ids })
                });
                const cell = document.querySelector(`[data-assignees-for="${docId}"]`);
                if (cell) {
                    cell.textContent = users.length
                        ? users.map(u => `${u.surname || ''} ${u.name || ''}`.trim() || u.username).join(', ')
                        : '—';
                }
                showToast(users.length ? 'Исполнители назначены' : 'Назначение снято', 'success');
            } catch (error) {
                console.error('Assign document error:', error);
                showToast('Не удалось назначить исполнителей: ' + error.message, 'error');
            }
        }
    });
}

// =====================================================
// НАСТРОЙКИ ДОКУМЕНТООБОРОТА
// =====================================================

async function loadDocflowSettings() {
    try {
        const data = await apiRequest('/api/admin/docflow/settings');
        const s = data.settings || {};
        const enabled = document.getElementById('dfAutoArchiveEnabled');
        const days = document.getElementById('dfAutoArchiveDays');
        const size = document.getElementById('dfMaxFileSize');
        const types = document.getElementById('dfAllowedFileTypes');
        const deadlineDays = document.getElementById('dfDeadlineControlDays');
        const tabDeadlineDays = document.getElementById('deadlineControlDays');
        if (enabled) enabled.checked = s.auto_archive_enabled !== false;
        if (days) days.value = s.auto_archive_days ?? 365;
        if (size) size.value = s.max_file_size ?? 50;
        if (deadlineDays) deadlineDays.value = s.deadline_control_days ?? 14;
        if (tabDeadlineDays) tabDeadlineDays.value = s.deadline_control_days ?? 14;
        if (types) {
            const selected = Array.isArray(s.allowed_file_types) ? s.allowed_file_types : [];
            Array.from(types.options).forEach(opt => {
                opt.selected = selected.includes(opt.value);
            });
        }
    } catch (error) {
        console.error('Load docflow settings error:', error);
        showToast('Не удалось загрузить настройки документооборота: ' + error.message, 'error');
    }
}

async function saveDocflowSettings() {
    const body = {
        auto_archive_enabled: document.getElementById('dfAutoArchiveEnabled')?.checked ?? true,
        auto_archive_days: parseInt(document.getElementById('dfAutoArchiveDays')?.value, 10) || 365,
        max_file_size: parseInt(document.getElementById('dfMaxFileSize')?.value, 10) || 50,
        allowed_file_types: Array.from(document.getElementById('dfAllowedFileTypes')?.selectedOptions || []).map(opt => opt.value),
        deadline_control_days: parseInt(document.getElementById('dfDeadlineControlDays')?.value, 10)
            || parseInt(document.getElementById('deadlineControlDays')?.value, 10)
            || 14
    };
    try {
        await apiRequest('/api/admin/docflow/settings', {
            method: 'PUT',
            body: JSON.stringify(body)
        });
        showToast('Настройки документооборота сохранены', 'success');
        await loadDocflowSettings();
    } catch (error) {
        console.error('Save docflow settings error:', error);
        showToast('Не удалось сохранить настройки: ' + error.message, 'error');
    }
}

async function runAutoArchiveNow() {
    try {
        const btn = document.getElementById('runAutoArchiveBtn');
        if (btn) btn.disabled = true;
        const result = await apiRequest('/api/admin/docflow/auto-archive/run', { method: 'POST' });
        if (!result.enabled) {
            showToast('Автоархивация отключена — включите её и сохраните настройки', 'info');
        } else {
            showToast(`В архив перемещено документов: ${result.archived ?? 0}`, 'success');
        }
    } catch (error) {
        console.error('Manual auto archive error:', error);
        showToast('Не удалось выполнить архивацию: ' + error.message, 'error');
    } finally {
        const btn = document.getElementById('runAutoArchiveBtn');
        if (btn) btn.disabled = false;
    }
}

// =====================================================
// ТИПЫ ДОКУМЕНТОВ
// =====================================================

async function loadDocumentTypes() {
    const tbody = document.getElementById('documentTypesTableBody');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="8" class="loading-row">Загрузка...</td></tr>';

    try {
        const data = await apiRequest('/api/document-types?active_only=false');
        documentTypesList = data.types || [];
        renderDocumentTypes();
    } catch (error) {
        console.error('Load document types error:', error);
        tbody.innerHTML = `<tr><td colspan="8" class="loading-row" style="color: var(--c_error);">${escapeHtml(error.message)}</td></tr>`;
    }
}

function renderDocumentTypes() {
    const tbody = document.getElementById('documentTypesTableBody');
    if (!tbody) return;

    if (documentTypesList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="loading-row"> Нет типов документов</td></tr>';
        return;
    }

    tbody.innerHTML = documentTypesList.map(type => {
        const statusBadge = type.is_active
            ? '<span class="status-badge status-active"> Активен</span>'
            : '<span class="status-badge status-inactive"> Отключен</span>';

        const resetLabels = { year: 'Раз в год', month: 'Раз в месяц', never: 'Никогда' };

        return `
            <tr>
                <td>${type.id}</td>
                <td><code style="font-family: monospace; color: var(--c_acc);">${escapeHtml(type.code)}</code></td>
                <td><strong>${escapeHtml(type.name)}</strong></td>
                <td><code style="font-family: monospace; font-size: 12px;">${escapeHtml(type.numbering_pattern || '—')}</code></td>
                <td>${resetLabels[type.numbering_reset_period] || '—'}</td>
                <td>${type.documents_count || 0}</td>
                <td>${statusBadge}</td>
                <td>
                    <button class="btn-icon buttonbase" title="Редактировать" onclick="openDocumentTypeModal(${type.id})"><img src="../materials/icons8-настройки-96.png" class="ui-icon ui-icon-inline" alt=""></button>
                    <button class="btn-icon buttonbase" title="Удалить" onclick="deleteDocumentType(${type.id})" style="color: #dc3545;"><img src="../materials/icons8-удалить-96.png" class="ui-icon ui-icon-inline" alt=""></button>
                </td>
            </tr>
        `;
    }).join('');
}

async function openDocumentTypeModal(typeId = null) {
    currentEditingDocumentTypeId = typeId;

    const modal = document.getElementById('documentTypeModal');
    const title = document.getElementById('documentTypeModalTitle');
    const form = document.getElementById('documentTypeForm');

    form.reset();

    // Загружаем workflow-templates для селекта
    await loadWorkflowTemplatesForSelects();
    // Загружаем document-templates для селекта
    await loadDocumentTemplatesForSelects();

    if (typeId) {
        title.textContent = ' Редактирование типа документа';
        const type = documentTypesList.find(t => t.id === typeId);
        if (type) {
            document.getElementById('documentTypeId').value = type.id;
            document.getElementById('documentTypeCode').value = type.code;
            document.getElementById('documentTypeCode').disabled = true; // код не меняем
            document.getElementById('documentTypeName').value = type.name;
            document.getElementById('documentTypeDescription').value = type.description || '';
            document.getElementById('documentTypeNumberingEnabled').checked = type.numbering_enabled !== false;
            document.getElementById('documentTypeNumberingPattern').value = type.numbering_pattern || '';
            document.getElementById('documentTypeResetPeriod').value = type.numbering_reset_period || 'year';
            document.getElementById('documentTypeNext').value = type.numbering_next || 1;
            document.getElementById('documentTypeWorkflow').value = type.default_workflow_template_id || '';
            document.getElementById('documentTypeTemplate').value = type.default_document_template_id || '';
            document.getElementById('documentTypeSortOrder').value = type.sort_order || 0;
            document.getElementById('documentTypeIsActive').checked = type.is_active !== false;
        }
    } else {
        title.textContent = ' Новый тип документа';
        document.getElementById('documentTypeId').value = '';
        document.getElementById('documentTypeCode').disabled = false;
        document.getElementById('documentTypeNumberingPattern').value = '№{N:4}/{YYYY:4}';
        document.getElementById('documentTypeResetPeriod').value = 'year';
        document.getElementById('documentTypeNext').value = 1;
        document.getElementById('documentTypeIsActive').checked = true;
    }

    toggleNumberingFields();
    updateNumberingPreview();
    openDocSingleModal('documentTypeModal');
}

function toggleNumberingFields() {
    const enabled = document.getElementById('documentTypeNumberingEnabled')?.checked;
    const fieldsGroup = document.getElementById('numberingFieldsGroup');
    const row = document.getElementById('numberingRow');
    const preview = document.getElementById('numberingPreview');

    if (fieldsGroup) fieldsGroup.style.display = enabled ? 'block' : 'none';
    if (row) row.style.display = enabled ? 'grid' : 'none';
    if (preview) preview.parentElement.style.display = enabled ? 'block' : 'none';
}

function updateNumberingPreview() {
    const pattern = document.getElementById('documentTypeNumberingPattern')?.value || '';
    const next = parseInt(document.getElementById('documentTypeNext')?.value) || 1;
    const code = document.getElementById('documentTypeCode')?.value || 'TYPE';
    const preview = document.getElementById('numberingPreview');

    if (!preview) return;

    const now = new Date();
    const vars = {
        N: String(next).padStart(5, '0'),
        YYYY: String(now.getFullYear()).padStart(4, '0'),
        YY: String(now.getFullYear() % 100).padStart(2, '0'),
        MM: String(now.getMonth() + 1).padStart(2, '0'),
        DD: String(now.getDate()).padStart(2, '0'),
        TYPE: code.toUpperCase()
    };

    const result = pattern.replace(/\{([^}:]+)(?::(\d+))?\}/g, (match, varName, length) => {
        let value = vars[varName] || '';
        if (length) {
            const len = parseInt(length);
            if (['N', 'YYYY', 'MM', 'DD'].includes(varName)) {
                value = value.padStart(len, '0');
            } else {
                value = value.padEnd(len, ' ');
            }
        }
        return value;
    });

    preview.textContent = result || '—';
}

async function saveDocumentType() {
    const id = document.getElementById('documentTypeId').value;
    const isEdit = !!id;

    const data = {
        code: document.getElementById('documentTypeCode').value.trim(),
        name: document.getElementById('documentTypeName').value.trim(),
        description: document.getElementById('documentTypeDescription').value.trim() || null,
        numbering_enabled: document.getElementById('documentTypeNumberingEnabled').checked,
        numbering_pattern: document.getElementById('documentTypeNumberingPattern').value.trim(),
        numbering_reset_period: document.getElementById('documentTypeResetPeriod').value,
        numbering_next: parseInt(document.getElementById('documentTypeNext').value) || 1,
        default_workflow_template_id: document.getElementById('documentTypeWorkflow').value || null,
        default_document_template_id: document.getElementById('documentTypeTemplate').value || null,
        sort_order: parseInt(document.getElementById('documentTypeSortOrder').value) || 0,
        is_active: document.getElementById('documentTypeIsActive').checked
    };

    if (!data.name) { showToast('Введите название', 'error'); return; }
    if (!isEdit && !data.code) { showToast('Введите код', 'error'); return; }
    if (!isEdit && !/^[a-z0-9_-]+$/i.test(data.code)) {
        showToast('Код: только латиница, цифры, дефис и подчёркивание', 'error');
        return;
    }

    try {
        const url = isEdit ? `/api/document-types/${id}` : '/api/document-types';
        const method = isEdit ? 'PUT' : 'POST';

        await apiRequest(url, {
            method,
            body: JSON.stringify(data)
        });

        showToast(isEdit ? 'Тип обновлён' : 'Тип создан', 'success');
        closeDocModal('documentTypeModal');
        loadDocumentTypes();
        loadDocumentTypesForSelects();
    } catch (error) {
        console.error('Save document type error:', error);
        showToast(error.message, 'error');
    }
}

function deleteDocumentType(typeId) {
    const type = documentTypesList.find(t => t.id === typeId);
    if (!type) return;

    showConfirmDelete(
        ' Удаление типа документа',
        `Удалить тип "${type.name}"? Если есть связанные документы — тип будет деактивирован.`,
        async () => {
            try {
                await apiRequest(`/api/document-types/${typeId}`, { method: 'DELETE' });
                showToast('Тип удалён', 'success');
                loadDocumentTypes();
                loadDocumentTypesForSelects();
            } catch (error) {
                showToast(error.message, 'error');
            }
        }
    );
}

// =====================================================
// ЗАГРУЗКА СПИСКОВ ДЛЯ СЕЛЕКТОВ
// =====================================================

async function loadWorkflowTemplatesForSelects() {
    try {
        const data = await apiRequest('/api/workflow-templates?active_only=true&limit=200');
        workflowTemplatesList = data.templates || [];

        const selectIds = ['documentTypeWorkflow', 'documentTemplateWorkflow'];
        selectIds.forEach(id => {
            const select = document.getElementById(id);
            if (!select) return;
            const currentValue = select.value;
            select.innerHTML = '<option value="">— Не выбран —</option>' +
                workflowTemplatesList.map(w => 
                    `<option value="${w.id}">${escapeHtml(w.name)} (${w.steps_count || 0} этапов)</option>`
                ).join('');
            select.value = currentValue;
        });
    } catch (error) {
        console.error('Load workflow templates error:', error);
    }
}

async function loadDocumentTypesForSelects() {
    try {
        if (documentTypesList.length === 0) {
            const data = await apiRequest('/api/document-types?active_only=true');
            documentTypesList = data.types || [];
        }

        // Селект в модалке шаблона
        const select = document.getElementById('documentTemplateType');
        if (select) {
            const currentValue = select.value;
            select.innerHTML = '<option value="">— Выберите тип —</option>' +
                documentTypesList.map(t => 
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            select.value = currentValue;
        }

        // Фильтр на странице шаблонов
        const filter = document.getElementById('docTemplatesTypeFilter');
        if (filter) {
            const currentValue = filter.value;
            filter.innerHTML = '<option value="">— Все типы —</option>' +
                documentTypesList.map(t => 
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            filter.value = currentValue;
        }

        // Фильтр в реестре документов
        const registryFilter = document.getElementById('docsRegistryTypeFilter');
        if (registryFilter) {
            const currentValue = registryFilter.value;
            registryFilter.innerHTML = '<option value="">— Все типы —</option>' +
                documentTypesList.map(t =>
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            registryFilter.value = currentValue;
        }

        // Фильтр в архиве документов
        const archiveFilter = document.getElementById('archiveTypeFilter');
        if (archiveFilter) {
            const currentValue = archiveFilter.value;
            archiveFilter.innerHTML = '<option value="">— Все типы —</option>' +
                documentTypesList.map(t =>
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            archiveFilter.value = currentValue;
        }

        // Фильтр в контроле сроков
        const deadlineFilter = document.getElementById('deadlineTypeFilter');
        if (deadlineFilter) {
            const currentValue = deadlineFilter.value;
            deadlineFilter.innerHTML = '<option value="">— Все типы —</option>' +
                documentTypesList.map(t =>
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            deadlineFilter.value = currentValue;
        }

        // Селект "шаблон документа по умолчанию" в модалке типа документа
        const templateSelect = document.getElementById('documentTypeTemplate');
        if (templateSelect && documentTemplatesList.length > 0) {
            const currentValue = templateSelect.value;
            templateSelect.innerHTML = '<option value="">— Не выбран —</option>' +
                documentTemplatesList.map(t => 
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            templateSelect.value = currentValue;
        }
    } catch (error) {
        console.error('Load document types for selects error:', error);
    }
}

async function loadDocumentTemplatesForSelects() {
    try {
        const data = await apiRequest('/api/document-templates?active_only=true&limit=200');
        documentTemplatesList = data.templates || [];

        const select = document.getElementById('documentTypeTemplate');
        if (select) {
            const currentValue = select.value;
            select.innerHTML = '<option value="">— Не выбран —</option>' +
                documentTemplatesList.map(t => 
                    `<option value="${t.id}">${escapeHtml(t.name)}</option>`
                ).join('');
            select.value = currentValue;
        }
    } catch (error) {
        console.error('Load document templates for selects error:', error);
    }
}

// =====================================================
// ШАБЛОНЫ ДОКУМЕНТОВ
// =====================================================

async function loadDocumentTemplates() {
    const grid = document.getElementById('docTemplatesGrid');
    if (!grid) return;

    grid.innerHTML = '<div class="loading-templates">Загрузка...</div>';

    try {
        const typeId = document.getElementById('docTemplatesTypeFilter')?.value || '';
        const search = document.getElementById('docTemplatesSearch')?.value || '';

        const params = new URLSearchParams();
        if (typeId) params.append('document_type_id', typeId);
        if (search) params.append('search', search);
        params.append('active_only', 'false');

        const data = await apiRequest(`/api/document-templates?${params.toString()}`);
        documentTemplatesList = data.templates || [];
        documentTemplateCapabilities = {
            create_department: data.capabilities?.create_department === true,
            create_all: data.capabilities?.create_all === true
        };
        syncDocumentTemplateScopeOptions();
        renderDocumentTemplates();
    } catch (error) {
        console.error('Load document templates error:', error);
        grid.innerHTML = `<div class="loading-templates" style="color: var(--c_error);">${escapeHtml(error.message)}</div>`;
    }
}

function renderDocumentTemplates() {
    const grid = document.getElementById('docTemplatesGrid');
    if (!grid) return;

    if (documentTemplatesList.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column: 1 / -1;">
                <div class="empty-state-icon"></div>
                <h3>Нет шаблонов документов</h3>
                <p>Создайте первый шаблон — загрузите .docx и настройте поля</p>
                <button class="buttonbase" onclick="openDocumentTemplateModal()">+ Создать шаблон</button>
            </div>
        `;
        return;
    }

    const visibleTemplates = documentTemplatesList.filter(tmpl =>
        matchesTemplateScopeFilter(tmpl, currentDocTemplateScopeFilter, 'document'));

    if (visibleTemplates.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column: 1 / -1;">
                <div class="empty-state-icon"></div>
                <h3>В этой области нет шаблонов</h3>
                <p>Выберите другую вкладку видимости или создайте шаблон</p>
            </div>
        `;
        return;
    }

    grid.innerHTML = visibleTemplates.map(tmpl => {
        const statusBadge = tmpl.is_active
            ? '<span class="status-badge status-active"></span>'
            : '<span class="status-badge status-inactive"></span>';

        const scopeBadge = templateScopeBadge(tmpl, 'document');
        const readOnly = isTemplateReadOnly(tmpl);
        const editButton = readOnly ? '' :
            `<button class="btn-icon buttonbase" title="Редактировать" onclick="openDocumentTemplateModal(${tmpl.id})"><img src="../materials/icons8-настройки-96.png" class="ui-icon ui-icon-inline" alt=""></button>`;
        const deleteButton = readOnly ? '' :
            `<button class="btn-icon buttonbase" title="Удалить" onclick="deleteDocumentTemplate(${tmpl.id})"><img src="../materials/icons8-удалить-96.png" class="ui-icon ui-icon-inline" alt=""></button>`;

        return `
            <div class="doc-template-card${readOnly ? '' : ' doc-template-card-clickable'}"
                 ${readOnly ? '' : `role="button" tabindex="0" data-doc-template-open="${tmpl.id}"`}>
                <div class="doc-template-card-header">
                    <div class="doc-template-card-title">${escapeHtml(tmpl.name)}</div>
                    <div class="doc-template-card-type">${escapeHtml(tmpl.document_type_name || '—')}</div>
                </div>
                <div class="doc-template-card-desc">${escapeHtml(tmpl.description || 'Без описания')}</div>
                <div class="doc-template-card-meta">
                    <span>v${tmpl.version} · Использован ${tmpl.usage_count || 0} раз</span>
                    <span class="template-card-tags">${scopeBadge}${statusBadge}</span>
                </div>
                <div class="doc-template-card-actions">
                    ${editButton}
                    <button class="btn-icon buttonbase" title="Скачать .docx" onclick="downloadDocumentTemplate(${tmpl.id})"><img src="../materials/icons8-скачать-96.png" class="ui-icon ui-icon-inline" alt=""></button>
                    ${deleteButton}
                </div>
            </div>
        `;
    }).join('');
}

async function openDocumentTemplateModal(templateId = null) {
    currentEditingDocumentTemplateId = templateId;

    const modal = document.getElementById('documentTemplateModal');
    const title = document.getElementById('documentTemplateModalTitle');
    const form = document.getElementById('documentTemplateForm');

    form.reset();
    selectedFieldIndex = null; 
    currentTemplateFields = [];
    currentTemplatePlaceholders = {};
    currentTemplateDetectedPlaceholders = [];
    documentTemplateAccessDepartmentIds = new Set();
    documentTemplateAccessRoleIds = new Set();
    documentTemplateAccessUserIds = new Set();

    document.getElementById('detectedPlaceholders').style.display = 'none';
    document.getElementById('currentTemplateFile').style.display = 'none';
    syncDocumentTemplateAccessMode();
    syncDocumentTemplateScopeOptions();

    // Загружаем списки для селектов
    await loadDocumentTypesForSelects();
    await loadWorkflowTemplatesForSelects();
    try {
        await ensureDocumentTemplateAccessOptions();
    } catch (error) {
        console.warn('Load template access options error:', error);
    }
    renderDocumentTemplateAccessPickers();

    if (templateId) {
        title.textContent = ' Редактирование шаблона';

        try {
            const data = await apiRequest(`/api/document-templates/${templateId}`);
            const tmpl = data.template;

            document.getElementById('documentTemplateId').value = tmpl.id;
            document.getElementById('documentTemplateName').value = tmpl.name;
            document.getElementById('documentTemplateType').value = tmpl.document_type_id;
            document.getElementById('documentTemplateDescription').value = tmpl.description || '';
            document.getElementById('documentTemplateWorkflow').value = tmpl.default_workflow_template_id || '';
            document.getElementById('documentTemplateScope').value = tmpl.scope || 'personal';
            document.getElementById('documentTemplateAccessMode').value = tmpl.access_mode || 'users';
            documentTemplateAccessDepartmentIds = new Set(
                (Array.isArray(tmpl.access_department_ids) ? tmpl.access_department_ids : []).map(Number)
            );
            documentTemplateAccessRoleIds = new Set(
                (Array.isArray(tmpl.access_role_ids) ? tmpl.access_role_ids : []).map(Number)
            );
            documentTemplateAccessUserIds = new Set(
                (Array.isArray(tmpl.access_user_ids) ? tmpl.access_user_ids : []).map(Number)
            );
            renderDocumentTemplateAccessPickers();
            syncDocumentTemplateScopeOptions();
            syncDocumentTemplateAccessMode();

            // Файл
            if (tmpl.template_file_uri) {
                document.getElementById('currentTemplateFile').style.display = 'block';
                document.getElementById('currentTemplateFileName').textContent = tmpl.template_file_name || 'файл.docx';
            }

            // Поля и плейсхолдеры
            const tData = tmpl.template_data || {};
            currentTemplateFields = tData.fields || [];
            currentTemplatePlaceholders = tData.placeholders || {};
            currentTemplateDetectedPlaceholders = tData.detectedPlaceholders || [];

            // Если detectedPlaceholders пуст, но есть .docx — вытащим плейсхолдеры через API
            if (currentTemplateDetectedPlaceholders.length === 0 && tmpl.template_file_uri) {
                try {
                    const phRes = await apiRequest(`/api/document-templates/${templateId}/placeholders`);
                    if (phRes.placeholders) {
                        currentTemplateDetectedPlaceholders = phRes.placeholders;
                    }
                } catch (e) {
                    console.warn('Could not fetch placeholders:', e);
                }
            }

            renderTemplateFields();
            renderPlaceholdersMapping();

            if (currentTemplateDetectedPlaceholders.length > 0) {
                renderDetectedPlaceholders();
            }
        } catch (error) {
            console.error('Load document template error:', error);
            showToast(error.message, 'error');
            return;
        }
    } else {
        title.textContent = ' Новый шаблон документа';
        document.getElementById('documentTemplateId').value = '';
        renderTemplateFields();
        renderPlaceholdersMapping();
    }

    openDocSingleModal('documentTemplateModal');
}

function renderTemplateFields() {
    const container = document.getElementById('templateFieldsList');
    if (!container) return;

    if (currentTemplateFields.length === 0) {
        container.innerHTML = `
            <div class="empty-fields">
                <div class="empty-icon"></div>
                <p>Нет добавленных полей</p>
                <small>Нажмите "Добавить поле", чтобы создать поле</small>
            </div>
        `;
        return;
    }

    const typeIcons = {
        text: '', textarea: '', number: '', date: '',
        select: '', checkbox: '', user: '', counterparty: ''
    };

    container.innerHTML = currentTemplateFields.map((field, idx) => `
        <div class="template-field-item">
            <div class="field-info">
                <div class="field-label">
                    ${typeIcons[field.type] || ''} ${escapeHtml(field.label)}
                    ${field.required ? '<span style="color: var(--c_error);">*</span>' : ''}
                </div>
                <div class="field-key">${escapeHtml(field.key)}</div>
            </div>
            <div class="field-actions">
                <button type="button" onclick="openTemplateFieldModal(${idx})" title="Редактировать"></button>
                <button type="button" onclick="removeTemplateField(${idx})" title="Удалить"></button>
            </div>
        </div>
    `).join('');
}











function removeTemplateField(idx) {
    currentTemplateFields.splice(idx, 1);
    renderTemplateFields();
    renderPlaceholdersMapping();
}

async function handleTemplateFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    if (!file.name.toLowerCase().endsWith('.docx')) {
        showToast('Только .docx файлы', 'error');
        e.target.value = '';
        return;
    }
    
    // Показываем индикатор загрузки
    const detectedDiv = document.getElementById('detectedPlaceholders');
    const detectedList = document.getElementById('detectedPlaceholdersList');
    if (detectedDiv) detectedDiv.style.display = 'block';
    if (detectedList) detectedList.innerHTML = '<span style="color: var(--c_surf_txt);">⏳ Парсинг .docx...</span>';
    
    try {
        const formData = new FormData();
        formData.append('template_file', file);
        
        const result = await apiRequest('/api/document-templates/parse-docx', {
            method: 'POST',
            body: formData
        });
        
        currentTemplateDetectedPlaceholders = result.placeholders || [];
        
        // Показываем обнаруженные плейсхолдеры
        renderDetectedPlaceholders();
        
        // Обновляем маппинг — сразу, без сохранения
        renderPlaceholdersMapping();
        
        if (currentTemplateDetectedPlaceholders.length === 0) {
            showToast('В .docx не найдено плейсхолдеров вида {Имя}', 'warning');
        } else {
            showToast(`Найдено ${currentTemplateDetectedPlaceholders.length} плейсхолдеров`, 'success');
        }
    } catch (error) {
        console.error('Parse docx error:', error);
        showToast('Ошибка парсинга: ' + error.message, 'error');
        if (detectedList) detectedList.innerHTML = '<span style="color: var(--c_error);">Ошибка парсинга</span>';
    }
}

function renderDetectedPlaceholders() {
    const container = document.getElementById('detectedPlaceholders');
    const list = document.getElementById('detectedPlaceholdersList');

    if (!container || !list) return;

    if (currentTemplateDetectedPlaceholders.length === 0) {
        container.style.display = 'none';
        return;
    }

    container.style.display = 'block';
    list.innerHTML = currentTemplateDetectedPlaceholders.map(p => 
        `<span class="placeholder-chip">{${escapeHtml(p)}}</span>`
    ).join('');
}

function renderPlaceholdersMapping() {
    const container = document.getElementById('placeholdersMapping');
    if (!container) return;

    const placeholders = currentTemplateDetectedPlaceholders;

    if (!placeholders || placeholders.length === 0) {
        container.innerHTML = `
            <div class="empty-fields">
                <small>Плейсхолдеры появятся после загрузки .docx</small>
            </div>
        `;
        return;
    }

    // Формируем список доступных полей для маппинга
    const fieldOptions = [
        { value: '', label: '— Не использовать —' },
        ...currentTemplateFields.map(f => ({ value: f.key, label: f.label + ' (' + f.key + ')' })),
        { value: '__manual__', label: '— Ввести вручную —' }
    ];

    container.innerHTML = placeholders.map(ph => {
        const mappedValue = currentTemplatePlaceholders[ph] || '';
        const optionsHtml = fieldOptions.map(opt => 
            `<option value="${escapeHtml(opt.value)}" ${mappedValue === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
        ).join('');

        return `
            <div class="placeholder-mapping-row">
                <span class="placeholder-label">{${escapeHtml(ph)}}</span>
                <span class="mapping-arrow">→</span>
                <select class="form-select" data-placeholder="${escapeHtml(ph)}" onchange="onPlaceholderMappingChange(this)">
                    ${optionsHtml}
                </select>
            </div>
        `;
    }).join('');
}

function onPlaceholderMappingChange(select) {
    const placeholder = select.dataset.placeholder;
    const value = select.value;
    if (value) {
        currentTemplatePlaceholders[placeholder] = value;
    } else {
        delete currentTemplatePlaceholders[placeholder];
    }
}

async function saveDocumentTemplate() {
    const id = document.getElementById('documentTemplateId').value;
    const isEdit = !!id;

    const name = document.getElementById('documentTemplateName').value.trim();
    const documentTypeId = document.getElementById('documentTemplateType').value;

    if (!name) { showToast('Введите название', 'error'); return; }
    if (!documentTypeId) { showToast('Выберите тип документа', 'error'); return; }

    const templateData = {
        fields: currentTemplateFields,
        placeholders: currentTemplatePlaceholders
    };

    const formData = new FormData();
    formData.append('name', name);
    formData.append('document_type_id', documentTypeId);
    formData.append('description', document.getElementById('documentTemplateDescription').value.trim());
    formData.append('template_data', JSON.stringify(templateData));
    formData.append('default_workflow_template_id', document.getElementById('documentTemplateWorkflow').value || '');
    const templateScope = document.getElementById('documentTemplateScope').value || 'personal';
    const accessMode = templateScope === 'restricted'
        ? document.getElementById('documentTemplateAccessMode').value
        : (templateScope === 'all' ? 'all' : (templateScope === 'department' ? 'department' : 'users'));

    if (templateScope === 'restricted') {
        if (accessMode === 'all') {
            showToast('Выберите, кому доступен шаблон', 'error');
            return;
        }
        if (accessMode === 'department' && documentTemplateAccessDepartmentIds.size === 0) {
            showToast('Выберите хотя бы один отдел', 'error');
            return;
        }
        if (accessMode === 'role' && documentTemplateAccessRoleIds.size === 0) {
            showToast('Выберите хотя бы одну роль', 'error');
            return;
        }
        if (accessMode === 'users' && documentTemplateAccessUserIds.size === 0) {
            showToast('Выберите хотя бы одного сотрудника', 'error');
            return;
        }
    }

    formData.append('scope', templateScope);
    formData.append('access_mode', accessMode);
    if (templateScope === 'restricted') {
        // Для каждого режима доступа сохраняем только соответствующий список,
        // чтобы скрытые ранее выбранные значения не расширяли доступ.
        formData.append('access_department_ids', JSON.stringify(
            accessMode === 'department' ? Array.from(documentTemplateAccessDepartmentIds) : []
        ));
        formData.append('access_role_ids', JSON.stringify(
            accessMode === 'role' ? Array.from(documentTemplateAccessRoleIds) : []
        ));
        formData.append('access_user_ids', JSON.stringify(
            accessMode === 'users' ? Array.from(documentTemplateAccessUserIds) : []
        ));
    }

    const fileInput = document.getElementById('documentTemplateFile');
    if (fileInput.files[0]) {
        formData.append('template_file', fileInput.files[0]);
    }

    try {
        const url = isEdit ? `/api/document-templates/${id}` : '/api/document-templates';
        const method = isEdit ? 'PUT' : 'POST';

        await apiRequest(url, {
            method,
            body: formData
        });

        showToast(isEdit ? 'Шаблон обновлён' : 'Шаблон создан', 'success');
        closeDocModal('documentTemplateModal');
        loadDocumentTemplates();
    } catch (error) {
        console.error('Save document template error:', error);
        showToast(error.message, 'error');
    }
}

function deleteDocumentTemplate(templateId) {
    const tmpl = documentTemplatesList.find(t => t.id === templateId);
    if (!tmpl) return;

    showConfirmDelete(
        ' Удаление шаблона',
        `Удалить шаблон "${tmpl.name}"? Если есть связанные документы — шаблон будет деактивирован.`,
        async () => {
            try {
                await apiRequest(`/api/document-templates/${templateId}`, { method: 'DELETE' });
                showToast('Шаблон удалён', 'success');
                loadDocumentTemplates();
            } catch (error) {
                showToast(error.message, 'error');
            }
        }
    );
}

function downloadDocumentTemplate(templateId) {
    const token = localStorage.getItem('token');
    window.open(`/api/document-templates/${templateId}/download?token=${token}`, '_blank');
}

// =====================================================
// КОНТРАГЕНТЫ
// =====================================================

async function loadCounterparties() {
    const tbody = document.getElementById('counterpartiesTableBody');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="7" class="loading-row">Загрузка...</td></tr>';

    try {
        const search = document.getElementById('counterpartiesSearch')?.value || '';
        const activeOnly = document.getElementById('counterpartiesActiveOnly')?.checked ? 'true' : 'false';
        const offset = (counterpartiesPage - 1) * counterpartiesPerPage;

        const params = new URLSearchParams({
            search,
            active_only: activeOnly,
            limit: counterpartiesPerPage,
            offset
        });

        const data = await apiRequest(`/api/counterparties?${params.toString()}`);
        counterpartiesList = data.counterparties || [];
        renderCounterparties(data.total || 0);
    } catch (error) {
        console.error('Load counterparties error:', error);
        tbody.innerHTML = `<tr><td colspan="7" class="loading-row" style="color: var(--c_error);">${escapeHtml(error.message)}</td></tr>`;
    }
}

function renderCounterparties(total) {
    const tbody = document.getElementById('counterpartiesTableBody');
    if (!tbody) return;

    if (counterpartiesList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="loading-row"> Нет контрагентов</td></tr>';
    } else {
        tbody.innerHTML = counterpartiesList.map(cp => {
            const statusBadge = cp.is_active
                ? '<span class="status-badge status-active"></span>'
                : '<span class="status-badge status-inactive"></span>';

            return `
                <tr>
                    <td><strong>${escapeHtml(cp.name)}</strong>${cp.full_name ? `<br><small style="color: var(--c_surf_txt);">${escapeHtml(cp.full_name)}</small>` : ''}</td>
                    <td><code>${escapeHtml(cp.inn || '—')}</code></td>
                    <td>${escapeHtml(cp.contact_person || '—')}${cp.contact_position ? `<br><small>${escapeHtml(cp.contact_position)}</small>` : ''}</td>
                    <td>${escapeHtml(cp.phone || '—')}</td>
                    <td>${escapeHtml(cp.email || '—')}</td>
                    <td>${statusBadge}</td>
                    <td>
                        <button class="btn-icon buttonbase" title="Редактировать" onclick="openCounterpartyModal(${cp.id})"><img src="../materials/icons8-настройки-96.png" class="ui-icon ui-icon-inline" alt=""></button>
                        <button class="btn-icon buttonbase" title="Удалить" onclick="deleteCounterparty(${cp.id})" style="color: #dc3545;"><img src="../materials/icons8-удалить-96.png" class="ui-icon ui-icon-inline" alt=""></button>
                    </td>
                </tr>
            `;
        }).join('');
    }

    // Пагинация
    const totalPages = Math.ceil(total / counterpartiesPerPage);
    const container = document.getElementById('cpPaginationButtons');
    const fromEl = document.getElementById('cpShowingFrom');
    const toEl = document.getElementById('cpShowingTo');
    const totalEl = document.getElementById('cpTotalCount');

    if (fromEl) fromEl.textContent = total === 0 ? 0 : (counterpartiesPage - 1) * counterpartiesPerPage + 1;
    if (toEl) toEl.textContent = Math.min(counterpartiesPage * counterpartiesPerPage, total);
    if (totalEl) totalEl.textContent = total;

    if (!container) return;

    if (totalPages <= 1) {
        container.innerHTML = '';
        return;
    }

    let html = '';
    if (counterpartiesPage > 1) {
        html += `<button class="pagination-btn" onclick="counterpartiesPage = ${counterpartiesPage - 1}; loadCounterparties()">←</button>`;
    }
    for (let i = Math.max(1, counterpartiesPage - 2); i <= Math.min(totalPages, counterpartiesPage + 2); i++) {
        html += `<button class="pagination-btn ${i === counterpartiesPage ? 'active' : ''}" onclick="counterpartiesPage = ${i}; loadCounterparties()">${i}</button>`;
    }
    if (counterpartiesPage < totalPages) {
        html += `<button class="pagination-btn" onclick="counterpartiesPage = ${counterpartiesPage + 1}; loadCounterparties()">→</button>`;
    }
    container.innerHTML = html;
}

function openCounterpartyModal(id = null) {
    currentEditingCounterpartyId = id;

    const modal = document.getElementById('counterpartyModal');
    const title = document.getElementById('counterpartyModalTitle');
    const form = document.getElementById('counterpartyForm');

    form.reset();

    if (id) {
        title.textContent = ' Редактирование контрагента';
        const cp = counterpartiesList.find(c => c.id === id);
        if (cp) {
            document.getElementById('counterpartyId').value = cp.id;
            document.getElementById('counterpartyName').value = cp.name;
            document.getElementById('counterpartyFullName').value = cp.full_name || '';
            document.getElementById('counterpartyInn').value = cp.inn || '';
            document.getElementById('counterpartyKpp').value = cp.kpp || '';
            document.getElementById('counterpartyOgrn').value = cp.ogrn || '';
            document.getElementById('counterpartyAddress').value = cp.address || '';
            document.getElementById('counterpartyPostalAddress').value = cp.postal_address || '';
            document.getElementById('counterpartyPhone').value = cp.phone || '';
            document.getElementById('counterpartyEmail').value = cp.email || '';
            document.getElementById('counterpartyContactPerson').value = cp.contact_person || '';
            document.getElementById('counterpartyContactPosition').value = cp.contact_position || '';
            document.getElementById('counterpartyIsActive').checked = cp.is_active !== false;
        }
    } else {
        title.textContent = ' Новый контрагент';
        document.getElementById('counterpartyId').value = '';
        document.getElementById('counterpartyIsActive').checked = true;
    }

    openDocSingleModal('counterpartyModal');
}

async function saveCounterparty() {
    const id = document.getElementById('counterpartyId').value;
    const isEdit = !!id;

    const data = {
        name: document.getElementById('counterpartyName').value.trim(),
        full_name: document.getElementById('counterpartyFullName').value.trim() || null,
        inn: document.getElementById('counterpartyInn').value.trim() || null,
        kpp: document.getElementById('counterpartyKpp').value.trim() || null,
        ogrn: document.getElementById('counterpartyOgrn').value.trim() || null,
        address: document.getElementById('counterpartyAddress').value.trim() || null,
        postal_address: document.getElementById('counterpartyPostalAddress').value.trim() || null,
        phone: document.getElementById('counterpartyPhone').value.trim() || null,
        email: document.getElementById('counterpartyEmail').value.trim() || null,
        contact_person: document.getElementById('counterpartyContactPerson').value.trim() || null,
        contact_position: document.getElementById('counterpartyContactPosition').value.trim() || null,
        is_active: document.getElementById('counterpartyIsActive').checked
    };

    if (!data.name) { showToast('Введите название', 'error'); return; }

    try {
        const url = isEdit ? `/api/counterparties/${id}` : '/api/counterparties';
        const method = isEdit ? 'PUT' : 'POST';

        await apiRequest(url, { method, body: JSON.stringify(data) });

        showToast(isEdit ? 'Контрагент обновлён' : 'Контрагент создан', 'success');
        closeDocModal('counterpartyModal');
        loadCounterparties();
    } catch (error) {
        console.error('Save counterparty error:', error);
        showToast(error.message, 'error');
    }
}

function deleteCounterparty(id) {
    const cp = counterpartiesList.find(c => c.id === id);
    if (!cp) return;

    showConfirmDelete(
        ' Удаление контрагента',
        `Удалить контрагента "${cp.name}"? Если он используется в документах — будет деактивирован.`,
        async () => {
            try {
                await apiRequest(`/api/counterparties/${id}`, { method: 'DELETE' });
                showToast('Контрагент удалён', 'success');
                loadCounterparties();
            } catch (error) {
                showToast(error.message, 'error');
            }
        }
    );
}

// =====================================================
// ШАБЛОНЫ ПРОЦЕССОВ
// =====================================================
let draggedStepIndex = null;

/**
 * Открыть редактор шаблона процесса (как секцию)
 */
async function openWorkflowTemplateEditor(templateId = null) {
    currentEditingWorkflowTemplateId = templateId;
    currentWorkflowSteps = [];
    selectedStepIndex = null;
    
    // Сбрасываем форму
    const nameInput = document.getElementById('workflowTemplateName');
    const descInput = document.getElementById('workflowTemplateDescription');
    const scopeInput = document.getElementById('workflowTemplateScope');
    const idBadge = document.getElementById('workflowTemplateEditorIdBadge');
    
    if (nameInput) nameInput.value = '';
    if (descInput) descInput.value = '';
    if (scopeInput) scopeInput.value = 'personal';
    if (idBadge) idBadge.textContent = '';
    syncWorkflowTemplateScopeOptions();
    
    if (templateId) {
        document.getElementById('workflowTemplateEditorTitle').textContent = ' Редактирование шаблона';
        if (idBadge) idBadge.textContent = 'ID: ' + templateId;
        
        try {
            const data = await apiRequest(`/api/workflow-templates/${templateId}`);
            const tmpl = data.template;
            
            if (nameInput) nameInput.value = tmpl.name;
            if (descInput) descInput.value = tmpl.description || '';
            if (scopeInput) scopeInput.value = tmpl.scope || 'personal';
            syncWorkflowTemplateScopeOptions();
            
            currentWorkflowSteps = (tmpl.steps || []).map(s => ({
                id: s.id,
                type: s.type || 'approval',
                role_label: s.role_label || '',
                assignee_type: s.assignee_type || 'user',
                assignee_user_id: s.assignee_user_id || s.user_id || null,
                assignee_post_id: s.assignee_post_id || null,
                assignee_department_id: s.assignee_department_id || null,
                assignee_role_id: s.assignee_role_id || null,
                user: s.user || null
            }));
        } catch (error) {
            console.error('Load workflow template error:', error);
            showToast(error.message, 'error');
            return;
        }
    } else {
        document.getElementById('workflowTemplateEditorTitle').textContent = ' Новый шаблон процесса';
    }
    
    // Открываем секцию
    openAdminSection('workflow-template-editor-section');
    setActiveNavButton(document.getElementById('menuDocflow'));
    
    // Рендерим этапы
    renderWorkflowSteps();
    updateWorkflowEditorStats();
}

/**
 * Закрыть редактор и вернуться к списку шаблонов
 */
function closeWorkflowTemplateEditor() {
    // Возвращаемся в секцию "Документооборот", вкладка "Шаблоны процессов"
    openAdminSection('documents-section');
    setActiveNavButton(document.getElementById('menuDocflow'));
    
    // Переключаемся на вкладку процессов
    switchDocTab('workflows');
}

/**
 * Обновить статистику в редакторе
 */
function updateWorkflowEditorStats() {
    const stepsCount = currentWorkflowSteps.length;
    const uniqueUsers = new Set(
        currentWorkflowSteps
            .filter(s => s.assignee_user_id)
            .map(s => s.assignee_user_id)
    ).size;
    
    const stepsEl = document.getElementById('wfStepsCount');
    const usersEl = document.getElementById('wfUniqueUsersCount');
    
    if (stepsEl) stepsEl.textContent = stepsCount;
    if (usersEl) usersEl.textContent = uniqueUsers;
}

/**
 * Отрисовка этапов с drag&drop и инлайн-редактором
 */
function renderWorkflowSteps() {
    const container = document.getElementById('workflowStepsList');
    const countEl = document.getElementById('workflowStepsCount');
    
    if (countEl) countEl.textContent = currentWorkflowSteps.length;
    if (!container) return;
    
    if (currentWorkflowSteps.length === 0) {
        container.innerHTML = `
            <div class="wf-empty-steps">
                <div class="wf-empty-steps-icon"></div>
                <div class="wf-empty-steps-text">Нет этапов</div>
                <div class="wf-empty-steps-hint">Добавьте первый этап, используя кнопки выше</div>
            </div>
        `;
        renderStepProperties();  // Обновляем правую панель
        updateWorkflowEditorStats();
        return;
    }
    
    container.innerHTML = currentWorkflowSteps.map((step, idx) => {
        const typeLabel = STEP_TYPE_LABELS[step.type] || 'Этап';
        const assigneeLabel = getStepAssigneeLabel(step);
        const isMissing = !isStepAssigneeValid(step);
        const isSelected = selectedStepIndex === idx;
        
        return `
            <div class="wf-step-card ${isSelected ? 'selected' : ''}" 
                 data-step-index="${idx}"
                 draggable="true"
                 ondragstart="handleStepDragStart(event, ${idx})"
                 ondragend="handleStepDragEnd(event)"
                 ondragover="handleStepDragOver(event, ${idx})"
                 ondragleave="handleStepDragLeave(event)"
                 ondrop="handleStepDrop(event, ${idx})"
                 onclick="selectWorkflowStep(${idx})">
                
                <div class="wf-step-drag-handle" title="Перетащите для смены порядка">⋮⋮</div>
                
                <div class="wf-step-number">${idx + 1}</div>
                
                <div class="wf-step-info">
                    <div class="wf-step-info-header">
                        <span class="wf-step-type-badge ${step.type}">${typeLabel}</span>
                    </div>
                    ${step.role_label ? `<div class="wf-step-role">${escapeHtml(step.role_label)}</div>` : ''}
                    <div class="wf-step-assignee ${isMissing ? 'missing' : ''}">
                        ${isMissing ? ' ' + escapeHtml(assigneeLabel) : ' ' + escapeHtml(assigneeLabel)}
                    </div>
                </div>
                
                <div class="wf-step-actions">
                    <button class="wf-step-action-btn delete" 
                            onclick="event.stopPropagation(); removeWorkflowStep(${idx})" 
                            title="Удалить"></button>
                </div>
            </div>
        `;
    }).join('');
    
    updateWorkflowEditorStats();
}



/**
 * Проверка, валиден ли исполнитель этапа
 */
function isStepAssigneeValid(step) {
    const type = step.assignee_type || 'user';
    if (type === 'user') return !!step.assignee_user_id;
    if (type === 'author') return true;
    if (type === 'department_manager') return true;
    if (type === 'post') return !!step.assignee_post_id;
    if (type === 'role') return !!step.assignee_role_id;
    return false;
}

/**
 * Открыть селектор пользователя (МОДАЛКА — одна на экране, потому что мы в секции)
 */
function openUserSelectorForStep(stepIdx) {
    if (stepIdx === undefined || stepIdx === null) {
        stepIdx = selectedStepIndex;
    }
    if (stepIdx === null) return;
    
    const step = currentWorkflowSteps[stepIdx];
    if (!step) return;
    
    openUserSelector({
        mode: 'single',
        title: 'Выберите исполнителя этапа',
        preselectedIds: step.assignee_user_id ? [step.assignee_user_id] : [],
        onConfirm: (users) => {
            if (users && users.length > 0) {
                const user = users[0];
                step.assignee_user_id = user.id;
                step.user = {
                    ...user,
                    full_name: `${user.surname || ''} ${user.name || ''}`.trim()
                };
                renderWorkflowSteps();
                renderStepProperties();
            }
        }
    });
}

/**
 * Изменение типа назначения
 */
function onStepAssigneeTypeChange(idx, newType) {
    const step = currentWorkflowSteps[idx];
    if (!step) return;
    
    // Сбрасываем старые поля
    step.assignee_type = newType;
    step.assignee_user_id = null;
    step.user = null;
    step.assignee_post_id = null;
    step.assignee_department_id = null;
    step.assignee_role_id = null;
    
    renderWorkflowSteps();
    renderStepProperties();
}


/**
 * Выбрать этап (развернуть редактор)
 */
function selectWorkflowStep(idx) {
    if (selectedStepIndex === idx) {
        selectedStepIndex = null;
    } else {
        selectedStepIndex = idx;
    }
    renderWorkflowSteps();
    renderStepProperties();
}

/**
 * Свернуть редактор этапа
 */
function deselectWorkflowStep() {
    selectedStepIndex = null;
    renderWorkflowSteps();
    renderStepProperties();
}

/**
 * Удалить этап (с подтверждением)
 */
function removeWorkflowStep(idx) {
    const step = currentWorkflowSteps[idx];
    if (!step) return;
    
    const stepName = step.role_label || STEP_TYPE_LABELS[step.type] || 'этап';
    
    showConfirmDelete(
        ' Удаление этапа',
        `Удалить этап "${stepName}" из маршрута?`,
        () => {
            currentWorkflowSteps.splice(idx, 1);
            selectedStepIndex = null;
            renderWorkflowSteps();
            showToast('Этап удалён', 'success');
        }
    );
}

/**
 * Добавить новый этап
 */
function addWorkflowStep(type) {
    const step = {
        type,
        role_label: '',
        assignee_type: 'user',
        assignee_user_id: null,
        assignee_post_id: null,
        assignee_department_id: null,
        assignee_role_id: null,
        user: null
    };
    
    currentWorkflowSteps.push(step);
    const newIdx = currentWorkflowSteps.length - 1;
    
    selectedStepIndex = newIdx;
    renderWorkflowSteps();
    renderStepProperties()
}

/**
 * Сохранение шаблона процесса
 */
async function saveWorkflowTemplate() {
    const id = currentEditingWorkflowTemplateId;
    const isEdit = !!id;
    
    const name = document.getElementById('workflowTemplateName')?.value.trim();
    const description = document.getElementById('workflowTemplateDescription')?.value.trim();
    const scope = document.getElementById('workflowTemplateScope')?.value || 'personal';
    
    if (!name) {
        showToast('Введите название шаблона', 'error');
        return;
    }
    
    if (currentWorkflowSteps.length === 0) {
        showToast('Добавьте хотя бы один этап', 'error');
        return;
    }
    
    // Валидация этапов
    for (let i = 0; i < currentWorkflowSteps.length; i++) {
        const step = currentWorkflowSteps[i];
        if (!isStepAssigneeValid(step)) {
            showToast(`Этап ${i + 1}: не указан исполнитель`, 'error');
            selectedStepIndex = i;
            renderWorkflowSteps();
            return;
        }
    }
    
    const data = {
        name,
        description,
        scope,
        steps: currentWorkflowSteps.map(s => ({
            id: s.id,
            type: s.type,
            role_label: s.role_label,
            assignee_type: s.assignee_type || 'user',
            assignee_user_id: s.assignee_user_id,
            assignee_post_id: s.assignee_post_id,
            assignee_department_id: s.assignee_department_id,
            assignee_role_id: s.assignee_role_id
        }))
    };
    
    try {
        const url = isEdit ? `/api/workflow-templates/${id}` : '/api/workflow-templates';
        const method = isEdit ? 'PUT' : 'POST';
        
        await apiRequest(url, { method, body: JSON.stringify(data) });
        
        showToast(isEdit ? 'Шаблон обновлён' : 'Шаблон создан', 'success');
        closeWorkflowTemplateEditor();
        loadWorkflowTemplates();
        loadWorkflowTemplatesForSelects();
    } catch (error) {
        console.error('Save workflow template error:', error);
        showToast(error.message, 'error');
    }
}

// =====================================================
// DRAG & DROP ЭТАПОВ
// =====================================================

function handleStepDragStart(event, idx) {
    draggedStepIndex = idx;
    event.target.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(idx));
}

function handleStepDragEnd(event) {
    event.target.classList.remove('dragging');
    document.querySelectorAll('.wf-step-card').forEach(card => {
        card.classList.remove('drag-over');
    });
    draggedStepIndex = null;
}

function handleStepDragOver(event, idx) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    
    if (draggedStepIndex === null || draggedStepIndex === idx) return;
    
    const targetCard = event.currentTarget;
    targetCard.classList.add('drag-over');
}

function handleStepDragLeave(event) {
    event.currentTarget.classList.remove('drag-over');
}

function handleStepDrop(event, targetIdx) {
    event.preventDefault();
    
    if (draggedStepIndex === null || draggedStepIndex === targetIdx) {
        return;
    }
    
    // Перемещаем элемент в массиве
    const [movedStep] = currentWorkflowSteps.splice(draggedStepIndex, 1);
    currentWorkflowSteps.splice(targetIdx, 0, movedStep);
    
    // Если редактировался перемещаемый этап — обновляем выделение
    if (selectedStepIndex === draggedStepIndex) {
        selectedStepIndex = targetIdx;
    } else if (selectedStepIndex !== null) {
        // Корректируем выделение, если оно сдвинулось
        if (selectedStepIndex === draggedStepIndex) {
            selectedStepIndex = targetIdx;
        } else if (draggedStepIndex < selectedStepIndex && targetIdx >= selectedStepIndex) {
            selectedStepIndex--;
        } else if (draggedStepIndex > selectedStepIndex && targetIdx <= selectedStepIndex) {
            selectedStepIndex++;
        }
    }
    
    draggedStepIndex = null;
    renderWorkflowSteps();
}

/**
 * Вспомогательная: привязка обработчиков к редактору этапа
 * (нужна, если что-то рендерится через innerHTML)
 */
function attachStepEditorHandlers() {
    // Обработчики уже навешаны через onclick/oninput/onchange в HTML
    // Здесь можно добавить специфичные, если нужно
}
async function loadWorkflowTemplates() {
    const grid = document.getElementById('workflowTemplatesGrid');
    if (!grid) return;

    grid.innerHTML = '<div class="loading-templates">Загрузка...</div>';

    try {
        const data = await apiRequest('/api/workflow-templates?active_only=false&limit=200');
        workflowTemplatesList = data.templates || [];
        workflowTemplateCapabilities = {
            create_department: data.capabilities?.create_department === true,
            create_all: data.capabilities?.create_all === true
        };
        syncWorkflowTemplateScopeOptions();
        renderWorkflowTemplates();
    } catch (error) {
        console.error('Load workflow templates error:', error);
        grid.innerHTML = `<div class="loading-templates" style="color: var(--c_error);">${escapeHtml(error.message)}</div>`;
    }
}

function bindTemplateCardActivation(gridId, cardSelector, openFn) {
    const grid = document.getElementById(gridId);
    if (!grid || grid.dataset.templateCardsBound === '1') return;
    grid.dataset.templateCardsBound = '1';

    const activate = (event) => {
        const card = event.target.closest(cardSelector);
        if (!card) return;
        // Кнопки действий внутри карточки работают независимо.
        if (event.target.closest('.doc-template-card-actions')) return;
        if (event.type === 'keydown') {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
        }
        const rawId = card.dataset.docTemplateOpen || card.dataset.workflowTemplateOpen;
        const templateId = Number(rawId);
        if (!Number.isInteger(templateId) || templateId < 1) return;
        openFn(templateId);
    };

    grid.addEventListener('click', activate);
    grid.addEventListener('keydown', activate);
}

function renderWorkflowTemplates() {
    const grid = document.getElementById('workflowTemplatesGrid');
    if (!grid) return;

    if (workflowTemplatesList.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column: 1 / -1;">
                <div class="empty-state-icon"></div>
                <h3>Нет шаблонов процессов</h3>
                <p>Создайте первый шаблон — определите этапы согласования</p>
                <button class="buttonbase" onclick="openWorkflowTemplateEditor()">+ Создать шаблон</button>
            </div>
        `;
        return;
    }

    const visibleWorkflows = workflowTemplatesList.filter(wf =>
        matchesTemplateScopeFilter(wf, currentWorkflowTemplateScopeFilter, 'workflow'));

    if (visibleWorkflows.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column: 1 / -1;">
                <div class="empty-state-icon"></div>
                <h3>В этой области нет шаблонов процессов</h3>
                <p>Выберите другую вкладку видимости или создайте шаблон</p>
            </div>
        `;
        return;
    }

    grid.innerHTML = visibleWorkflows.map(wf => {
        const statusBadge = wf.is_active
            ? '<span class="status-badge status-active"></span>'
            : '<span class="status-badge status-inactive"></span>';

        const scopeBadge = templateScopeBadge(wf, 'workflow');
        const readOnly = isTemplateReadOnly(wf);
        const editButton = readOnly ? '' :
            `<button class="btn-icon buttonbase" title="Редактировать" onclick="openWorkflowTemplateEditor(${wf.id})"><img src="../materials/icons8-настройки-96.png" class="ui-icon ui-icon-inline" alt=""></button>`;
        const duplicateButton = readOnly ? '' :
            `<button class="btn-icon buttonbase" title="Дублировать" onclick="duplicateWorkflowTemplate(${wf.id})"><img src="../materials/icons8-скопировать-96.png" class="ui-icon ui-icon-inline" alt=""></button>`;
        const deleteButton = readOnly ? '' :
            `<button class="btn-icon buttonbase" title="Удалить" onclick="deleteWorkflowTemplate(${wf.id})"><img src="../materials/icons8-удалить-96.png" class="ui-icon ui-icon-inline" alt=""></button>`;

        return `
            <div class="doc-template-card${readOnly ? '' : ' doc-template-card-clickable'}"
                 ${readOnly ? '' : `role="button" tabindex="0" data-workflow-template-open="${wf.id}"`}>
                <div class="doc-template-card-header">
                    <div class="doc-template-card-title">${escapeHtml(wf.name)}</div>
                    <div class="doc-template-card-type">${wf.steps_count || 0} этапов</div>
                </div>
                <div class="doc-template-card-desc">${escapeHtml(wf.description || 'Без описания')}</div>
                <div class="doc-template-card-meta">
                    <span>Использован ${wf.usage_count || 0} раз · v${wf.version || 1}</span>
                    <span class="template-card-tags">${scopeBadge}${statusBadge}</span>
                </div>
                <div class="doc-template-card-actions">
                    ${editButton}
                    ${duplicateButton}
                    ${deleteButton}
                </div>
            </div>
        `;
    }).join('');
}




function moveWorkflowStep(idx, direction) {
    const newIdx = idx + direction;
    if (newIdx < 0 || newIdx >= currentWorkflowSteps.length) return;
    [currentWorkflowSteps[idx], currentWorkflowSteps[newIdx]] = 
        [currentWorkflowSteps[newIdx], currentWorkflowSteps[idx]];
    renderWorkflowSteps();
}



function openUserSelectorForWorkflowStep() {
    openUserSelector({
        mode: 'single',
        title: 'Выберите исполнителя этапа',
        preselectedIds: document.getElementById('wsUserId').value 
            ? [parseInt(document.getElementById('wsUserId').value)] 
            : [],
        onConfirm: (users) => {
            if (users && users.length > 0) {
                const user = users[0];
                document.getElementById('wsUserId').value = user.id;
                document.getElementById('wsUserDisplay').value = 
                    `${user.surname || ''} ${user.name || ''}`.trim() || user.username;
            }
        }
    });
}



async function duplicateWorkflowTemplate(templateId) {
    const wf = workflowTemplatesList.find(w => w.id === templateId);
    if (!wf) return;

    const newName = await uiPrompt('Название копии:', `${wf.name} (копия)`);
    if (!newName) return;

    try {
        await apiRequest(`/api/workflow-templates/${templateId}/duplicate`, {
            method: 'POST',
            body: JSON.stringify({ name: newName })
        });
        showToast('Шаблон дублирован', 'success');
        loadWorkflowTemplates();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

function deleteWorkflowTemplate(templateId) {
    const wf = workflowTemplatesList.find(w => w.id === templateId);
    if (!wf) return;

    showConfirmDelete(
        ' Удаление шаблона процесса',
        `Удалить шаблон "${wf.name}"? Если он используется — будет деактивирован.`,
        async () => {
            try {
                await apiRequest(`/api/workflow-templates/${templateId}`, { method: 'DELETE' });
                showToast('Шаблон удалён', 'success');
                loadWorkflowTemplates();
                loadWorkflowTemplatesForSelects();
            } catch (error) {
                showToast(error.message, 'error');
            }
        }
    );
}
// =====================================================
// N O C O D E: РАБОТА С ПЕРЕМЕННЫМИ НОМЕРА
// =====================================================

function initNumberingVarButtons() {
    const input = document.getElementById('documentTypeNumberingPattern');
    if (!input) return;
    
    // Вставка переменной при клике на кнопку
    document.querySelectorAll('.num-var-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const varName = btn.dataset.var;
            const noLength = btn.dataset.noLength === 'true';
            
            let insertion;
            if (noLength) {
                insertion = `{${varName}}`;
            } else {
                // Находим селект длины рядом с этой кнопкой
                const wrapper = btn.closest('.num-var-btn-wrapper');
                const lengthSelect = wrapper?.querySelector('.num-var-length');
                const length = lengthSelect?.value || '2';
                insertion = `{${varName}:${length}}`;
            }
            
            insertAtCursor(input, insertion);
            updateNumberingPreview();
        });
    });
    
    // Изменение длины у селектов — обновляет уже вставленную переменную
    document.querySelectorAll('.num-var-length').forEach(sel => {
        sel.addEventListener('change', () => {
            // Не обновляем уже вставленное — это UX-решение.
            // Пользователь может кликнуть снова, чтобы вставить с новой длиной.
            // Либо можно было бы обновить все вхождения — но это сложно и опасно.
        });
    });
    
    // Очистить
    document.getElementById('numberingClearBtn')?.addEventListener('click', () => {
        input.value = '';
        updateNumberingPreview();
        input.focus();
    });
    
    // Сброс к дефолту
    document.getElementById('numberingResetBtn')?.addEventListener('click', () => {
        input.value = '№{N:4}/{YYYY:4}';
        updateNumberingPreview();
    });
    
    // Пресеты
    document.querySelectorAll('.num-preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            input.value = btn.dataset.preset;
            updateNumberingPreview();
        });
    });
}
// =====================================================
// INLINE-РЕДАКТОР ПОЛЕЙ ШАБЛОНА
// =====================================================

let selectedFieldIndex = null;

const FIELD_TYPE_ICONS = {
    text: '',
    textarea: '',
    number: '',
    date: '',
    select: '',
    checkbox: '',
    user: '',
    counterparty: ''
};

const FIELD_TYPE_LABELS = {
    text: 'Текстовое поле',
    textarea: 'Текстовая область',
    number: 'Число',
    date: 'Дата',
    select: 'Список',
    checkbox: 'Чекбокс',
    user: 'Пользователь',
    counterparty: 'Контрагент'
};

/**
 * Добавить поле указанного типа
 */
function addTemplateField(type) {
    const baseLabel = FIELD_TYPE_LABELS[type] || 'Поле';
    const fieldCount = currentTemplateFields.filter(f => f.type === type).length + 1;
    
    const field = {
        type,
        label: `${baseLabel} ${fieldCount}`,
        key: generateFieldKey(type, fieldCount),
        placeholder: '',
        required: false,
        options: type === 'select' ? ['Вариант 1', 'Вариант 2'] : undefined
    };
    
    currentTemplateFields.push(field);
    const newIndex = currentTemplateFields.length - 1;
    
    renderTemplateFields();
    selectField(newIndex);
    renderPlaceholdersMapping();
}

function generateFieldKey(type, num) {
    const prefixMap = {
        text: 'text_field',
        textarea: 'textarea_field',
        number: 'number_field',
        date: 'date_field',
        select: 'select_field',
        checkbox: 'checkbox_field',
        user: 'user_id',
        counterparty: 'counterparty_id'
    };
    const prefix = prefixMap[type] || 'field';
    // Для user/counterparty не добавляем номер, если там уже есть _id
    if (prefix.endsWith('_id')) return prefix;
    return `${prefix}_${num}`;
}

/**
 * Отрисовка списка полей
 */
function renderTemplateFields() {
    const container = document.getElementById('templateFieldsList');
    const countEl = document.getElementById('templateFieldsCount');
    
    if (countEl) countEl.textContent = currentTemplateFields.length;
    
    if (!container) return;
    
    if (currentTemplateFields.length === 0) {
        container.innerHTML = '<div class="empty-fields-compact">Нет полей</div>';
        return;
    }
    
    container.innerHTML = currentTemplateFields.map((field, idx) => `
        <div class="field-compact-item ${selectedFieldIndex === idx ? 'selected' : ''}" 
             onclick="selectField(${idx})">
            <span class="fci-icon">${FIELD_TYPE_ICONS[field.type] || ''}</span>
            <span class="fci-label">${escapeHtml(field.label || 'Без названия')}</span>
            ${field.required ? '<span class="fci-required">*</span>' : ''}
            <button type="button" class="fci-remove" 
                    onclick="event.stopPropagation(); removeTemplateField(${idx})" 
                    title="Удалить"></button>
        </div>
    `).join('');
}

/**
 * Выбрать поле для редактирования
 */
function selectField(index) {
    selectedFieldIndex = index;
    renderTemplateFields();
    renderFieldProperties();
}

/**
 * Снять выделение
 */
function deselectField() {
    selectedFieldIndex = null;
    renderTemplateFields();
    renderFieldProperties();
}

/**
 * Удалить поле
 */
function removeTemplateField(index) {
    const field = currentTemplateFields[index];
    if (!field) return;
    
    const fieldName = field.label || 'это поле';
    
    showConfirmDelete(
        ' Удаление поля',
        `Удалить поле "${fieldName}"? Это действие нельзя отменить.`,
        () => {
            currentTemplateFields.splice(index, 1);
            
            if (selectedFieldIndex === index) {
                selectedFieldIndex = null;
            } else if (selectedFieldIndex !== null && selectedFieldIndex > index) {
                selectedFieldIndex--;
            }
            
            renderTemplateFields();
            renderFieldProperties();
            renderPlaceholdersMapping();
            
            showToast('Поле удалено', 'success');
        }
    );
}
/**
 * Отрисовка свойств выбранного поля
 */
function renderFieldProperties() {
    const panel = document.getElementById('fieldPropertiesPanel');
    if (!panel) return;
    
    if (selectedFieldIndex === null || !currentTemplateFields[selectedFieldIndex]) {
        panel.innerHTML = `
            <div class="no-field-selected">
                <div class="nfs-icon"></div>
                <div class="nfs-text">Выберите поле слева<br>или добавьте новое</div>
            </div>
        `;
        return;
    }
    
    const field = currentTemplateFields[selectedFieldIndex];
    const icon = FIELD_TYPE_ICONS[field.type] || '';
    const typeLabel = FIELD_TYPE_LABELS[field.type] || 'Поле';
    
    let optionsHtml = '';
    if (field.type === 'select') {
        const opts = field.options || [];
        optionsHtml = `
            <div class="field-props-group">
                <label>Варианты выбора</label>
                <div class="field-options-list">
                    ${opts.map((opt, i) => `
                        <div class="field-option-row">
                            <input type="text" value="${escapeHtml(opt)}" 
                                   onchange="updateFieldOption(${i}, this.value)">
                            <button type="button" onclick="removeFieldOption(${i})" title="Удалить"></button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" class="buttonbase btn-outline" 
                        onclick="addFieldOption()" 
                        style="margin-top: 6px; font-size: 12px;">
                    + Добавить вариант
                </button>
            </div>
        `;
    }
    
    panel.innerHTML = `
        <div class="field-props-form">
            <div class="field-props-header">
                <span class="field-props-icon">${icon}</span>
                <div>
                    <div class="field-props-title">${escapeHtml(typeLabel)}</div>
                    <div class="field-props-subtitle">${escapeHtml(field.key)}</div>
                </div>
            </div>
            
            <div class="field-props-group">
                <label>Название поля</label>
                <input type="text" value="${escapeHtml(field.label || '')}" 
                       oninput="updateFieldProperty('label', this.value)">
            </div>
            
            <div class="field-props-group">
                <label>Ключ поля (латиница)</label>
                <input type="text" value="${escapeHtml(field.key || '')}" 
                       oninput="updateFieldProperty('key', this.value)"
                       pattern="[a-zA-Z0-9_]+">
                <small style="color: var(--c_surf_txt); font-size: 11px;">
                    Используется для привязки к .docx-плейсхолдерам
                </small>
            </div>
            
            ${field.type !== 'checkbox' ? `
                <div class="field-props-group">
                    <label>Подсказка (placeholder)</label>
                    <input type="text" value="${escapeHtml(field.placeholder || '')}" 
                           oninput="updateFieldProperty('placeholder', this.value)">
                </div>
            ` : ''}
            
            ${optionsHtml}
            
            <div class="field-props-group">
                <label class="checkbox-label" style="text-transform: none; letter-spacing: 0;">
                    <input type="checkbox" ${field.required ? 'checked' : ''} 
                           onchange="updateFieldProperty('required', this.checked)">
                    Обязательное поле
                </label>
            </div>
            
            <div class="field-props-actions">
                <button type="button" class="buttonbase" style="background: #dc3545;" 
                        onclick="removeTemplateField(${selectedFieldIndex})">
                     Удалить поле
                </button>
            </div>
        </div>
    `;
}

/**
 * Обновить свойство выбранного поля
 */
function updateFieldProperty(prop, value) {
    if (selectedFieldIndex === null) return;
    const field = currentTemplateFields[selectedFieldIndex];
    if (!field) return;
    
    field[prop] = value;
    
    // Если поменяли название/key — перерисуем список (но не свойства, чтобы не терять фокус)
    if (prop === 'label' || prop === 'key') {
        renderTemplateFields();
        renderPlaceholdersMapping();
    }
}

/**
 * Опции select
 */
function addFieldOption() {
    if (selectedFieldIndex === null) return;
    const field = currentTemplateFields[selectedFieldIndex];
    if (!field.options) field.options = [];
    field.options.push(`Вариант ${field.options.length + 1}`);
    renderFieldProperties();
}

function updateFieldOption(index, value) {
    if (selectedFieldIndex === null) return;
    const field = currentTemplateFields[selectedFieldIndex];
    if (field?.options) {
        field.options[index] = value;
    }
}

function removeFieldOption(index) {
    if (selectedFieldIndex === null) return;
    const field = currentTemplateFields[selectedFieldIndex];
    if (field?.options) {
        field.options.splice(index, 1);
        renderFieldProperties();
    }
}

/**
 * Сброс выделения при открытии/закрытии модалки шаблона
 */
function resetFieldSelection() {
    selectedFieldIndex = null;
}
/**
 * Вставляет текст в позицию курсора в input
 */
function insertAtCursor(input, text) {
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const currentValue = input.value;
    
    const newValue = currentValue.slice(0, start) + text + currentValue.slice(end);
    input.value = newValue;
    
    // Ставим курсор сразу после вставленного текста
    const newPosition = start + text.length;
    input.setSelectionRange(newPosition, newPosition);
    input.focus();
}
// =====================================================
// ИЗОЛИРОВАННАЯ СИСТЕМА МОДАЛОК ДОКУМЕНТООБОРОТА
// Не зависит от openModal/closeModal из admin.js
// =====================================================

/**
 * Открывает модалку документооборота, НЕ трогая другие.
 */
function openDocSingleModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) {
        console.warn('Modal not found:', modalId);
        return;
    }
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
}

/**
 * Закрывает модалку документооборота.
 * Если после этого остались активные модалки (любые) — оставляет скролл заблокированным.
 */
function closeDocModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.remove('active');
    
    // Если есть ещё активные модалки (наши или чужие) — оставляем overflow hidden
    const stillActive = document.querySelectorAll('.admin-modal.active').length > 0;
    document.body.style.overflow = stillActive ? 'hidden' : '';
}

/**
 * Закрыть ВСЕ модалки документооборота.
 */
function closeAllDocModals() {
    document.querySelectorAll('.doc-modal.active').forEach(m => {
        m.classList.remove('active');
    });
    const stillActive = document.querySelectorAll('.admin-modal.active').length > 0;
    document.body.style.overflow = stillActive ? 'hidden' : '';
}


// =====================================================
// INLINE-РЕДАКТОР ЭТАПОВ ПРОЦЕССА
// =====================================================

let selectedStepIndex = null;

const STEP_TYPE_ICONS = {
    approval: '',
    signature: '',
    review: ''
};

const STEP_TYPE_LABELS = {
    approval: 'Согласование',
    signature: 'Подписание',
    review: 'Ознакомление'
};

/**
 * Добавить этап указанного типа
 */




/**
 * Формирует читаемую подпись для этапа в списке
 */
function getStepAssigneeLabel(step) {
    const type = step.assignee_type || 'user';
    
    switch (type) {
        case 'user':
            return step.user?.full_name 
                || (step.assignee_user_id ? `ID: ${step.assignee_user_id}` : ' Не выбран');
        case 'author':
            return ' Автор документа';
        case 'department_manager':
            return ' Руководитель отдела';
        case 'post': {
            const post = stepEditorPosts.find(p => p.id === step.assignee_post_id);
            return post ? ` ${post.name}` : ' Должность не выбрана';
        }
        case 'role': {
            const role = stepEditorRoles.find(r => r.id === step.assignee_role_id);
            return role ? ` ${roleDisplayName(role)}` : ' Роль не выбрана';
        }
        default:
            return '—';
    }
}

/**
 * Выбрать этап
 */

/**
 * Удалить этап
 */
function removeWorkflowStep(index) {
    const step = currentWorkflowSteps[index];
    if (!step) return;
    
    const stepName = step.role || STEP_TYPE_LABELS[step.type] || 'этап';
    
    showConfirmDelete(
        ' Удаление этапа',
        `Удалить этап "${stepName}" из маршрута?`,
        () => {
            currentWorkflowSteps.splice(index, 1);
            
            if (selectedStepIndex === index) {
                selectedStepIndex = null;
            } else if (selectedStepIndex !== null && selectedStepIndex > index) {
                selectedStepIndex--;
            }
            
            renderWorkflowSteps();
            renderStepProperties();
            showToast('Этап удалён', 'success');
        }
    );
}

/**
 * Отрисовка свойств выбранного этапа
 */
function renderStepProperties() {
    const panel = document.getElementById('stepPropertiesPanel');
    if (!panel) return;
    
    if (selectedStepIndex === null || !currentWorkflowSteps[selectedStepIndex]) {
        panel.innerHTML = `
            <div class="wf-no-step-selected">
                <div class="wf-no-step-icon"></div>
                <div class="wf-no-step-text">Выберите этап в центре,<br>чтобы настроить его</div>
            </div>
        `;
        return;
    }
    
    const idx = selectedStepIndex;
    const step = currentWorkflowSteps[idx];
    const assigneeType = step.assignee_type || 'user';
    const assigneeLabel = step.user?.full_name 
        || (step.assignee_user_id ? `ID: ${step.assignee_user_id}` : 'Не выбран');
    const isMissing = !isStepAssigneeValid(step);
    
    panel.innerHTML = `
        <div class="wf-step-editor">
            <div class="wf-step-editor-title">
                 Этап ${idx + 1}
            </div>
            
            <div class="wf-step-editor-field">
                <label>Тип этапа</label>
                <select onchange="updateStepProperty(${idx}, 'type', this.value)">
                    <option value="approval" ${step.type === 'approval' ? 'selected' : ''}> Согласование</option>
                    <option value="signature" ${step.type === 'signature' ? 'selected' : ''}> Подписание</option>
                    <option value="review" ${step.type === 'review' ? 'selected' : ''}> Ознакомление</option>
                </select>
            </div>
            
            <div class="wf-step-editor-field">
                <label>Название этапа</label>
                <input type="text" 
                       value="${escapeHtml(step.role_label || '')}" 
                       placeholder="Например: Согласование руководителем"
                       oninput="updateStepProperty(${idx}, 'role_label', this.value)">
            </div>
            
            <div class="wf-step-editor-field">
                <label>Кто выполняет</label>
                <select onchange="onStepAssigneeTypeChange(${idx}, this.value)">
                    <option value="user" ${assigneeType === 'user' ? 'selected' : ''}> Конкретный пользователь</option>
                    <option value="author" ${assigneeType === 'author' ? 'selected' : ''}> Автор документа</option>
                    <option value="department_manager" ${assigneeType === 'department_manager' ? 'selected' : ''}> Руководитель отдела автора</option>
                    <option value="post" ${assigneeType === 'post' ? 'selected' : ''}> Должность</option>
                    <option value="role" ${assigneeType === 'role' ? 'selected' : ''}> Роль</option>
                </select>
            </div>
            
            ${renderStepAssigneeFieldsHtml(idx, step)}
            
            <div class="wf-step-editor-actions">
                <button type="button" class="buttonbase" style="background: #dc3545; width: 100%;" 
                        onclick="removeWorkflowStep(${idx})">
                     Удалить этап
                </button>
            </div>
        </div>
    `;
}

function renderStepAssigneeFieldsHtml(idx, step) {
    const assigneeType = step.assignee_type || 'user';
    const assigneeLabel = step.user?.full_name 
        || (step.assignee_user_id ? `ID: ${step.assignee_user_id}` : 'Не выбран');
    const isMissing = !isStepAssigneeValid(step);
    
    // 1. Конкретный пользователь
    if (assigneeType === 'user') {
        return `
            <div class="wf-step-editor-field">
                <label>Пользователь *</label>
                <button type="button" 
                        class="wf-user-picker-btn ${isMissing ? 'missing' : ''}"
                        onclick="openUserSelectorForStep(${idx})">
                    <span class="wf-user-picker-btn-text">${escapeHtml(assigneeLabel)}</span>
                    <span class="wf-user-picker-btn-hint"> Выбрать</span>
                </button>
                ${isMissing ? '<small style="color: var(--c_error); font-size: 11px;"> Выберите пользователя</small>' : ''}
            </div>
        `;
    }
    
    // 2. Автор
    if (assigneeType === 'author') {
        return `
            <div class="wf-step-editor-field">
                <div style="padding: 10px; background: var(--c_acchalf); border-radius: 8px; font-size: 12px; color: var(--c_bg_txt); line-height: 1.5;">
                    ℹ Выполнит <b>автор документа</b>.<br>
                    <small style="color: var(--c_surf_txt);">Определяется при запуске.</small>
                </div>
            </div>
        `;
    }
    
    // 3. Руководитель отдела
    if (assigneeType === 'department_manager') {
        return `
            <div class="wf-step-editor-field">
                <div style="padding: 10px; background: var(--c_acchalf); border-radius: 8px; font-size: 12px; color: var(--c_bg_txt); line-height: 1.5;">
                    ℹ Выполнит <b>руководитель отдела автора</b>.<br>
                    <small style="color: var(--c_surf_txt);">Определяется при запуске.</small>
                </div>
            </div>
        `;
    }
    
    // 4. Должность
    if (assigneeType === 'post') {
        const postOptions = stepEditorPosts.map(p => {
            const selected = step.assignee_post_id === p.id ? 'selected' : '';
            return `<option value="${p.id}" ${selected}>${escapeHtml(p.name)}${p.department_name ? ' (' + escapeHtml(p.department_name) + ')' : ''}</option>`;
        }).join('');
        
        const deptOptions = stepEditorDepartments.map(d => {
            const selected = step.assignee_department_id === d.id ? 'selected' : '';
            const prefix = '—'.repeat(d.level || 0) + ' ';
            return `<option value="${d.id}" ${selected}>${prefix}${escapeHtml(d.name)}</option>`;
        }).join('');
        
        return `
            <div class="wf-step-editor-field">
                <label>Должность *</label>
                <select onchange="updateStepProperty(${idx}, 'assignee_post_id', this.value ? parseInt(this.value) : null)">
                    <option value="">— Выберите —</option>
                    ${postOptions}
                </select>
            </div>
            <div class="wf-step-editor-field">
                <label>В отделе</label>
                <select onchange="updateStepProperty(${idx}, 'assignee_department_id', this.value ? parseInt(this.value) : null)">
                    <option value="">— Отдел автора —</option>
                    ${deptOptions}
                </select>
            </div>
        `;
    }
    
    // 5. Роль
    if (assigneeType === 'role') {
        const roleOptions = stepEditorRoles.map(r => {
            const selected = step.assignee_role_id === r.id ? 'selected' : '';
            return `<option value="${r.id}" ${selected}>${escapeHtml(roleDisplayName(r))}</option>`;
        }).join('');
        
        return `
            <div class="wf-step-editor-field">
                <label>Роль *</label>
                <select onchange="updateStepProperty(${idx}, 'assignee_role_id', this.value ? parseInt(this.value) : null)">
                    <option value="">— Выберите роль —</option>
                    ${roleOptions}
                </select>
            </div>
        `;
    }
    
    return '';
}
/**
 * Обновить свойство выбранного этапа
 */
function updateStepProperty(idx, prop, value) {
    const step = currentWorkflowSteps[idx];
    if (!step) return;
    
    step[prop] = value;
    
    // Обновляем карточку слева
    renderWorkflowSteps();
    
    // Если меняли то, что влияет на правую панель — обновляем и её
    if (prop === 'type' || prop === 'assignee_type' || 
        prop === 'assignee_post_id' || prop === 'assignee_department_id' || prop === 'assignee_role_id') {
        renderStepProperties();
    }
}


/**
 * Сброс выделения
 */
function resetStepSelection() {
    selectedStepIndex = null;
}
// =====================================================
// СПРАВОЧНИКИ ДЛЯ РЕДАКТОРА ЭТАПОВ
// =====================================================

async function loadPostsForStepEditor() {
    try {
        const data = await apiRequest('/api/admin/posts');
        stepEditorPosts = data.posts || [];
    } catch (error) {
        console.error('Load posts error:', error);
        stepEditorPosts = [];
    }
}

async function loadRolesForStepEditor() {
    try {
        const data = await apiRequest('/api/admin/roles');
        stepEditorRoles = data.roles || [];
    } catch (error) {
        console.error('Load roles error:', error);
        stepEditorRoles = [];
    }
}

async function loadDepartmentsForStepEditor() {
    try {
        const data = await apiRequest('/api/admin/departments/list');
        stepEditorDepartments = data.departments || [];
    } catch (error) {
        console.error('Load departments error:', error);
        stepEditorDepartments = [];
    }
}
// =====================================================
// 12.5 КОМПОНЕНТ ВЫБОРА ПОЛЬЗОВАТЕЛЯ
// =====================================================

let userSelectorCallback = null;
let userSelectorMode = 'single'; // 'single' или 'multiple'
let userSelectorPool = null;
let allUsersList = [];
let filteredUsersList = [];
let selectedUserIds = new Set();

// Открытие селектора пользователей
function openUserSelector(options = {}) {
    const { 
        mode = 'multiple',      // 'single' или 'multiple'
        preselectedIds = [],    // массив предварительно выбранных ID
        title = 'Выбор пользователей',
        userPool = null,        // готовый список пользователей (если уже загружен)
        onConfirm = null        // колбэк с результатом
    } = options;
    
    userSelectorMode = mode;
    userSelectorCallback = onConfirm;
    userSelectorPool = Array.isArray(userPool) ? userPool : null;
    selectedUserIds = new Set(preselectedIds.map(Number));
    
    document.getElementById('userSelectorTitle').textContent = title;
    document.getElementById('selectedCount').textContent = `Выбрано: ${selectedUserIds.size}`;

    populateUserSelectorRoleFilter();
    
    // Загружаем пользователей
    loadUsersForSelector();
    
    openDocSingleModal('userSelectorModal');
}

function closeUserSelectorModal() {
    closeDocModal('userSelectorModal');
    userSelectorCallback = null;
}

// Загрузка пользователей для селектора
async function loadUsersForSelector() {
    const container = document.getElementById('userSelectorList');
    container.innerHTML = '<div class="loading-users">Загрузка пользователей...</div>';

    if (userSelectorPool) {
        allUsersList = userSelectorPool.slice();
        loadDepartmentsForSelector();
        applyUserFilters();
        return;
    }
    
    try {
        const token = localStorage.getItem('token');
        const response = await fetch('/api/users', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (response.ok) {
            const data = await response.json();
            allUsersList = data.users || [];
            
            // Загружаем отделы для фильтра
            loadDepartmentsForSelector();
            
            // Применяем фильтры и отображаем
            applyUserFilters();
        } else {
            container.innerHTML = '<div class="loading-users" style="color: red;">Ошибка загрузки пользователей</div>';
        }
    } catch (error) {
        console.error('Error loading users:', error);
        container.innerHTML = '<div class="loading-users" style="color: red;">Ошибка загрузки</div>';
    }
}

// Загрузка отделов для фильтра
async function loadDepartmentsForSelector() {
    const deptSelect = document.getElementById('userSelectorDepartment');
    if (!deptSelect) return;

    const poolDepartments = documentTemplateAccessOptions?.departments || [];
    if (poolDepartments.length > 0) {
        deptSelect.innerHTML = '<option value="">Все отделы</option>' +
            poolDepartments.map(d => `<option value="${Number(d.id)}">${escapeHtml(d.name)}</option>`).join('');
        return;
    }

    try {
        const token = localStorage.getItem('token');
        const response = await fetch('/api/admin/departments/list', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (response.ok) {
            const data = await response.json();
            deptSelect.innerHTML = '<option value="">Все отделы</option>' + 
                (data.departments || []).map(d => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('');
        }
    } catch (error) {
        console.error('Error loading departments:', error);
    }
}

// Роли в фильтре — из общего справочника, чтобы работали и нестандартные роли
function populateUserSelectorRoleFilter() {
    const roleSelect = document.getElementById('userSelectorRole');
    const roles = documentTemplateAccessOptions?.roles || [];
    if (!roleSelect || roles.length === 0) return;

    const current = roleSelect.value;
    roleSelect.innerHTML = '<option value="">Все роли</option>' + roles.map(role => {
        const displayName = typeof roleDisplayName === 'function'
            ? roleDisplayName(role)
            : (role.name || '');
        return `<option value="${Number(role.id)}">${escapeHtml(displayName)}</option>`;
    }).join('');
    if (Array.from(roleSelect.options).some(option => option.value === current)) {
        roleSelect.value = current;
    }
}

// Применение фильтров
function applyUserFilters() {
    const searchText = document.getElementById('userSelectorSearch')?.value.toLowerCase() || '';
    const departmentId = document.getElementById('userSelectorDepartment')?.value;
    const roleFilter = document.getElementById('userSelectorRole')?.value;
    const sortBy = document.getElementById('userSelectorSort')?.value;
    
    filteredUsersList = allUsersList.filter(user => {
        // Поиск по имени, email, отделу
        const fullName = `${user.surname} ${user.name} ${user.patronymic || ''}`.toLowerCase();
        const searchMatch = !searchText || 
            fullName.includes(searchText) || 
            (user.email || '').toLowerCase().includes(searchText) ||
            (user.username || '').toLowerCase().includes(searchText);
        
        // Фильтр по отделу
        const deptMatch = !departmentId || user.department_id == departmentId;
        
        // Фильтр по роли
        let roleMatch = true;
        if (roleFilter === 'admin') roleMatch = Number(user.role_id) === 1;
        else if (roleFilter === 'user') roleMatch = Number(user.role_id) === 2;
        else if (roleFilter) roleMatch = String(user.role_id) === String(roleFilter);
        
        return searchMatch && deptMatch && roleMatch;
    });
    
    // Сортировка
    filteredUsersList.sort((a, b) => {
        switch(sortBy) {
            case 'name_asc':
                return (a.surname || '').localeCompare(b.surname || '');
            case 'name_desc':
                return (b.surname || '').localeCompare(a.surname || '');
            case 'department':
                return (a.department_name || '').localeCompare(b.department_name || '');
            case 'post':
                return (a.post_name || '').localeCompare(b.post_name || '');
            default:
                return (a.surname || '').localeCompare(b.surname || '');
        }
    });
    
    renderUserSelectorList();
}

// Отрисовка списка пользователей
function renderUserSelectorList() {
    const container = document.getElementById('userSelectorList');
    
    if (filteredUsersList.length === 0) {
        container.innerHTML = '<div class="loading-users"> Нет пользователей</div>';
        return;
    }
    
    container.innerHTML = filteredUsersList.map(user => {
        const isSelected = selectedUserIds.has(user.id);
        const fullName = `${user.surname || ''} ${user.name || ''} ${user.patronymic || ''}`.trim();
        const avatarHtml = user.avatar_uri ? 
            `<img src="${user.avatar_uri}" class="user-avatar-small" onerror="this.src='../materials/avatar_for_profile.png'">` :
            `<div class="user-avatar-small avatar-letter">${(user.name?.[0] || '?').toUpperCase()}</div>`;
        
        return `
            <div class="user-selector-item ${isSelected ? 'selected' : ''}" data-user-id="${user.id}" onclick="toggleUserSelection(${user.id})">
                <input type="checkbox" class="user-checkbox" ${isSelected ? 'checked' : ''} onclick="event.stopPropagation(); toggleUserSelection(${user.id})">
                ${avatarHtml}
                <div class="user-info">
                    <div class="user-name">${escapeHtml(fullName)}</div>
                    <div class="user-details">
                        ${user.post_name ? ` ${escapeHtml(user.post_name)}` : ''}
                        ${user.department_name ? ` |  ${escapeHtml(user.department_name)}` : ''}
                        ${user.email ? ` |  ${escapeHtml(user.email)}` : ''}
                    </div>
                </div>
                <div class="user-badge">${user.role_id === 1 ? 'Администратор' : 'Пользователь'}</div>
            </div>
        `;
    }).join('');
}

// Переключение выбора пользователя
function toggleUserSelection(userId) {
    if (userSelectorMode === 'single') {
        selectedUserIds.clear();
        selectedUserIds.add(userId);
    } else {
        if (selectedUserIds.has(userId)) {
            selectedUserIds.delete(userId);
        } else {
            selectedUserIds.add(userId);
        }
    }
    
    document.getElementById('selectedCount').textContent = `Выбрано: ${selectedUserIds.size}`;
    renderUserSelectorList();
}

// Выбрать всех
function selectAllUsers() {
    if (userSelectorMode === 'single') return;
    filteredUsersList.forEach(user => selectedUserIds.add(user.id));
    document.getElementById('selectedCount').textContent = `Выбрано: ${selectedUserIds.size}`;
    renderUserSelectorList();
}

// Очистить всё
function clearAllUsers() {
    selectedUserIds.clear();
    document.getElementById('selectedCount').textContent = `Выбрано: 0`;
    renderUserSelectorList();
}

// Подтверждение выбора
function confirmUserSelection() {
    const selectedUsers = allUsersList.filter(u => selectedUserIds.has(u.id));
    if (userSelectorCallback) {
        userSelectorCallback(selectedUsers, Array.from(selectedUserIds));
    }
    closeUserSelectorModal();
}

function initUserSelectorHandlers() {
    const searchInput = document.getElementById('userSelectorSearch');
    if (searchInput && searchInput.dataset.bound !== '1') {
        searchInput.dataset.bound = '1';
        searchInput.addEventListener('input', applyUserFilters);
    }

    const deptSelect = document.getElementById('userSelectorDepartment');
    if (deptSelect && deptSelect.dataset.bound !== '1') {
        deptSelect.dataset.bound = '1';
        deptSelect.addEventListener('change', applyUserFilters);
    }

    const roleSelect = document.getElementById('userSelectorRole');
    if (roleSelect && roleSelect.dataset.bound !== '1') {
        roleSelect.dataset.bound = '1';
        roleSelect.addEventListener('change', applyUserFilters);
    }

    const sortSelect = document.getElementById('userSelectorSort');
    if (sortSelect && sortSelect.dataset.bound !== '1') {
        sortSelect.dataset.bound = '1';
        sortSelect.addEventListener('change', applyUserFilters);
    }

    const selectAllBtn = document.getElementById('selectAllBtn');
    if (selectAllBtn && selectAllBtn.dataset.bound !== '1') {
        selectAllBtn.dataset.bound = '1';
        selectAllBtn.addEventListener('click', selectAllUsers);
    }

    const clearAllBtn = document.getElementById('clearAllBtn');
    if (clearAllBtn && clearAllBtn.dataset.bound !== '1') {
        clearAllBtn.dataset.bound = '1';
        clearAllBtn.addEventListener('click', clearAllUsers);
    }
}


// =====================================================
// ЭКСПОРТ В ГЛОБАЛЬНУЮ ОБЛАСТЬ
// =====================================================

window.initDocumentAdmin = initDocumentAdmin;
window.switchDocTab = switchDocTab;
window.openDocumentTypeModal = openDocumentTypeModal;
window.deleteDocumentType = deleteDocumentType;
window.openDocumentTemplateModal = openDocumentTemplateModal;
window.deleteDocumentTemplate = deleteDocumentTemplate;
window.downloadDocumentTemplate = downloadDocumentTemplate;
window.removeTemplateField = removeTemplateField;
window.onPlaceholderMappingChange = onPlaceholderMappingChange;
window.openCounterpartyModal = openCounterpartyModal;
window.deleteCounterparty = deleteCounterparty;
window.openWorkflowTemplateEditor = openWorkflowTemplateEditor;
window.deleteWorkflowTemplate = deleteWorkflowTemplate;
window.duplicateWorkflowTemplate = duplicateWorkflowTemplate;
window.removeWorkflowStep = removeWorkflowStep;
window.moveWorkflowStep = moveWorkflowStep;
window.openUserSelectorForWorkflowStep = openUserSelectorForWorkflowStep;
window.openDocSingleModal = openDocSingleModal;
window.closeDocModal = closeDocModal;
window.closeAllDocModals = closeAllDocModals;
window.renderStepAssigneeFieldsHtml = renderStepAssigneeFieldsHtml;
window.getStepAssigneeLabel = getStepAssigneeLabel;
window.loadPostsForStepEditor = loadPostsForStepEditor;
window.loadRolesForStepEditor = loadRolesForStepEditor;
window.loadDepartmentsForStepEditor = loadDepartmentsForStepEditor;
window.openUserSelector = openUserSelector;
window.closeUserSelectorModal = closeUserSelectorModal;
window.toggleUserSelection = toggleUserSelection;
window.applyUserFilters = applyUserFilters;
window.selectAllUsers = selectAllUsers;
window.clearAllUsers = clearAllUsers;
window.confirmUserSelection = confirmUserSelection;
// Автоинициализация при загрузке
document.addEventListener('DOMContentLoaded', () => {
    // На страницах без раздела шаблонов документов/процессов этот модуль не нужен.
    if (!document.getElementById('docTemplatesGrid') && !document.getElementById('workflowTemplatesGrid')) {
        return;
    }
    // Ждём, пока currentUser будет доступен
    const checkAndInit = setInterval(() => {
        if (window.currentUser) {
            clearInterval(checkAndInit);
            setTimeout(initDocumentAdmin, 100);
        }
    }, 200);
});
