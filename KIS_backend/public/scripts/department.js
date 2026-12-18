// Department page (manager)
let _deptCharts = {};
let _lastDeptData = null;
let _deptData = null;
let _deptView = 'cards';
let _deptTab = 'employees';

document.addEventListener('DOMContentLoaded', async () => {
    const token = localStorage.getItem('token');
    if (!token) { window.location.href = '../html/login.html'; return; }
    await loadUserDataForMenu();
    bindDeptControls();
    await loadDepartmentPage();
});

function bindDeptControls() {
    const periodSel = document.getElementById('deptPeriodSelect');
    const from = document.getElementById('deptFromDate');
    const to = document.getElementById('deptToDate');
    if (periodSel) periodSel.addEventListener('change', () => {
        const custom = periodSel.value === 'custom';
        document.getElementById('deptFromWrap').style.display = custom ? '' : 'none';
        document.getElementById('deptToWrap').style.display = custom ? '' : 'none';
        if (!custom) loadDepartmentPage();
    });
    document.getElementById('deptRefreshBtn')?.addEventListener('click', loadDepartmentPage);
    document.getElementById('deptExportBtn')?.addEventListener('click', exportDeptCharts);
    [from, to].forEach(i => i?.addEventListener('change', () => {
        const ps = document.getElementById('deptPeriodSelect');
        if (ps?.value === 'custom' && from.value && to.value) loadDepartmentPage();
    }));
    document.getElementById('deptCollapseAll')?.addEventListener('click', () => toggleAllDeptNodes(false));
    document.getElementById('deptExpandAll')?.addEventListener('click', () => toggleAllDeptNodes(true));

    document.querySelectorAll('[data-dept-tab]').forEach(btn => {
        btn.addEventListener('click', () => switchDeptTab(btn.dataset.deptTab));
    });
    document.querySelectorAll('[data-dept-view]').forEach(btn => {
        btn.addEventListener('click', () => switchDeptView(btn.dataset.deptView));
    });
}

function switchDeptTab(tab) {
    _deptTab = tab === 'stats' ? 'stats' : 'employees';
    document.querySelectorAll('[data-dept-tab]').forEach(btn => {
        const active = btn.dataset.deptTab === _deptTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-dept-panel]').forEach(panel => {
        const active = panel.dataset.deptPanel === _deptTab;
        panel.classList.toggle('active', active);
        panel.style.display = active ? '' : 'none';
    });
    // charts may need resize when becoming visible
    if (_deptTab === 'stats' && _lastDeptData) {
        setTimeout(() => renderDeptCharts(_lastDeptData), 0);
    }
}

function switchDeptView(view) {
    _deptView = view === 'tree' ? 'tree' : 'cards';
    document.querySelectorAll('[data-dept-view]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.deptView === _deptView);
    });
    const cards = document.getElementById('deptEmployeesCards');
    const tree = document.getElementById('deptEmployeesTree');
    const treeActions = document.getElementById('deptTreeActions');
    if (cards) cards.style.display = _deptView === 'cards' ? '' : 'none';
    if (tree) tree.style.display = _deptView === 'tree' ? '' : 'none';
    if (treeActions) treeActions.style.display = _deptView === 'tree' ? '' : 'none';
}

function deptPeriodParams() {
    const val = document.getElementById('deptPeriodSelect')?.value || '30';
    if (val === 'custom') {
        const from = document.getElementById('deptFromDate')?.value;
        const to = document.getElementById('deptToDate')?.value;
        const p = new URLSearchParams();
        if (from) p.set('from', from);
        if (to) p.set('to', to);
        if (!from && !to) p.set('days', '30');
        return p.toString();
    }
    return 'days=' + encodeURIComponent(val);
}

async function apiGet(url) {
    const token = localStorage.getItem('token');
    const resp = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
    if (resp.status === 401) {
        localStorage.removeItem('token');
        window.location.replace('/html/auth.html');
        throw new Error('Сессия истекла');
    }
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return resp.json();
}

