(() => {
  'use strict';

  const REFRESH_MS = 30000;

  const state = {
    user: null,
    events: [],
    categories: [],
    comments: [],
    month: startOfMonth(new Date()),
    selected: ymd(new Date()),
    filter: 'All',
    editingId: null,
    authMode: 'login',
  };

  // ---------- DOM & date helpers ----------

  const $ = (sel) => document.querySelector(sel);

  // el('div', { class: 'x' }, 'text', childNode, [moreNodes])  — text is always inserted as text, never HTML.
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === false || value == null) continue;
      if (key === 'class') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.flat().filter((c) => c != null && c !== false));
    return node;
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }
  function ymd(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function fromYmd(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function startOfMonth(d) {
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }
  function todayStr() {
    return ymd(new Date());
  }
  function fmtLong(s) {
    return fromYmd(s).toLocaleDateString(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }
  function fmtClock(t) {
    const [h, m] = t.split(':').map(Number);
    return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
  }
  function timeLabel(ev) {
    if (!ev.startTime) return 'All day';
    return fmtClock(ev.startTime) + (ev.endTime ? ` – ${fmtClock(ev.endTime)}` : '');
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
    }
    return data;
  }

  function visibleEvents() {
    return state.filter === 'All' ? state.events : state.events.filter((e) => e.category === state.filter);
  }
  function eventsOn(date) {
    return visibleEvents().filter((e) => e.date === date);
  }

  // ---------- Auth ----------

  function showAuth() {
    stopPolling();
    state.user = null;
    state.events = [];
    state.comments = [];
    $('#auth-view').hidden = false;
    $('#calendar-view').hidden = true;
    $('#user-bar').hidden = true;
  }

  function showApp() {
    $('#auth-view').hidden = true;
    $('#calendar-view').hidden = false;
    $('#user-bar').hidden = false;
    $('#user-name').textContent = `Signed in as ${state.user.name}`;
    startPolling();
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    const register = mode === 'register';
    $('#tab-login').classList.toggle('active', !register);
    $('#tab-login').setAttribute('aria-selected', String(!register));
    $('#tab-register').classList.toggle('active', register);
    $('#tab-register').setAttribute('aria-selected', String(register));
    $('#name-field').hidden = !register;
    $('#auth-name').required = register;
    $('#auth-password').autocomplete = register ? 'new-password' : 'current-password';
    $('#auth-submit').textContent = register ? 'Create account' : 'Sign in';
    $('#auth-error').textContent = '';
  }

  $('#tab-login').addEventListener('click', () => setAuthMode('login'));
  $('#tab-register').addEventListener('click', () => setAuthMode('register'));

  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const register = state.authMode === 'register';
    const payload = { email: $('#auth-email').value, password: $('#auth-password').value };
    if (register) payload.name = $('#auth-name').value;

    const submit = $('#auth-submit');
    submit.disabled = true;
    $('#auth-error').textContent = '';
    try {
      const { user } = await api('POST', register ? '/api/register' : '/api/login', payload);
      state.user = user;
      $('#auth-password').value = '';
      await loadEvents();
      showApp();
    } catch (err) {
      $('#auth-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  $('#logout-btn').addEventListener('click', async () => {
    try {
      await api('POST', '/api/logout');
    } finally {
      showAuth();
    }
  });

  // ---------- Data & live updates ----------

  async function loadEvents() {
    const data = await api('GET', '/api/events');
    state.events = data.events;
    state.categories = data.categories;
    state.comments = data.comments || [];
    render();
    $('#sync-status').textContent = `Live · updated ${new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    })}`;
  }

  // Other members' changes appear automatically: refresh every 30 s and when the tab regains focus.
  let pollTimer = null;
  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden) refreshQuietly();
    }, REFRESH_MS);
  }
  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  async function refreshQuietly() {
    if (!state.user) return;
    try {
      await loadEvents();
    } catch (err) {
      if (err.status === 401) showAuth();
      else $('#sync-status').textContent = 'Offline – retrying';
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshQuietly();
  });

  // ---------- Rendering ----------

  function render() {
    renderFilters();
    renderMonth();
    renderDay();
    renderUpcoming();
    renderComments();
  }

  function renderComments() {
    const list = $('#comments');
    list.replaceChildren();
    if (!state.comments.length) {
      list.append(el('li', { class: 'empty' }, 'No comments yet. Start the conversation.'));
      return;
    }
    for (const c of state.comments) {
      const mine = c.authorId === state.user?.id;
      const posted = new Date(c.createdAt).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
      list.append(
        el(
          'li',
          { class: 'comment' },
          el('div', { class: 'comment-head' },
            el('span', { class: 'comment-author' }, c.authorName),
            el('span', {}, posted),
          ),
          el('p', {}, c.text),
          mine ? el('button', { type: 'button', class: 'comment-delete', 'data-id': c.id }, 'Delete') : null,
        ),
      );
    }
  }

  function renderFilters() {
    const bar = $('#filters');
    bar.replaceChildren();
    for (const cat of ['All', ...state.categories]) {
      const count = cat === 'All'
        ? state.events.length
        : state.events.filter((e) => e.category === cat).length;
      bar.append(
        el(
          'button',
          {
            type: 'button',
            class: 'chip' + (state.filter === cat ? ' active' : ''),
            'data-cat': cat === 'All' ? null : cat,
            'aria-pressed': String(state.filter === cat),
          },
          cat,
          el('span', { class: 'count' }, count),
        ),
      );
    }
  }

  function renderMonth() {
    const month = state.month;
    $('#month-label').textContent = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

    const grid = $('#month-grid');
    grid.replaceChildren();
    for (let i = 0; i < 7; i++) {
      // 7 Jan 2024 was a Sunday.
      const dow = new Date(2024, 0, 7 + i).toLocaleDateString(undefined, { weekday: 'short' });
      grid.append(el('div', { class: 'dow' }, dow));
    }

    const first = startOfMonth(month);
    const gridStart = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
    const today = todayStr();

    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const key = ymd(d);
      const dayEvents = eventsOn(key);
      const classes = ['day'];
      if (d.getMonth() !== month.getMonth()) classes.push('muted');
      if (key === today) classes.push('today');
      if (key === state.selected) classes.push('selected');

      grid.append(
        el(
          'button',
          {
            type: 'button',
            class: classes.join(' '),
            'data-date': key,
            'aria-label': `${fmtLong(key)}, ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`,
          },
          el('span', { class: 'num' }, d.getDate()),
          dayEvents.slice(0, 3).map((ev) =>
            el('span', { class: 'pill', 'data-cat': ev.category, title: ev.title }, ev.title),
          ),
          dayEvents.length > 3 ? el('span', { class: 'more' }, `+${dayEvents.length - 3} more`) : null,
        ),
      );
    }
  }

  function eventItem(ev, showDate) {
    return el(
      'li',
      { class: 'event', 'data-cat': ev.category },
      el(
        'button',
        { type: 'button', class: 'event-btn', 'data-id': ev.id },
        showDate
          ? el('span', { class: 'event-date' }, fromYmd(ev.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }))
          : null,
        el('span', { class: 'event-time' }, timeLabel(ev)),
        el('span', { class: 'event-title' }, ev.title),
        ev.location ? el('span', { class: 'event-meta' }, `📍 ${ev.location}`) : null,
        el('span', { class: 'event-tag' }, ev.category),
      ),
    );
  }

  function renderDay() {
    $('#day-heading').textContent = fmtLong(state.selected);
    const list = $('#day-events');
    list.replaceChildren();
    const items = eventsOn(state.selected);
    if (!items.length) {
      list.append(el('li', { class: 'empty' }, 'Nothing scheduled yet. Add something for this day.'));
    }
    items.forEach((ev) => list.append(eventItem(ev, false)));
  }

  function renderUpcoming() {
    const list = $('#upcoming');
    list.replaceChildren();
    const today = todayStr();
    const items = visibleEvents().filter((e) => e.date >= today).slice(0, 12);
    if (!items.length) {
      list.append(el('li', { class: 'empty' }, 'No upcoming events.'));
    }
    items.forEach((ev) => list.append(eventItem(ev, true)));
  }

  // ---------- Filters, navigation, selection ----------

  $('#filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.cat ?? 'All';
    render();
  });

  $('#month-grid').addEventListener('click', (e) => {
    const cell = e.target.closest('.day');
    if (!cell) return;
    state.selected = cell.dataset.date;
    if (cell.classList.contains('muted')) state.month = startOfMonth(fromYmd(state.selected));
    render();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.event-btn');
    if (btn) openEditDialog(btn.dataset.id);
  });

  $('#prev-month').addEventListener('click', () => {
    state.month = new Date(state.month.getFullYear(), state.month.getMonth() - 1, 1);
    render();
  });
  $('#next-month').addEventListener('click', () => {
    state.month = new Date(state.month.getFullYear(), state.month.getMonth() + 1, 1);
    render();
  });
  $('#today-btn').addEventListener('click', () => {
    const now = new Date();
    state.month = startOfMonth(now);
    state.selected = ymd(now);
    render();
  });

  // ---------- Event dialog ----------

  function fillCategorySelect(selected) {
    const select = $('#ev-category');
    select.replaceChildren(...state.categories.map((c) => el('option', { value: c }, c)));
    select.value = selected;
  }

  function openDialog(ev) {
    state.editingId = ev ? ev.id : null;
    $('#dialog-title').textContent = ev ? 'Edit event' : 'New event';
    $('#ev-meta').textContent = ev
      ? `Last updated by ${ev.updatedByName} · ${new Date(ev.updatedAt).toLocaleString()}`
      : 'Visible to every member of the calendar.';
    $('#ev-title').value = ev?.title || '';
    $('#ev-date').value = ev?.date || state.selected;
    $('#ev-start').value = ev?.startTime || '';
    $('#ev-end').value = ev?.endTime || '';
    $('#ev-location').value = ev?.location || '';
    $('#ev-description').value = ev?.description || '';
    fillCategorySelect(ev?.category || 'Ministry');
    $('#ev-error').textContent = '';
    $('#ev-delete').hidden = !ev;
    $('#event-dialog').showModal();
    $('#ev-title').focus();
  }

  function openEditDialog(id) {
    const ev = state.events.find((e) => e.id === id);
    if (!ev) {
      $('#sync-status').textContent = 'That event was removed. Refreshing…';
      refreshQuietly();
      return;
    }
    openDialog(ev);
  }

  $('#add-btn').addEventListener('click', () => openDialog(null));
  $('#ev-cancel').addEventListener('click', () => $('#event-dialog').close());

  $('#event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      title: $('#ev-title').value,
      date: $('#ev-date').value,
      startTime: $('#ev-start').value,
      endTime: $('#ev-end').value,
      category: $('#ev-category').value,
      location: $('#ev-location').value,
      description: $('#ev-description').value,
    };

    const save = $('#ev-save');
    save.disabled = true;
    $('#ev-error').textContent = '';
    try {
      if (state.editingId) await api('PUT', `/api/events/${state.editingId}`, payload);
      else await api('POST', '/api/events', payload);

      $('#event-dialog').close();
      state.selected = payload.date;
      state.month = startOfMonth(fromYmd(payload.date));
      await loadEvents();
    } catch (err) {
      $('#ev-error').textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  $('#ev-delete').addEventListener('click', async () => {
    if (!state.editingId) return;
    if (!confirm('Delete this event for everyone? This cannot be undone.')) return;
    try {
      await api('DELETE', `/api/events/${state.editingId}`);
      $('#event-dialog').close();
      await loadEvents();
    } catch (err) {
      $('#ev-error').textContent = err.message;
    }
  });

  // ---------- Community comments ----------

  $('#comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#comment-input');
    const submit = $('#comment-submit');
    submit.disabled = true;
    $('#comment-error').textContent = '';
    try {
      await api('POST', '/api/comments', { text: input.value });
      input.value = '';
      await loadEvents();
    } catch (err) {
      $('#comment-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  $('#comments').addEventListener('click', async (e) => {
    const btn = e.target.closest('.comment-delete');
    if (!btn || !confirm('Delete your comment?')) return;
    try {
      await api('DELETE', `/api/comments/${btn.dataset.id}`);
      await loadEvents();
    } catch (err) {
      $('#comment-error').textContent = err.message;
    }
  });

  // ---------- Start ----------

  async function init() {
    setAuthMode('login');
    try {
      const { user } = await api('GET', '/api/me');
      state.user = user;
      await loadEvents();
      showApp();
    } catch {
      showAuth();
      $('#auth-view').hidden = false;
    }
  }

  init();
})();
