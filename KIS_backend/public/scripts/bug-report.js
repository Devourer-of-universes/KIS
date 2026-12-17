// Плавающая кнопка «Сообщить об ошибке» для всех страниц.
// Репорты уходят в админ-панель, клиентские JS-ошибки — в системный журнал.
(function () {
    'use strict';

    if (window.__kisBugReporterLoaded) return;
    window.__kisBugReporterLoaded = true;

    const path = window.location.pathname || '';
    const isAuthPage = /(login|register)(\u2014|\s|-|\.|$)/i.test(path.split('/').pop() || '');
    const token = (() => {
        try { return localStorage.getItem('token'); } catch (_) { return null; }
    })();

    // На страницах входа кнопка не нужна: отправить репорт всё равно нельзя.
    if (!token || isAuthPage) return;

    const clientErrors = [];
    const sentAt = [];
    let lastSentKey = '';
    let lastSentTime = 0;

    // Перехватываем fetch только для того, чтобы запомнить ID последнего запроса.
    // Поведение запросов не меняется.
    if (!window.__kisFetchRequestIdPatched) {
        window.__kisFetchRequestIdPatched = true;
        const nativeFetch = window.fetch.bind(window);
        window.fetch = function (...args) {
            return nativeFetch(...args).then(response => {
                try {
                    const id = response.headers.get('X-Request-Id');
                    if (id) window.__kisLastRequestId = id;
                } catch (_) {}
                return response;
            });
        };
    }

    function truncate(value, max) {
        const text = String(value == null ? '' : value);
        return text.length > max ? text.slice(0, max) : text;
    }

    function sendClientLog(event) {
        const now = Date.now();
        while (sentAt.length && now - sentAt[0] > 60 * 1000) sentAt.shift();
        if (sentAt.length >= 20) return;
        const key = `${event.event}|${event.message}`;
        if (key === lastSentKey && now - lastSentTime < 5000) return;
        lastSentKey = key;
        lastSentTime = now;
        sentAt.push(now);

        try {
            fetch('/api/system-logs/client', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify({
                    level: event.level || 'error',
                    event: truncate(event.event, 120),
                    message: truncate(event.message, 4000),
                    page: truncate(window.location.href, 2000),
                    details: event.details || {}
                }),
                keepalive: true
            }).catch(() => {});
        } catch (_) {}
    }

    function rememberError(event) {
        clientErrors.push(event);
        if (clientErrors.length > 20) clientErrors.shift();
        sendClientLog(event);
    }

    window.addEventListener('error', event => {
        const target = event.target;
        if (target && target !== window && target.tagName && target.tagName !== 'SCRIPT') {
            return;
        }
        rememberError({
            event: 'js_error',
            level: 'error',
            message: event.message || 'Ошибка JavaScript',
            details: {
                source: truncate(event.filename, 500),
                line: event.lineno || null,
                column: event.colno || null,
                stack: truncate(event.error && event.error.stack, 8000)
            }
        });
    });

    window.addEventListener('unhandledrejection', event => {
        const reason = event.reason;
        rememberError({
            event: 'unhandled_rejection',
            level: 'error',
            message: truncate(reason && (reason.message || reason), 4000) || 'Необработанный отказ Promise',
            details: {
                stack: truncate(reason && reason.stack, 8000)
            }
        });
    });

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function toLocalInput(date) {
        const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
        return d.toISOString().slice(0, 16);
    }

    function collectEnvironment() {
        let timezone = '';
        try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) {}
        return {
            user_agent: truncate(navigator.userAgent, 500),
            platform: truncate(navigator.platform, 100),
            language: truncate(navigator.language, 30),
            languages: Array.isArray(navigator.languages) ? navigator.languages.slice(0, 5) : [],
            timezone: truncate(timezone, 100),
            screen: `${window.screen.width}x${window.screen.height}`,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            device_pixel_ratio: window.devicePixelRatio || 1,
            online: navigator.onLine,
            url: truncate(window.location.href, 2000),
            referrer: truncate(document.referrer, 2000),
            client_errors: clientErrors.slice(-10)
        };
    }

    function buildUi() {
        if (document.getElementById('bugReportFab')) return;

        const fab = document.createElement('button');
        fab.type = 'button';
        fab.id = 'bugReportFab';
        fab.className = 'bug-report-fab';
        fab.title = 'Сообщить об ошибке';
        fab.setAttribute('aria-label', 'Сообщить об ошибке');
        fab.innerHTML = '<img src="/materials/icons8-ошибка-96.png" alt="">';
        document.body.appendChild(fab);

        const severityOptions = [
            ['low', 'Низкая — мешает незначительно'],
            ['medium', 'Средняя — мешает работе'],
            ['high', 'Высокая — блокирует действие'],
            ['critical', 'Критическая — потеря данных / система недоступна']
        ].map(([value, label]) => `<option value="${value}"${value === 'medium' ? ' selected' : ''}>${esc(label)}</option>`).join('');

        const modal = document.createElement('div');
        modal.id = 'bugReportModal';
        modal.className = 'admin-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'bugReportTitle');
        modal.innerHTML = `
            <div class="modal-content modal-lg bug-report-modal-content">
                <div class="modal-header">
                    <h2 id="bugReportTitle"><img src="/materials/icons8-ошибка-96.png" class="ui-icon ui-icon-inline" alt=""> Сообщить об ошибке</h2>
                    <button type="button" class="modal-close" data-bug-close title="Закрыть">
                        <img src="/materials/icons8-закрыть-96.png" class="ui-icon ui-icon-sm" alt="Закрыть">
                    </button>
                </div>
                <form id="bugReportForm" class="bug-report-form">
                    <div class="modal-body bug-report-body">
                        <div class="bug-report-grid">
                            <label class="bug-report-field bug-report-field-wide">
                                <span>Кратко опишите проблему <em>*</em></span>
                                <input class="form-input" id="bugReportTitleInput" maxlength="200" required placeholder="Например: не открывается карточка документа">
                            </label>
                            <label class="bug-report-field">
                                <span>Важность</span>
                                <select class="form-input" id="bugReportSeverity">${severityOptions}</select>
                            </label>
                            <label class="bug-report-field">
                                <span>Когда заметили (начало)</span>
                                <input class="form-input" type="datetime-local" id="bugReportStartedAt">
                            </label>
                            <label class="bug-report-field">
                                <span>Последнее проявление (конец)</span>
                                <input class="form-input" type="datetime-local" id="bugReportEndedAt">
                            </label>
                            <label class="bug-report-field bug-report-field-wide">
                                <span>Что произошло <em>*</em></span>
                                <textarea class="form-input" id="bugReportDescription" rows="4" maxlength="5000" required placeholder="Опишите, что вы делали и что пошло не так"></textarea>
                            </label>
                            <label class="bug-report-field bug-report-field-wide">
                                <span>Условия и шаги воспроизведения</span>
                                <textarea class="form-input" id="bugReportSteps" rows="3" maxlength="5000" placeholder="1. Открыть раздел…&#10;2. Нажать…&#10;3. Появляется ошибка…"></textarea>
                            </label>
                            <label class="bug-report-field">
                                <span>Ожидаемый результат</span>
                                <textarea class="form-input" id="bugReportExpected" rows="3" maxlength="5000"></textarea>
                            </label>
                            <label class="bug-report-field">
                                <span>Фактический результат</span>
                                <textarea class="form-input" id="bugReportActual" rows="3" maxlength="5000"></textarea>
                            </label>
                        </div>
                        <div class="bug-report-capture">
                            <img src="/materials/icons8-информация-96.png" alt="">
                            <div>
                                <strong>Автоматически приложим контекст:</strong>
                                <span id="bugReportCaptureInfo">страницу, браузер, разрешение экрана, время и последние ошибки JavaScript.</span>
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="buttonbase" data-bug-close>Отмена</button>
                        <button type="submit" class="buttonbase" id="bugReportSubmitBtn">Отправить репорт</button>
                    </div>
                </form>
            </div>`;
        document.body.appendChild(modal);

        fab.addEventListener('click', () => openModal());
        modal.querySelectorAll('[data-bug-close]').forEach(btn => btn.addEventListener('click', closeModal));
        modal.addEventListener('mousedown', event => {
            if (event.target === modal) closeModal();
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && modal.classList.contains('active')) {
                event.preventDefault();
                closeModal();
            }
        });
        modal.querySelector('#bugReportForm').addEventListener('submit', submitReport);
    }

    function openModal() {
        const modal = document.getElementById('bugReportModal');
        if (!modal) return;

        const now = new Date();
        const start = new Date(now.getTime() - 10 * 60 * 1000);
        const startedInput = document.getElementById('bugReportStartedAt');
        const endedInput = document.getElementById('bugReportEndedAt');
        if (startedInput && !startedInput.value) startedInput.value = toLocalInput(start);
        if (endedInput && !endedInput.value) endedInput.value = toLocalInput(now);

        const info = document.getElementById('bugReportCaptureInfo');
        if (info) {
            const requestId = window.__kisLastRequestId ? ` ID последнего запроса: ${window.__kisLastRequestId}.` : '';
            info.textContent = `страницу ${window.location.pathname}, браузер, разрешение экрана, время и последние ошибки JavaScript.${requestId}`;
        }

        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
        setTimeout(() => document.getElementById('bugReportTitleInput')?.focus(), 30);
    }

    function closeModal() {
        const modal = document.getElementById('bugReportModal');
        if (!modal) return;
        modal.classList.remove('active');
        const otherOpen = document.querySelectorAll('.admin-modal.active').length > 0;
        document.body.style.overflow = otherOpen ? 'hidden' : '';
    }

    function showToast(message, type) {
        document.querySelectorAll('.bug-report-toast').forEach(item => item.remove());
        const icons = {
            success: '/materials/icons8-успех-96.png',
            error: '/materials/icons8-ошибка-96.png',
            info: '/materials/icons8-информация-96.png'
        };
        const normalized = type === 'success' || type === 'error' ? type : 'info';
        const toast = document.createElement('div');
        toast.className = `toast-notification bug-report-toast ${normalized}`;
        toast.setAttribute('role', normalized === 'error' ? 'alert' : 'status');
        toast.innerHTML = `<span class="toast-icon-container ${normalized}"><img src="${icons[normalized]}" class="toast-icon" alt=""></span><span class="toast-message"></span>`;
        toast.querySelector('.toast-message').textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 4000);
    }

    async function submitReport(event) {
        event.preventDefault();
        const title = document.getElementById('bugReportTitleInput').value.trim();
        const description = document.getElementById('bugReportDescription').value.trim();
        const startedAt = document.getElementById('bugReportStartedAt').value;
        const endedAt = document.getElementById('bugReportEndedAt').value;

        if (title.length < 3) {
            showToast('Укажите заголовок репорта', 'error');
            return;
        }
        if (description.length < 3) {
            showToast('Опишите, что произошло', 'error');
            return;
        }
        if (startedAt && endedAt && new Date(endedAt) < new Date(startedAt)) {
            showToast('Конец периода не может быть раньше начала', 'error');
            return;
        }

        const submitBtn = document.getElementById('bugReportSubmitBtn');
        const oldLabel = submitBtn.textContent;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Отправка…';

        try {
            const response = await fetch('/api/bug-reports', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: JSON.stringify({
                    title,
                    description,
                    steps: document.getElementById('bugReportSteps').value.trim() || null,
                    expected_result: document.getElementById('bugReportExpected').value.trim() || null,
                    actual_result: document.getElementById('bugReportActual').value.trim() || null,
                    severity: document.getElementById('bugReportSeverity').value,
                    page_url: window.location.href,
                    bug_started_at: startedAt || null,
                    bug_ended_at: endedAt || null,
                    request_id: window.__kisLastRequestId || null,
                    environment: collectEnvironment()
                })
            });

            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(data.error || 'Не удалось отправить репорт');
            }

            document.getElementById('bugReportForm').reset();
            document.getElementById('bugReportStartedAt').value = '';
            document.getElementById('bugReportEndedAt').value = '';
            closeModal();
            showToast('Репорт отправлен. Спасибо!', 'success');
        } catch (error) {
            showToast(error.message || 'Не удалось отправить репорт', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = oldLabel;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', buildUi, { once: true });
    } else {
        buildUi();
    }
})();