async function loadDepartmentPage() {
    const periodSel = document.getElementById('deptPeriodSelect');
    if (periodSel && periodSel.value === 'custom') {
        const fromEl = document.getElementById('deptFromDate');
        const toEl = document.getElementById('deptToDate');
        if (window.KISValidation && !window.KISValidation.ensureDateOrder(
            fromEl, toEl, 'Дата начала периода', 'Дата окончания периода'
        )) return;
        if (fromEl?.value && toEl?.value && toEl.value > window.KISValidation.todayIso()) {
            window.KISValidation.showError('Дата окончания периода не может быть в будущем');
            return;
        }
    }
    const loading = document.getElementById('deptLoading');
    const denied = document.getElementById('deptAccessDenied');
    const main = document.getElementById('deptMain');
    loading.style.display = '';
    loading.textContent = 'Загрузка данных отдела...';
    denied.style.display = 'none';
    main.style.display = 'none';
    try {
        const qs = deptPeriodParams();
        const [info, stats] = await Promise.all([
            apiGet('/api/admin/my-department'),
            apiGet('/api/admin/my-department/stats?' + qs)
        ]);
        if (!info.managed || !stats.managed) {
            loading.style.display = 'none';
            denied.style.display = '';
            return;
        }
        _deptData = info;
        renderDeptHeader(info);
        renderDeptEmployees(info);
        renderDeptStructure(info.structure);
        renderDeptKpis(stats.kpis || {});
        renderDeptCharts(stats);
        loading.style.display = 'none';
        main.style.display = '';
        switchDeptTab(_deptTab);
        switchDeptView(_deptView);
    } catch (e) {
        console.error('loadDepartmentPage error', e);
        loading.textContent = 'Ошибка загрузки: ' + (e.message || e);
    }
}

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderDeptHeader(info) {
    const dept = info.department || {};
    document.getElementById('deptPageTitle').innerHTML = '<img src="../materials/icons8-отдел-96.png" class="ui-icon ui-icon-inline" alt=""> ' + escapeHtml(dept.name || 'Мой отдел');
    const sub = [];
    if (dept.manager_position) sub.push(escapeHtml(dept.manager_position));
    sub.push((info.employee_count || 0) + ' ' + pluralEmployees(info.employee_count || 0));
    if (dept.description) sub.push(escapeHtml(dept.description));
    document.getElementById('deptPageSubtitle').innerHTML = sub.join(' · ');
}

function pluralEmployees(n) {
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return 'сотрудников';
    if (last === 1) return 'сотрудник';
    if (last >= 2 && last <= 4) return 'сотрудника';
    return 'сотрудников';
}

function collectDeptEmployees(node, acc = [], parentName = '') {
    if (!node) return acc;
    const deptName = node.name || parentName || '';
    (node.employees || []).forEach(emp => {
        acc.push({ ...emp, _deptName: deptName, _isManager: Number(emp.id) === Number(node.manager_id) });
    });
    (node.children || []).forEach(child => collectDeptEmployees(child, acc, deptName));
    return acc;
}

function userStatusLabel(status) {
    const map = { active: 'Активен', inactive: 'Неактивен', blocked: 'Заблокирован', away: 'Отошёл', offline: 'Не в сети' };
    return map[status] || (status === 'active' ? 'Активен' : 'Неактивен');
}

function userStatusClass(status) {
    if (status === 'active') return 'active';
    if (status === 'blocked') return 'blocked';
    return 'inactive';
}

