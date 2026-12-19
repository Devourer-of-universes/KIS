// =====================================================
// Расширенный поиск по таблицам (задачи / документы)
// Строка фильтров над таблицей: мультивыбор по каждой колонке
// =====================================================
(function () {
  const state = {}; // key -> { open, selected: {field:Set}, options: {field:[{value,label}]}, config }

  const TASK_CONFIGS = {
    recentTasks: {
      type: 'tasks',
      mode: 'recent',
      rowId: 'recentTasksAdvRow',
      btnId: 'recentTasksAdvBtn',
      cols: [
        { field: 'id', label: 'ID', get: t => String(t.id ?? '') },
        { field: 'title', label: 'Название', get: t => (t.title || '').trim() || '—' },
        { field: 'priority', label: 'Приоритет', get: t => taskPriorityLabel(t.priority) },
        { field: 'assignee', label: 'Исполнитель', get: t => taskPerson(t.assignee_surname, t.assignee_name) },
        { field: 'creator', label: 'Постановщик', get: t => taskPerson(t.creator_surname, t.creator_name) },
        { field: 'start_date', label: 'Дата начала', get: t => fmtDate(t.start_date) },
        { field: 'due_date', label: 'Дата окончания', get: t => fmtDate(t.due_date) },
        { field: 'status', label: 'Статус', get: t => taskStatusLabelForTask(t) }
      ]
    },
    activeTasks: {
      type: 'tasks',
      mode: 'active',
      rowId: 'activeTasksAdvRow',
      btnId: 'activeTasksAdvBtn',
      cols: [
        { field: 'id', label: 'ID', get: t => String(t.id ?? '') },
        { field: 'title', label: 'Название', get: t => (t.title || '').trim() || '—' },
        { field: 'priority', label: 'Приоритет', get: t => taskPriorityLabel(t.priority) },
        { field: 'assignee', label: 'Исполнитель', get: t => taskPerson(t.assignee_surname, t.assignee_name) },
        { field: 'creator', label: 'Постановщик', get: t => taskPerson(t.creator_surname, t.creator_name) },
        { field: 'start_date', label: 'Дата начала', get: t => fmtDate(t.start_date) },
        { field: 'due_date', label: 'Дата окончания', get: t => fmtDate(t.due_date) },
        { field: 'status', label: 'Статус', get: t => taskStatusLabelForTask(t) },
        { field: 'progress', label: 'Прогресс', get: t => String(Math.round(Number(t.progress) || 0)) + '%' }
      ]
    },
    archivedTasks: {
      type: 'tasks',
      mode: 'archived',
      rowId: 'archivedTasksAdvRow',
      btnId: 'archivedTasksAdvBtn',
      cols: [
        { field: 'id', label: 'ID', get: t => String(t.id ?? '') },
        { field: 'title', label: 'Название', get: t => (t.title || '').trim() || '—' },
        { field: 'priority', label: 'Приоритет', get: t => taskPriorityLabel(t.priority) },
        { field: 'assignee', label: 'Исполнитель', get: t => taskPerson(t.assignee_surname, t.assignee_name) },
        { field: 'creator', label: 'Постановщик', get: t => taskPerson(t.creator_surname, t.creator_name) },
        { field: 'completed_at', label: 'Дата выполнения', get: t => fmtDate(t.completed_at) },
        { field: 'status', label: 'Статус', get: t => taskStatusLabelForTask(t) }
      ]
    },
    recentDocs: {
      type: 'docs',
      mode: 'recent',
      rowId: 'recentDocsAdvRow',
      btnId: 'recentDocsAdvBtn',
      cols: [
        { field: 'reg_number', label: 'Номер', get: d => d.reg_number || ('#' + d.id) },
        { field: 'title', label: 'Название', get: d => (d.title || '').trim() || 'Без названия' },
        { field: 'document_type_name', label: 'Тип', get: d => d.document_type_name || '—' },
        { field: 'status', label: 'Статус', get: d => docStatusLabel(d.status) },
        { field: 'created_at', label: 'Создан', get: d => fmtDate(d.created_at) },
        { field: 'updated_at', label: 'Обновлён', get: d => fmtDate(d.updated_at) }
      ]
    },
    atWorkDocs: {
      type: 'docs',
      mode: 'at-work',
      rowId: 'atWorkDocsAdvRow',
      btnId: 'atWorkDocsAdvBtn',
      cols: [
        { field: 'reg_number', label: 'Номер', get: d => d.reg_number || ('#' + d.id) },
        { field: 'title', label: 'Название', get: d => (d.title || '').trim() || 'Без названия' },
        { field: 'document_type_name', label: 'Тип', get: d => d.document_type_name || '—' },
        { field: 'status', label: 'Статус', get: d => docStatusLabel(d.status) },
        { field: 'created_at', label: 'Создан', get: d => fmtDate(d.created_at) },
        { field: 'updated_at', label: 'Обновлён', get: d => fmtDate(d.updated_at) }
      ]
    },
    archiveDocs: {
      type: 'docs',
      mode: 'archive',
      rowId: 'archiveDocsAdvRow',
      btnId: 'archiveDocsAdvBtn',
      cols: [
        { field: 'reg_number', label: 'Номер', get: d => d.reg_number || ('#' + d.id) },
        { field: 'title', label: 'Название', get: d => (d.title || '').trim() || 'Без названия' },
        { field: 'document_type_name', label: 'Тип', get: d => d.document_type_name || '—' },
        { field: 'status', label: 'Статус', get: d => docStatusLabel(d.status) },
        { field: 'created_at', label: 'Создан', get: d => fmtDate(d.created_at) },
        { field: 'updated_at', label: 'Обновлён', get: d => fmtDate(d.updated_at) }
      ]
    }
  };

  function fmtDate(v) {
    if (!v) return '—';
    const d = new Date(v);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('ru-RU');
  }
  function taskPerson(surname, name) {
    const v = [surname, name].filter(Boolean).join(' ').trim();
    return v || '—';
  }
  function taskPriorityLabel(p) {
    return ({ critical: 'Критический', high: 'Высокий', medium: 'Средний', low: 'Низкий' })[p] || 'Средний';
  }
  function taskStatusLabel(s) {
    return ({ pending: 'Ожидает', in_progress: 'В работе', completed: 'Выполнена', cancelled: 'Отменена' })[s] || (s || '—');
  }

  function isTaskOverdue(item) {
    if (!item || item.status === 'completed' || item.status === 'cancelled' || !item.due_date) return false;
    const due = new Date(item.due_date);
    if (!Number.isFinite(due.getTime())) return false;
    const startOfToday = new Date(); startOfToday.setHours(0,0,0,0);
    return due < startOfToday;
  }

  function isTaskDueToday(item) {
    if (!item || item.status === 'completed' || item.status === 'cancelled' || !item.due_date) return false;
    const due = new Date(item.due_date);
    if (!Number.isFinite(due.getTime())) return false;
    const start = new Date(); start.setHours(0,0,0,0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return due >= start && due < end;
  }

  function taskStatusLabelForTask(task) {
    // В фильтре показываем реальный статус; "Просрочена"/"Срок сегодня" — виртуальные опции.
    return taskStatusLabel(task && task.status);
  }
  function docStatusLabel(s) {
    return ({ draft:'Черновик', on_approval:'На согласовании', revision:'На доработке', approved:'Согласован', signed:'Подписан', registered:'Зарегистрирован', archived:'В архиве', cancelled:'Отменён' })[s] || (s || '—');
  }

  function ensure(key) {
    if (!state[key]) {
      const config = TASK_CONFIGS[key];
      state[key] = { open: false, selected: {}, options: {}, config };
      if (config) config.cols.forEach(c => { state[key].selected[c.field] = new Set(); state[key].options[c.field] = []; });
    }
    return state[key];
  }

  function getSourceItems(key) {
    const st = ensure(key);
    const cfg = st.config;
    if (!cfg) return [];
    if (cfg.type === 'tasks') {
      const td = window.tableData && window.tableData[cfg.mode];
      if (!td) return [];
      return Array.isArray(td.originalTasks) && td.originalTasks.length ? td.originalTasks : (td.tasks || []);
    }
    if (cfg.type === 'docs') {
      const dd = window.documentsByMode && window.documentsByMode[cfg.mode];
      if (!dd) return [];
      return Array.isArray(dd.original) && dd.original.length ? dd.original : (dd.list || []);
    }
    return [];
  }

  function rebuildOptions(key) {
    const st = ensure(key);
    const cfg = st.config;
    const items = getSourceItems(key);
    cfg.cols.forEach(col => {
      const map = new Map();
      items.forEach(item => {
        const label = String(col.get(item) ?? '—');
        const value = label;
        if (!map.has(value)) map.set(value, label);
      });
      // Производные статусы задач: хранятся только в фильтре, не в БД
      if (cfg.type === 'tasks' && col.field === 'status') {
        ['Ожидает', 'В работе', 'Просрочена', 'Срок сегодня', 'Выполнена', 'Отменена'].forEach(label => {
          if (!map.has(label)) map.set(label, label);
        });
      }
      const opts = Array.from(map.entries()).map(([value, label]) => ({ value, label }))
        .sort((a,b)=>a.label.localeCompare(b.label,'ru',{numeric:true,sensitivity:'base'}));
      st.options[col.field] = opts;
      const sel = st.selected[col.field];
      if (sel && sel.size) {
        Array.from(sel).forEach(v => { if (!map.has(v)) sel.delete(v); });
      }
    });
  }

  function isActive(key) {
    const st = ensure(key);
    return Object.values(st.selected).some(set => set && set.size > 0);
  }

  function matches(key, item) {
    const st = ensure(key);
    const cfg = st.config;
    for (const col of cfg.cols) {
      const sel = st.selected[col.field];
      if (sel && sel.size > 0) {
        if (cfg.type === 'tasks' && col.field === 'status') {
          const val = String(col.get(item) ?? '—');
          let ok = sel.has(val);
          if (!ok && sel.has('Просрочена') && isTaskOverdue(item)) ok = true;
          if (!ok && sel.has('Срок сегодня') && isTaskDueToday(item)) ok = true;
          if (!ok) return false;
          continue;
        }
        const val = String(col.get(item) ?? '—');
        if (!sel.has(val)) return false;
      }
    }
    return true;
  }

  function renderRow(key) {
    const st = ensure(key);
    const cfg = st.config;
    const row = document.getElementById(cfg.rowId);
    if (!row) return;
    row.style.display = st.open ? 'table-row' : 'none';
    if (!st.open) return;
    rebuildOptions(key);
    const cells = row.querySelectorAll('th[data-adv-field]');
    cells.forEach(cell => {
      const field = cell.getAttribute('data-adv-field');
      const col = cfg.cols.find(c => c.field === field);
      if (!col) return;
      cell.innerHTML = buildDropdownHtml(key, field, col.label);
    });
  }

  function buildDropdownHtml(key, field, label) {
    const st = ensure(key);
    const options = st.options[field] || [];
    const selected = st.selected[field] || new Set();
    const count = selected.size;
    const btnLabel = count ? ('Выбрано: ' + count) : 'Все';
    const safeKey = esc(key);
    const safeField = esc(field);
    const optsHtml = options.length ? options.map(o => {
      const checked = selected.has(o.value) ? 'checked' : '';
      return '<label class="adv-filter-option">' +
        '<input type="checkbox" ' + checked + ' onchange="window.__advFilterToggleOption(\''+safeKey+'\',\''+safeField+'\',this.value,this.checked)" value="'+escAttr(o.value)+'">' +
        '<span>' + escHtml(o.label) + '</span>' +
      '</label>';
    }).join('') : '<div class="adv-filter-empty">Нет значений</div>';
    return '<div class="adv-filter">' +
      '<button type="button" class="adv-filter-btn' + (count ? ' has-value' : '') + '" onclick="window.__advFilterToggleDropdown(event,\''+safeKey+'\',\''+safeField+'\')" aria-haspopup="listbox" aria-expanded="false">' +
        '<span class="adv-filter-btn-label">' + escHtml(btnLabel) + '</span>' +
        '<span class="adv-filter-caret">▾</span>' +
      '</button>' +
      '<div class="adv-filter-dropdown" id="adv-dd-' + safeKey + '-' + safeField + '" style="display:none">' +
        '<div class="adv-filter-dropdown-head">' +
          '<span class="adv-filter-dropdown-title">' + escHtml(label) + '</span>' +
          '<button type="button" class="adv-filter-clear-btn" onclick="window.__advFilterClear(\''+safeKey+'\',\''+safeField+'\')">Сбросить</button>' +
        '</div>' +
        '<div class="adv-filter-options">' + optsHtml + '</div>' +
      '</div>' +
    '</div>';
  }

  function esc(s){ return String(s).replace(/\\/g,'\\\\').replace(/'/g, "\\'"); }
  function escHtml(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function escAttr(s){ return escHtml(s).replace(/"/g,'&quot;'); }

  function closeAllDropdowns(exceptId) {
    document.querySelectorAll('.adv-filter-dropdown').forEach(dd => {
      if (exceptId && dd.id === exceptId) return;
      dd.style.display = 'none';
      dd.dataset.open = '0';
      const btn = dd.parentElement && dd.parentElement.querySelector('.adv-filter-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }

  function positionDropdown(dd, btn) {
    const r = btn.getBoundingClientRect();
    const margin = 6;
    const desiredW = Math.max(220, Math.min(320, r.width + 80));
    let left = r.left;
    if (left + desiredW > window.innerWidth - 8) left = Math.max(8, window.innerWidth - desiredW - 8);
    const top = r.bottom + margin;
    const maxH = Math.min(320, window.innerHeight - top - 8);
    dd.style.position = 'fixed';
    dd.style.top = top + 'px';
    dd.style.left = left + 'px';
    dd.style.minWidth = Math.max(r.width, 220) + 'px';
    dd.style.maxWidth = desiredW + 'px';
    dd.style.maxHeight = Math.max(160, maxH) + 'px';
  }

  function getOpenDropdown() {
    return document.querySelector('.adv-filter-dropdown[data-open="1"]');
  }

  function repositionOpenDropdown() {
    const dd = getOpenDropdown();
    if (!dd) return;
    const btn = dd.parentElement && dd.parentElement.querySelector('.adv-filter-btn');
    if (btn) positionDropdown(dd, btn);
  }

  window.__advFilterToggleDropdown = function(event, key, field) {
    event.preventDefault();
    event.stopPropagation();
    const id = 'adv-dd-' + key + '-' + field;
    const dd = document.getElementById(id);
    if (!dd) return;
    const btn = dd.parentElement && dd.parentElement.querySelector('.adv-filter-btn');
    const willOpen = dd.style.display === 'none';
    closeAllDropdowns(willOpen ? id : null);
    dd.style.display = willOpen ? 'block' : 'none';
    dd.dataset.open = willOpen ? '1' : '0';
    if (willOpen && btn) positionDropdown(dd, btn);
    if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  };

  window.__advFilterToggleOption = function(key, field, value, checked) {
    const st = ensure(key);
    const sel = st.selected[field] || (st.selected[field] = new Set());
    if (checked) sel.add(value); else sel.delete(value);
    const dd = document.getElementById('adv-dd-' + key + '-' + field);
    const wrap = dd && dd.parentElement;
    const btn = wrap && wrap.querySelector('.adv-filter-btn-label');
    const btnEl = wrap && wrap.querySelector('.adv-filter-btn');
    if (btn) btn.textContent = sel.size ? ('Выбрано: ' + sel.size) : 'Все';
    if (btnEl) btnEl.classList.toggle('has-value', sel.size > 0);
    apply(key);
  };

  window.__advFilterClear = function(key, field) {
    const st = ensure(key);
    const sel = st.selected[field];
    if (sel) sel.clear();
    renderRow(key);
    apply(key);
  };

  function apply(key) {
    const st = ensure(key);
    const cfg = st.config;
    if (cfg.type === 'tasks') {
      if (typeof window.applyFiltersAndRender === 'function') window.applyFiltersAndRender(cfg.mode);
    } else if (cfg.type === 'docs') {
      if (typeof window.renderDocuments === 'function') window.renderDocuments(cfg.mode);
    }
  }

  window.toggleAdvancedSearch = function(key) {
    const st = ensure(key);
    st.open = !st.open;
    const btn = document.getElementById(st.config.btnId);
    if (btn) {
      btn.setAttribute('aria-expanded', st.open ? 'true' : 'false');
      btn.classList.toggle('active', st.open);
    }
    renderRow(key);
  };

  window.advancedSearchMatches = function(key, item) {
    const st = state[key];
    if (!st) return true;
    if (!isActive(key)) return true;
    return matches(key, item);
  };

  window.advancedSearchSetFilter = function(key, field, values, opts) {
    const st = ensure(key);
    if (!st || !st.config) return;
    rebuildOptions(key);
    const col = st.config.cols.find(c => c.field === field);
    if (!col) return;
    const sel = st.selected[field];
    if (!sel) return;
    sel.clear();
    (Array.isArray(values) ? values : [values]).forEach(v => { if (v != null && v !== '') sel.add(String(v)); });
    if (opts && opts.open) {
      st.open = true;
      const btn = document.getElementById(st.config.btnId);
      if (btn) { btn.setAttribute('aria-expanded', 'true'); btn.classList.toggle('active', true); }
      renderRow(key);
    } else if (st.open) {
      renderRow(key);
    }
    apply(key);
  };

  window.advancedSearchClear = function(key) {
    const st = ensure(key);
    Object.keys(st.selected || {}).forEach(f => { if (st.selected[f]) st.selected[f].clear(); });
    if (st.open) renderRow(key);
    apply(key);
  };

  window.advancedSearchRefresh = function(key) {
    const st = state[key];
    if (!st || !st.open) return;
    const row = document.getElementById(st.config.rowId);
    if (!row || row.style.display === 'none') return;
    rebuildOptions(key);
    renderRow(key);
  };

  document.addEventListener('click', function (e) {
    if (e.target.closest('.adv-filter')) return;
    closeAllDropdowns(null);
  });

  window.addEventListener('resize', function(){ repositionOpenDropdown(); });
  window.addEventListener('scroll', function(e){
    if (e.target && e.target.closest && e.target.closest('.adv-filter-dropdown')) return;
    repositionOpenDropdown();
  }, true);
})();
