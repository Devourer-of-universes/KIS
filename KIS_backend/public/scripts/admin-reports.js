// Админ-раздел «Репорты тестировщиков» и «Системный журнал».
(function () {
    'use strict';

    const PER_PAGE = 25;
    const state = {
        tab: 'reports',
        reports: { page: 1, total: 0, loaded: false, loading: false },
        logs: { page: 1, total: 0, loaded: false, loading: false },
        statsLoaded: false
    };

    const SEVERITY_LABELS = { low: 'Низкая', medium: 'Средняя', high: 'Высокая', critical: 'Критическая' };
    const STATUS_LABELS = { new: 'Новый', in_progress: 'В работе', fixed: 'Исправлен', rejected: 'Отклонён' };
    const LEVEL_LABELS = { debug: 'Отладка', info: 'Информация', warn: 'Предупреждение', error: 'Ошибка' };
    const SOURCE_LABELS = { server: 'Сервер', api: 'API', client: 'Клиент', security: 'Безопасность', system: 'Система' };
    const EVENT_LABELS = {
        js_error: 'Ошибка JavaScript',
        unhandled_rejection: 'Необработанная ошибка',
        unhandled_error: 'Ошибка сервера',
        client_error: 'Клиентская ошибка'
    };

    function eventLabel(event) {
        const raw = String(event || '');
        const httpMatch = /^http_(\d{3})$/.exec(raw);
        if (httpMatch) return `HTTP-запрос ${httpMatch[1]}`;
        return EVENT_LABELS[raw] || raw;
    }

    function authToken() {
        try { return localStorage.getItem('token'); } catch (_) { return null; }
    }

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function escAttr(value) {
        return esc(value).replace(/`/g, '&#96;');
    }

    function truncate(value, max) {
        const text = String(value == null ? '' : value);
        return text.length > max ? `${text.slice(0, max)}…` : text;
    }

    function formatDate(value) {
        if (!value) return '—';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '—';
        return date.toLocaleString('ru-RU', {
            day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        });
    }

    function formatPeriod(start, end) {
        if (!start && !end) return '—';
        if (start && end) return `${formatDate(start)} — ${formatDate(end)}`;
        return formatDate(start || end);
    }

    function safeUrl(value) {
        const url = String(value || '').trim();
        if (/^https?:\/\//i.test(url)) return url;
        if (/^\/(?!\/)/.test(url)) return url;
        return '';
    }

    function showToast(message, type = 'info') {
        if (typeof window.showToast === 'function') {
            window.showToast(message, type);
            return;
        }
        document.querySelectorAll('.bug-report-toast').forEach(item => item.remove());
        const toast = document.createElement('div');
        toast.className = `toast-notification bug-report-toast ${type}`;
        const icon = type === 'error' ? '/materials/icons8-ошибка-96.png'
            : type === 'success' ? '/materials/icons8-успех-96.png'
            : '/materials/icons8-информация-96.png';
        toast.innerHTML = `<span class="toast-icon-container ${type}"><img src="${icon}" class="toast-icon" alt=""></span><span class="toast-message"></span>`;
        toast.querySelector('.toast-message').textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 3500);
    }

    async function api(url, options = {}) {
        const headers = Object.assign({}, options.headers || {});
        const token = authToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

        const response = await fetch(url, Object.assign({}, options, { headers }));
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || 'Не удалось выполнить запрос');
        }
        return data;
    }

    function renderPagination(container, page, total, callback) {
        if (!container) return;
        const pages = Math.max(1, Math.ceil(total / PER_PAGE));
        if (pages <= 1) {
            container.innerHTML = '';
            return;
        }
        const visible = new Set([1, pages, page - 1, page, page + 1]);
        if (pages <= 7) {
            for (let i = 1; i <= pages; i++) visible.add(i);
        }
        const items = [...visible].filter(item => item >= 1 && item <= pages).sort((a, b) => a - b);

        let html = `<button type="button" class="pagination-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Предыдущая страница">‹</button>`;
        let previous = 0;
        for (const item of items) {
            if (previous && item - previous > 1) {
                html += '<span class="pagination-dots">…</span>';
            }
            html += `<button type="button" class="pagination-btn${item === page ? ' active' : ''}" data-page="${item}">${item}</button>`;
            previous = item;
        }
        html += `<button type="button" class="pagination-btn" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Следующая страница">›</button>`;
        container.innerHTML = html;

        container.querySelectorAll('[data-page]').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = Number(btn.dataset.page);
                if (Number.isInteger(target) && target >= 1 && target <= pages && target !== page) {
                    callback(target);
                }
            });
        });
    }

    function severityBadge(value) {
        return `<span class="bug-report-severity ${escAttr(value)}">${esc(SEVERITY_LABELS[value] || value)}</span>`;
    }

    function statusBadge(value) {
        return `<span class="bug-report-status ${escAttr(value)}">${esc(STATUS_LABELS[value] || value)}</span>`;
    }

    function levelBadge(value) {
        return `<span class="log-level ${escAttr(value)}">${esc(LEVEL_LABELS[value] || value)}</span>`;
    }

    function bugFilterParams() {
        const params = new URLSearchParams();
        const status = document.getElementById('bugReportFilterStatus')?.value;
        const severity = document.getElementById('bugReportFilterSeverity')?.value;
        const search = document.getElementById('bugReportFilterSearch')?.value.trim();
        const from = document.getElementById('bugReportFilterFrom')?.value;
        const to = document.getElementById('bugReportFilterTo')?.value;
        if (status) params.set('status', status);
        if (severity) params.set('severity', severity);
        if (search) params.set('search', search);
        if (from) params.set('from', from);
        if (to) params.set('to', to);
        return params;
    }

    function logFilterParams() {
        const params = new URLSearchParams();
        const level = document.getElementById('systemLogFilterLevel')?.value;
        const source = document.getElementById('systemLogFilterSource')?.value;
        const search = document.getElementById('systemLogFilterSearch')?.value.trim();
        const from = document.getElementById('systemLogFilterFrom')?.value;
        const to = document.getElementById('systemLogFilterTo')?.value;
        if (level) params.set('level', level);
        if (source) params.set('source', source);
        if (search) params.set('search', search);
        if (from) params.set('from', from);
        if (to) params.set('to', to);
        return params;
    }

    async function loadStats() {
        try {
            const data = await api('/api/system-logs/stats');
            state.statsLoaded = true;
            const reports = data.bug_reports || {};
            document.getElementById('bugReportsTotal').textContent = reports.total ?? 0;
            document.getElementById('bugReportsNew').textContent = reports.new_count ?? 0;
            document.getElementById('bugReportsInProgress').textContent = reports.in_progress_count ?? 0;

            const summary = document.getElementById('systemLogsSummary');
            if (summary) {
                summary.innerHTML = [
                    `<span class="badge">За сутки: <strong>${data.total_day ?? 0}</strong></span>`,
                    `<span class="badge">Ошибок за сутки: <strong>${data.errors_day ?? 0}</strong></span>`,
                    `<span class="badge">За неделю: <strong>${data.total_week ?? 0}</strong></span>`,
                    `<span class="badge">Открытых репортов: <strong>${reports.open_count ?? 0}</strong></span>`
                ].join('');
            }
        } catch (error) {
            console.warn('Не удалось загрузить статистику журнала:', error.message);
        }
    }

    async function loadBugReports(page = 1) {
        if (state.reports.loading) return;
        state.reports.loading = true;
        state.reports.page = page;
        const tbody = document.getElementById('bugReportsBody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="loading-row">Загрузка...</td></tr>';

        try {
            const params = bugFilterParams();
            params.set('limit', PER_PAGE);
            params.set('offset', (page - 1) * PER_PAGE);
            const data = await api(`/api/bug-reports?${params.toString()}`);
            state.reports.total = data.total || 0;
            state.reports.loaded = true;

            const reports = data.reports || [];
            if (!tbody) return;
            if (reports.length === 0) {
                tbody.innerHTML = '<tr><td colspan="8" class="bug-report-empty">Репортов по выбранным условиям нет</td></tr>';
            } else {
                tbody.innerHTML = reports.map(report => `
                    <tr>
                        <td>#${report.id}</td>
                        <td>${esc(formatDate(report.created_at))}</td>
                        <td>${esc(report.author_name || 'Пользователь удалён')}</td>
                        <td>
                            <div class="bug-report-row-title">${esc(report.title)}</div>
                            <div class="bug-report-row-sub">${esc(truncate(report.description, 140))}</div>
                        </td>
                        <td>${severityBadge(report.severity)}</td>
                        <td>${statusBadge(report.status)}</td>
                        <td>${esc(formatPeriod(report.bug_started_at, report.bug_ended_at))}</td>
                        <td><button type="button" class="buttonbase btn-small" data-report-open="${report.id}">Открыть</button></td>
                    </tr>
                `).join('');
            }

            const pageInfo = document.getElementById('bugReportsPageInfo');
            if (pageInfo) {
                const from = state.reports.total === 0 ? 0 : (page - 1) * PER_PAGE + 1;
                const to = Math.min(page * PER_PAGE, state.reports.total);
                pageInfo.textContent = `Показано ${from}–${to} из ${state.reports.total}`;
            }
            renderPagination(document.getElementById('bugReportsPagination'), page, state.reports.total, loadBugReports);
        } catch (error) {
            if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="bug-report-empty">${esc(error.message)}</td></tr>`;
            showToast(error.message, 'error');
        } finally {
            state.reports.loading = false;
        }
    }

    async function loadSystemLogs(page = 1) {
        if (state.logs.loading) return;
        state.logs.loading = true;
        state.logs.page = page;
        const tbody = document.getElementById('systemLogsBody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="loading-row">Загрузка...</td></tr>';

        try {
            const params = logFilterParams();
            params.set('limit', PER_PAGE);
            params.set('offset', (page - 1) * PER_PAGE);
            const data = await api(`/api/system-logs?${params.toString()}`);
            state.logs.total = data.total || 0;
            state.logs.loaded = true;

            const logs = data.logs || [];
            if (!tbody) return;
            if (logs.length === 0) {
                tbody.innerHTML = '<tr><td colspan="8" class="bug-report-empty">Записей по выбранным условиям нет</td></tr>';
            } else {
                tbody.innerHTML = logs.map(log => {
                    const request = [log.method, log.path].filter(Boolean).join(' ');
                    return `
                        <tr>
                            <td>${esc(formatDate(log.created_at))}</td>
                            <td>${levelBadge(log.level)}</td>
                            <td>${esc(SOURCE_LABELS[log.source] || log.source)}</td>
                            <td>
                                <div class="bug-report-row-title">${esc(eventLabel(log.event))}</div>
                                <div class="bug-report-row-sub">${esc(truncate(log.message, 140))}</div>
                            </td>
                            <td>${esc(log.author_name || 'Система')}</td>
                            <td><span class="bug-report-row-sub">${esc(truncate(request || '—', 80))}</span></td>
                            <td>${log.status_code ? esc(log.status_code) : '—'}</td>
                            <td><button type="button" class="buttonbase btn-small" data-log-open="${log.id}">Открыть</button></td>
                        </tr>`;
                }).join('');
            }

            const pageInfo = document.getElementById('systemLogsPageInfo');
            if (pageInfo) {
                const from = state.logs.total === 0 ? 0 : (page - 1) * PER_PAGE + 1;
                const to = Math.min(page * PER_PAGE, state.logs.total);
                pageInfo.textContent = `Показано ${from}–${to} из ${state.logs.total}`;
            }
            renderPagination(document.getElementById('systemLogsPagination'), page, state.logs.total, loadSystemLogs);
        } catch (error) {
            if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="bug-report-empty">${esc(error.message)}</td></tr>`;
            showToast(error.message, 'error');
        } finally {
            state.logs.loading = false;
        }
    }

    function detailField(label, value, full = false) {
        return `<div class="${full ? 'full' : ''}">
            <span class="bug-report-detail-label">${esc(label)}</span>
            <div class="bug-report-detail-value">${value}</div>
        </div>`;
    }

    async function openBugReport(id) {
        const modal = document.getElementById('bugReportDetailModal');
        const body = document.getElementById('bugReportDetailBody');
        const title = document.getElementById('bugReportDetailTitle');
        if (!modal || !body) return;
        title.textContent = `Репорт #${id}`;
        body.innerHTML = '<div class="bug-report-empty">Загрузка...</div>';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        try {
            const data = await api(`/api/bug-reports/${id}`);
            const report = data.report;
            const pageUrl = safeUrl(report.page_url);
            const environment = report.environment
                ? JSON.stringify(report.environment, null, 2)
                : 'Не передано';
            const related = data.related_logs || [];

            const relatedHtml = related.length
                ? `<div class="admin-table-container"><table class="admin-table">
                        <thead><tr><th>Время</th><th>Уровень</th><th>Событие</th><th>Запрос</th><th>Код</th></tr></thead>
                        <tbody>${related.map(log => `
                            <tr>
                                <td>${esc(formatDate(log.created_at))}</td>
                                <td>${levelBadge(log.level)}</td>
                                <td>${esc(eventLabel(log.event))}</td>
                                <td>${esc([log.method, log.path].filter(Boolean).join(' ') || '—')}</td>
                                <td>${log.status_code || '—'}</td>
                            </tr>`).join('')}</tbody>
                    </table></div>`
                : '<div class="bug-report-empty">Связанных записей журнала за период бага нет</div>';

            body.innerHTML = `
                <div class="bug-report-detail-grid">
                    ${detailField('Статус', statusBadge(report.status))}
                    ${detailField('Важность', severityBadge(report.severity))}
                    ${detailField('Автор', esc(report.author_name || 'Пользователь удалён'))}
                    ${detailField('Создан', esc(formatDate(report.created_at)))}
                    ${detailField('Период бага', esc(formatPeriod(report.bug_started_at, report.bug_ended_at)), true)}
                    ${detailField('Страница', pageUrl
                        ? `<a href="${escAttr(pageUrl)}" target="_blank" rel="noopener noreferrer">${esc(report.page_url)}</a>`
                        : esc(report.page_url || '—'), true)}
                    ${detailField('Что произошло', esc(report.description || '—'), true)}
                    ${detailField('Условия и шаги', esc(report.steps || '—'), true)}
                    ${detailField('Ожидаемый результат', esc(report.expected_result || '—'), true)}
                    ${detailField('Фактический результат', esc(report.actual_result || '—'), true)}
                    ${detailField('Окружение', `<pre class="bug-report-pre">${esc(environment)}</pre>`, true)}
                    ${report.request_id ? detailField('ID запроса', esc(report.request_id), true) : ''}
                </div>
                <div class="bug-report-related">
                    <h3>Связанные записи журнала</h3>
                    ${relatedHtml}
                </div>
                <form class="bug-report-admin-form" id="bugReportAdminForm">
                    <label>Статус разбора
                        <select class="form-input" id="bugReportAdminStatus">
                            ${Object.entries(STATUS_LABELS).map(([value, label]) =>
                                `<option value="${value}"${value === report.status ? ' selected' : ''}>${esc(label)}</option>`
                            ).join('')}
                        </select>
                    </label>
                    <label>Комментарий администратора
                        <textarea class="form-input" id="bugReportAdminComment" rows="3" maxlength="4000" placeholder="Что сделано или почему отклонено">${esc(report.admin_comment || '')}</textarea>
                    </label>
                    <div style="display:flex;justify-content:flex-end;gap:8px;">
                        <button class="buttonbase" type="submit" id="bugReportAdminSave">Сохранить</button>
                    </div>
                </form>`;

            document.getElementById('bugReportAdminForm').addEventListener('submit', async event => {
                event.preventDefault();
                const saveBtn = document.getElementById('bugReportAdminSave');
                saveBtn.disabled = true;
                try {
                    await api(`/api/bug-reports/${id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                            status: document.getElementById('bugReportAdminStatus').value,
                            admin_comment: document.getElementById('bugReportAdminComment').value.trim() || null
                        })
                    });
                    showToast('Репорт обновлён', 'success');
                    await openBugReport(id);
                    await Promise.all([loadBugReports(state.reports.page), loadStats()]);
                } catch (error) {
                    showToast(error.message, 'error');
                } finally {
                    saveBtn.disabled = false;
                }
            });
        } catch (error) {
            body.innerHTML = `<div class="bug-report-empty">${esc(error.message)}</div>`;
        }
    }

    async function openSystemLog(id) {
        const modal = document.getElementById('systemLogDetailModal');
        const body = document.getElementById('systemLogDetailBody');
        const title = document.getElementById('systemLogDetailTitle');
        if (!modal || !body) return;
        title.textContent = `Запись журнала #${id}`;
        body.innerHTML = '<div class="bug-report-empty">Загрузка...</div>';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        try {
            const data = await api(`/api/system-logs/${id}`);
            const log = data.log;
            const details = log.details ? JSON.stringify(log.details, null, 2) : 'Нет дополнительных данных';
            body.innerHTML = `
                <div class="bug-report-detail-grid">
                    ${detailField('Время', esc(formatDate(log.created_at)))}
                    ${detailField('Уровень', levelBadge(log.level))}
                    ${detailField('Источник', esc(SOURCE_LABELS[log.source] || log.source))}
                    ${detailField('Событие', esc(eventLabel(log.event)))}
                    ${detailField('Пользователь', esc(log.author_name || 'Система'))}
                    ${detailField('Код ответа', esc(log.status_code || '—'))}
                    ${detailField('Запрос', esc([log.method, log.path].filter(Boolean).join(' ') || '—'), true)}
                    ${detailField('Сообщение', esc(log.message || '—'), true)}
                    ${detailField('ID запроса', esc(log.request_id || '—'))}
                    ${detailField('IP-адрес', esc(log.ip_address || '—'))}
                    ${detailField('User-Agent', esc(log.user_agent || '—'), true)}
                    ${detailField('Детали', `<pre class="bug-report-pre">${esc(details)}</pre>`, true)}
                </div>`;
        } catch (error) {
            body.innerHTML = `<div class="bug-report-empty">${esc(error.message)}</div>`;
        }
    }

    async function downloadExport(url, fallbackName) {
        try {
            const response = await fetch(url, {
                headers: { Authorization: `Bearer ${authToken() || ''}` }
            });
            if (!response.ok) {
                const data = await response.json().catch(() => ({}));
                throw new Error(data.error || 'Не удалось выгрузить данные');
            }
            const blob = await response.blob();
            const disposition = response.headers.get('Content-Disposition') || '';
            const match = disposition.match(/filename="([^"]+)"/i);
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = match ? match[1] : fallbackName;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(link.href), 1500);
            showToast('Файл выгружен', 'success');
        } catch (error) {
            showToast(error.message, 'error');
        }
    }

    function currentTab() {
        return state.tab;
    }

    function loadActive() {
        if (currentTab() === 'logs') {
            loadSystemLogs(state.logs.loaded ? state.logs.page : 1);
        } else {
            loadBugReports(state.reports.loaded ? state.reports.page : 1);
        }
        if (!state.statsLoaded) loadStats();
    }

    function switchTab(tab) {
        state.tab = tab;
        document.querySelectorAll('[data-bug-tab]').forEach(btn => {
            const active = btn.dataset.bugTab === tab;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        const reportsPanel = document.getElementById('bugReportsPanel');
        const logsPanel = document.getElementById('systemLogsPanel');
        if (reportsPanel) reportsPanel.style.display = tab === 'reports' ? 'block' : 'none';
        if (logsPanel) logsPanel.style.display = tab === 'logs' ? 'block' : 'none';
        loadActive();
    }

    function init() {
        const navButton = document.getElementById('nav-btn-bugreports');
        const section = document.getElementById('bug-reports-section');
        if (!navButton || !section) return;

        navButton.addEventListener('click', event => {
            event.stopPropagation();
            if (typeof window.openAdminSection === 'function') {
                window.openAdminSection('bug-reports-section');
            }
            if (typeof window.setActiveNavButton === 'function') {
                window.setActiveNavButton(navButton);
            }
            loadActive();
        });

        document.querySelectorAll('[data-bug-tab]').forEach(btn => {
            btn.addEventListener('click', () => switchTab(btn.dataset.bugTab));
        });

        document.getElementById('bugReportsRefreshBtn')?.addEventListener('click', () => {
            loadBugReports(state.reports.page);
            loadStats();
        });
        document.getElementById('bugReportsExportBtn')?.addEventListener('click', () => {
            if (currentTab() === 'logs') {
                downloadExport(`/api/system-logs/export?${logFilterParams().toString()}`, 'system-logs.csv');
            } else {
                downloadExport(`/api/bug-reports/export?${bugFilterParams().toString()}`, 'bug-reports.csv');
            }
        });
        document.getElementById('systemLogsExportBtn')?.addEventListener('click', () => {
            downloadExport(`/api/system-logs/export?${logFilterParams().toString()}`, 'system-logs.csv');
        });

        document.getElementById('bugReportFilterApply')?.addEventListener('click', () => loadBugReports(1));
        document.getElementById('bugReportFilterReset')?.addEventListener('click', () => {
            ['bugReportFilterStatus', 'bugReportFilterSeverity', 'bugReportFilterSearch', 'bugReportFilterFrom', 'bugReportFilterTo']
                .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
            loadBugReports(1);
        });
        document.getElementById('systemLogFilterApply')?.addEventListener('click', () => loadSystemLogs(1));
        document.getElementById('systemLogFilterReset')?.addEventListener('click', () => {
            ['systemLogFilterLevel', 'systemLogFilterSource', 'systemLogFilterSearch', 'systemLogFilterFrom', 'systemLogFilterTo']
                .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
            loadSystemLogs(1);
        });
        document.getElementById('bugReportFilterSearch')?.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); loadBugReports(1); }
        });
        document.getElementById('systemLogFilterSearch')?.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); loadSystemLogs(1); }
        });

        document.getElementById('bugReportsBody')?.addEventListener('click', event => {
            const btn = event.target.closest('[data-report-open]');
            if (btn) openBugReport(Number(btn.dataset.reportOpen));
        });
        document.getElementById('systemLogsBody')?.addEventListener('click', event => {
            const btn = event.target.closest('[data-log-open]');
            if (btn) openSystemLog(Number(btn.dataset.logOpen));
        });

        window.addEventListener('permissionsApplied', () => {
            if (section.style.display !== 'none' && section.classList.contains('active')) {
                loadActive();
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