function renderDeptEmployees(info) {
    const container = document.getElementById('deptEmployeesCards');
    const countEl = document.getElementById('deptEmployeesCount');
    if (!container) return;
    const employees = collectDeptEmployees(info.structure, []);
    // dedupe by id while keeping first occurrence
    const seen = new Set();
    const unique = [];
    for (const e of employees) {
        const id = Number(e.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        unique.push(e);
    }
    // sort: managers first, then by surname/name
    unique.sort((a, b) => {
        if (a._isManager !== b._isManager) return a._isManager ? -1 : 1;
        const an = `${a.surname || ''} ${a.name || ''}`.trim();
        const bn = `${b.surname || ''} ${b.name || ''}`.trim();
        return an.localeCompare(bn, 'ru');
    });

    if (countEl) countEl.textContent = `${unique.length} ${pluralEmployees(unique.length)}`;

    if (!unique.length) {
        container.innerHTML = '<div class="dept-empty-cards">В отделе пока нет сотрудников</div>';
        return;
    }

    container.innerHTML = unique.map(emp => {
        const uid = Number(emp.id) || 0;
        const fio = [emp.surname, emp.name, emp.patronymic].filter(Boolean).join(' ').trim() || 'Сотрудник';
        const initials = ((emp.surname || emp.name || '?').trim().charAt(0) + ((emp.name && emp.surname ? emp.name : '').trim().charAt(0) || '')).toUpperCase();
        const avatar = emp.avatar_uri ? escapeHtml(emp.avatar_uri) : '';
        const post = emp.post_name || 'Должность не указана';
        const deptName = emp._deptName || (info.department?.name || '');
        const roleLabel = emp.role_name === 'admin' ? 'Администратор' : (emp._isManager ? 'Руководитель' : 'Сотрудник');
        const status = userStatusLabel(emp.status);
        const statusCls = userStatusClass(emp.status);
        const avatarHtml = avatar
            ? `<img src="${avatar}" alt="" class="dept-card-avatar-img" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';"><div class="dept-card-avatar-fallback" style="display:none">${escapeHtml(initials)}</div>`
            : `<div class="dept-card-avatar-fallback">${escapeHtml(initials)}</div>`;

        const contactLine = [emp.email, emp.tel_num].filter(Boolean).map(v => escapeHtml(v)).join('<span class="dept-card-contact-sep" aria-hidden="true">·</span>');

        return `
        <article class="dept-card" ${uid ? `data-profile-user-id="${uid}" role="button" tabindex="0" title="Открыть профиль"` : ''}>
            <div class="dept-card-top">
                <div class="dept-card-avatar">
                    ${avatarHtml}
                    <span class="dept-card-status-dot status-${escapeHtml(statusCls)}"></span>
                </div>
                <div class="dept-card-main">
                    <div class="dept-card-name">${escapeHtml(fio)}</div>
                    <div class="dept-card-post">${escapeHtml(post)}</div>
                </div>
            </div>
            <div class="dept-card-meta">
                <div class="dept-card-meta-row">
                    <span class="dept-card-meta-label">Отдел</span>
                    <span class="dept-card-meta-value">${escapeHtml(deptName || '—')}</span>
                </div>
                <div class="dept-card-meta-row">
                    <span class="dept-card-meta-label">Роль</span>
                    <span class="dept-card-meta-value">${escapeHtml(roleLabel)}</span>
                </div>
                <div class="dept-card-meta-row">
                    <span class="dept-card-meta-label">Статус</span>
                    <span class="dept-card-meta-value"><span class="dept-card-status status-${escapeHtml(statusCls)}">${escapeHtml(status)}</span></span>
                </div>
            </div>
            ${contactLine ? `<div class="dept-card-contacts">${contactLine}</div>` : ''}
        </article>`;
    }).join('');
}

function renderDeptStructure(root) {
    const container = document.getElementById('deptStructureContent');
    if (!root) { container.innerHTML = '<div class="dept-state">Структура не найдена</div>'; return; }
    container.innerHTML = `<ul class="structure-tree">${renderDeptNode(root)}</ul>`;
}

function renderDeptNode(dept) {
    const hasChildren = dept.children && dept.children.length;
    const employees = (dept.employees || []).filter(e => e.id !== dept.manager_id);
    const manager = dept.manager || null;
    const managerName = manager ? `${escapeHtml(manager.surname || '')} ${escapeHtml(manager.name || '')} ${escapeHtml(manager.patronymic || '')}`.trim() : 'Не назначен';
    const managerPost = manager?.post_name ? escapeHtml(manager.post_name) : 'Руководитель';
    const managerId = Number(manager?.id) || 0;
    const managerAvatar = `<span class="employee-avatar manager-avatar" ${managerId ? `role="button" tabindex="0" data-profile-user-id="${managerId}" title="Открыть профиль"` : ''}><img src="${escapeHtml(manager?.avatar_uri || '../materials/avatar_for_profile.png')}" alt="avatar"></span>`;
    let html = `<li class="structure-group-item" data-dept-id="${dept.id}">
      <div class="structure-group-header">
        <button class="toggle-btn" type="button" onclick="toggleDeptNode(${dept.id})"><span class="toggle-icon">${(hasChildren || employees.length) ? '▼' : ''}</span></button>
        <div class="group-info">
          <h3 class="structure-group-name">${escapeHtml(dept.name || 'Отдел')}</h3>
          <span class="structure-group-number-employe">${(dept.employees || []).length} ${pluralEmployees((dept.employees || []).length)}</span>
        </div>
        <div class="group-manager">
          ${managerAvatar}
          <div class="group-manager-info">
            <h4 class="structure-employe-post manager-post">${managerPost}</h4>
            <h5 class="structure-employe-person manager-name">${managerName}</h5>
            ${manager?.email ? `<div class="dept-employee-meta">${escapeHtml(manager.email)}</div>` : ''}
          </div>
        </div>
      </div>`;
    if (employees.length) {
        html += `<ul class="structure-employees" id="dept-employees-${dept.id}">` + employees.map(emp => {
            const uid = Number(emp.id) || 0;
            return `
          <li class="structure-employee-item"><div class="employee-card">
            <div class="employee-avatar" ${uid ? `role="button" tabindex="0" data-profile-user-id="${uid}" title="Открыть профиль"` : ''}><img src="${escapeHtml(emp.avatar_uri || '../materials/avatar_for_profile.png')}" alt="avatar"></div>
            <div class="employee-info">
              <h4 class="structure-employe-post">${escapeHtml(emp.post_name || '—')}</h4>
              <h5 class="structure-employe-role">${escapeHtml(emp.surname || '')} ${escapeHtml(emp.name || '')}</h5>
              <h5 class="structure-employe-person">${escapeHtml(emp.patronymic || '')}</h5>
              <span class="structure-employe-status status-${emp.status === 'active' ? 'active' : 'inactive'}">${emp.status === 'active' ? 'Активен' : 'Неактивен'}</span>
              ${emp.email ? `<div class="dept-employee-meta">${escapeHtml(emp.email)}</div>` : ''}
            </div>
          </div></li>`;
        }).join('') + `</ul>`;
    }
    if (hasChildren) {
        html += `<div class="structure-subgroups" id="dept-sub-${dept.id}"><ul class="structure-tree">` + dept.children.map(ch => renderDeptNode(ch)).join('') + `</ul></div>`;
    }
    html += `</li>`;
    return html;
}

function toggleDeptNode(id) {
    const sub = document.getElementById('dept-sub-' + id);
    const emp = document.getElementById('dept-employees-' + id);
    const icon = document.querySelector(`.structure-group-item[data-dept-id="${id}"] .toggle-icon`);
    const anyVisible = (sub && sub.style.display !== 'none') || (emp && emp.style.display !== 'none');
    if (sub) sub.style.display = anyVisible ? 'none' : 'block';
    if (emp) emp.style.display = anyVisible ? 'none' : 'block';
    if (icon) icon.textContent = anyVisible ? '▶' : '▼';
}
function toggleAllDeptNodes(expand) {
    document.querySelectorAll('#deptStructureContent .structure-subgroups, #deptStructureContent .structure-employees').forEach(el => el.style.display = expand ? 'block' : 'none');
    document.querySelectorAll('#deptStructureContent .toggle-icon').forEach(el => { if (el.textContent) el.textContent = expand ? '▼' : '▶'; });
}

function renderDeptKpis(k) {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('kpiEmployees', k.employees_total ?? 0);
    set('kpiTasksInProgress', k.tasks_in_progress ?? 0);
    set('kpiTasksPeriod', k.tasks_period ?? 0);
    set('kpiTasksOverdue', k.tasks_overdue ?? 0);
    set('kpiTasksDone', k.tasks_completed_period ?? 0);
    set('kpiDocsPeriod', k.documents_period ?? 0);
}

function _palette(n, a = 0.85) {
    const base = ['#4f8cff', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#64748b'];
    return Array.from({ length: n }, (_, i) => {
        const h = base[i % base.length];
        const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
        return `rgba(${r},${g},${b},${a})`;
    });
}
function _statusLabel(s) {
    return ({ draft: 'Черновик', on_approval: 'На согласовании', revision: 'На доработке', approved: 'Утверждён', signed: 'Подписан', registered: 'Зарегистрирован', archived: 'В архиве', cancelled: 'Отменён', pending: 'Ожидает', in_progress: 'В работе', completed: 'Завершён', unknown: 'Неизвестно' })[s] || s;
}
function _destroyChart(id) { if (_deptCharts[id]) { try { _deptCharts[id].destroy(); } catch {} delete _deptCharts[id]; } }
function _chartTheme() { const css = getComputedStyle(document.documentElement); return { text: css.getPropertyValue('--c_bg_txt').trim() || '#333', grid: css.getPropertyValue('--c_border').trim() || 'rgba(0,0,0,.1)' }; }
function _makeChart(id, cfg) {
    const c = document.getElementById(id);
    if (!c) return;
    if (typeof Chart === 'undefined') {
        const host = c.parentElement;
        if (host && !host.dataset.chartError) { host.dataset.chartError = '1'; host.innerHTML = '<div class="chart-empty">Не удалось загрузить библиотеку графиков</div>'; }
        console.warn('Chart.js не загружен: график ' + id + ' не построен');
        return;
    }
    _destroyChart(id);
    const t = _chartTheme();
    Chart.defaults.color = t.text;
    Chart.defaults.borderColor = t.grid;
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    _deptCharts[id] = new Chart(c.getContext('2d'), cfg);
}
function _fillSeries(rows, fromIso, toIso) {
    const map = new Map();
    (rows || []).forEach(r => map.set(String(r.day).slice(0, 10), Number(r.count) || 0));
    const labels = [], values = [];
    if (!fromIso || !toIso) return { labels, values };
    const s = new Date(`${String(fromIso).slice(0, 10)}T00:00:00Z`);
    const e = new Date(`${String(toIso).slice(0, 10)}T00:00:00Z`);
    for (let d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
        const k = d.toISOString().slice(0, 10);
        labels.push(k.slice(5));
        values.push(map.get(k) || 0);
    }
    return { labels, values };
}

function renderDeptCharts(data) {
    _lastDeptData = data;
    // only render when stats tab visible to avoid zero-size charts
    const statsPanel = document.getElementById('deptTabStats');
    if (statsPanel && statsPanel.style.display === 'none') return;
    const c = data.charts || {}, p = data.period || {};
    const t = _chartTheme();
    Chart.defaults.color = t.text;
    Chart.defaults.borderColor = t.grid;

    const ts = c.tasks_by_status || [];
    _makeChart('deptChartTasksStatus', { type: 'doughnut', data: { labels: ts.map(r => _statusLabel(r.status)), datasets: [{ data: ts.map(r => r.count), backgroundColor: _palette(ts.length) }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } } });

    const ds = c.documents_by_status || [];
    _makeChart('deptChartDocsStatus', { type: 'doughnut', data: { labels: ds.map(r => _statusLabel(r.status)), datasets: [{ data: ds.map(r => r.count), backgroundColor: _palette(ds.length) }] }, options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } } });

    const tt = _fillSeries(c.tasks_over_time, p.from, p.to);
    _makeChart('deptChartTasksTime', { type: 'line', data: { labels: tt.labels, datasets: [{ label: 'Задачи', data: tt.values, borderColor: '#22c55e', backgroundColor: 'rgba(34,197,94,.15)', fill: true, tension: .3 }] }, options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }, plugins: { legend: { display: false } } } });

    const dt = _fillSeries(c.documents_over_time, p.from, p.to);
    _makeChart('deptChartDocsTime', { type: 'line', data: { labels: dt.labels, datasets: [{ label: 'Документы', data: dt.values, borderColor: '#4f8cff', backgroundColor: 'rgba(79,140,255,.15)', fill: true, tension: .3 }] }, options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }, plugins: { legend: { display: false } } } });
}

