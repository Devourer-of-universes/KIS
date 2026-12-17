/* Единые клиентские проверки дат и диапазонов («защита от дурака»). */
(function () {
    'use strict';

    function pad(value) {
        return String(value).padStart(2, '0');
    }

    function todayIso() {
        const now = new Date();
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    }

    function nowLocal() {
        const now = new Date();
        return `${todayIso()}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    }

    function isValidIsoDate(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
        const [year, month, day] = value.split('-').map(Number);
        const date = new Date(year, month - 1, day);
        return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    }

    /** Проверяет порядок дат. Возвращает true, если порядок корректный. */
    function checkDateOrder(startValue, endValue, startLabel = 'Дата начала', endLabel = 'Дата окончания') {
        if (!startValue || !endValue) return true;
        if (!isValidIsoDate(startValue) || !isValidIsoDate(endValue)) return false;
        return startValue <= endValue;
    }

    function showError(message) {
        const toast = document.getElementById('toast') || document.getElementById('toastContainer');
        if (typeof window.showToast === 'function') {
            window.showToast(message, 'error');
            return;
        }
        if (toast) {
            toast.textContent = message;
            toast.classList.add('show');
            setTimeout(() => toast.classList.remove('show'), 3000);
            return;
        }
        console.warn(message);
    }

    /** Возвращает true, если порядок дат корректен, иначе показывает тост. */
    function ensureDateOrder(startEl, endEl, startLabel, endLabel) {
        if (!startEl || !endEl) return true;
        const start = startEl.value;
        const end = endEl.value;
        if (!start || !end) return true;
        if (checkDateOrder(start, end)) return true;
        showError(`${startLabel || 'Дата начала'} не может быть позже: ${endLabel || 'дата окончания'}`);
        endEl.focus();
        return false;
    }

    function bindPair(startEl, endEl, startLabel, endLabel) {
        if (!startEl || !endEl) return;
        const sync = () => {
            if (startEl.value) endEl.min = startEl.value;
            if (endEl.value) startEl.max = endEl.value;
        };
        const validate = () => {
            if (!startEl.value || !endEl.value) return;
            if (!checkDateOrder(startEl.value, endEl.value)) {
                endEl.setCustomValidity(`${startLabel || 'Дата начала'} не может быть позже даты окончания`);
            } else {
                endEl.setCustomValidity('');
            }
        };
        startEl.addEventListener('change', () => { sync(); validate(); });
        endEl.addEventListener('change', () => { sync(); validate(); });
        sync();
    }

    function applyBounds() {
        const today = todayIso();
        ['userBirthDate', 'profileBirthdayInput'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.max = today;
        });
        const expires = document.getElementById('notifExpiresAt');
        if (expires) expires.min = nowLocal();

        ['reportsToDate', 'deptToDate'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.max = today;
        });

        bindPair(
            document.getElementById('taskStartDateFull'),
            document.getElementById('taskDueDateFull'),
            'Дата начала задачи', 'срок выполнения'
        );
        bindPair(
            document.getElementById('quickTaskStart'),
            document.getElementById('quickTaskDue'),
            'Дата начала задачи', 'срок выполнения'
        );
        bindPair(
            document.getElementById('reportsFromDate'),
            document.getElementById('reportsToDate'),
            'Дата начала периода', 'дата окончания периода'
        );
        bindPair(
            document.getElementById('deptFromDate'),
            document.getElementById('deptToDate'),
            'Дата начала периода', 'дата окончания периода'
        );

        document.querySelectorAll('[data-date-start]').forEach(startEl => {
            const endEl = document.getElementById(startEl.dataset.dateStart);
            if (endEl) bindPair(startEl, endEl);
        });
    }

    window.KISValidation = {
        todayIso,
        nowLocal,
        isValidIsoDate,
        checkDateOrder,
        ensureDateOrder,
        showError
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyBounds);
    } else {
        applyBounds();
    }
})();