window.addEventListener('themechange', () => {
    if (_lastDeptData) renderDeptCharts(_lastDeptData);
});

async function exportDeptCharts() {
    // Если графики ещё не построены (вкладка статистики не открывалась), построим их перед выгрузкой
    if (_lastDeptData && !(_deptCharts['deptChartTasksStatus'])) {
        const statsPanel = document.getElementById('deptTabStats');
        const prevDisplay = statsPanel ? statsPanel.style.display : '';
        if (statsPanel) statsPanel.style.display = '';
        renderDeptCharts(_lastDeptData);
        if (statsPanel) statsPanel.style.display = prevDisplay;
    }
    const ids = ['deptChartTasksStatus', 'deptChartDocsStatus', 'deptChartTasksTime', 'deptChartDocsTime'];
    const names = ['dept-tasks-status', 'dept-docs-status', 'dept-tasks-dynamics', 'dept-docs-dynamics'];
    const ts = new Date().toISOString().slice(0, 10);
    let n = 0;
    ids.forEach((id, i) => {
        const ch = _deptCharts[id];
        if (!ch) return;
        const a = document.createElement('a');
        a.href = ch.toBase64Image('image/png', 1);
        a.download = `report-${names[i]}-${ts}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        n++;
    });
    if (!n) await uiAlert('Нет данных для выгрузки');
}