(() => {
  'use strict';

  const REFRESH_MS = 30000;
  const STORE_KEYS = { name: 'calendar.name', email: 'calendar.email', phone: 'calendar.phone' };

  const state = {
    isAdmin: false,
    events: [],
    types: [],
    comments: [],
    month: startOfMonth(new Date()),
    selected: ymd(new Date()),
    filter: 'All',
    detailId: null,
  };

  // ---------- DOM & date helpers ----------

  const $ = (sel) => document.querySelector(sel);

  // el('div', { class: 'x' }, 'text', childNode, [moreNodes]) — text is always inserted as text, never as HTML.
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

  function remember(key, value) {
    try {
      localStorage.setItem(STORE_KEYS[key], value);
    } catch {
      /* private browsing may block storage; that's fine */
    }
  }
  function recall(key) {
    try {
      return localStorage.getItem(STORE_KEYS[key]) || '';
    } catch {
      return '';
    }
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
    return state.filter === 'All' ? state.events : state.events.filter((e) => e.type === state.filter);
  }
  function eventsOn(date) {
    return visibleEvents().filter((e) => e.date === date);
  }

  // ---------- Loading & live updates ----------

  async function loadCalendar() {
    const data = await api('GET', '/api/calendar');
    state.events = data.events;
    state.types = data.types;
    state.comments = data.comments;
    state.isAdmin = data.isAdmin;
    document.body.classList.toggle('is-admin', state.isAdmin);
    renderAll();
    // Keep an open event dialog in step with the latest sign-ups.
    if ($('#detail-dialog').open) renderDetail();
    $('#sync-status').textContent = `Live · updated ${new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    })}`;
  }

  // Other people's changes appear automatically: refresh every 30 s and when the tab regains focus.
  let pollTimer = null;
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!document.hidden) refreshQuietly();
    }, REFRESH_MS);
  }
  async function refreshQuietly() {
    try {
      await loadCalendar();
    } catch {
      $('#sync-status').textContent = 'Offline – retrying';
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshQuietly();
  });

  // ---------- Rendering ----------

  function renderAll() {
    $('#admin-toggle').textContent = state.isAdmin ? 'Organizer sign out' : 'Organizer sign in';
    renderFilters();
    renderMonth();
    renderDay();
    renderUpcoming();
    renderComments();
  }

  function renderFilters() {
    const bar = $('#filters');
    bar.replaceChildren();
    for (const type of ['All', ...state.types]) {
      const count = type === 'All'
        ? state.events.length
        : state.events.filter((e) => e.type === type).length;
      bar.append(
        el(
          'button',
          {
            type: 'button',
            class: 'chip' + (state.filter === type ? ' active' : ''),
            'data-cat': type === 'All' ? null : type,
            'aria-pressed': String(state.filter === type),
          },
          type,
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
            el('span', { class: 'pill', 'data-cat': ev.type, title: ev.title }, ev.title),
          ),
          dayEvents.length > 3 ? el('span', { class: 'more' }, `+${dayEvents.length - 3} more`) : null,
        ),
      );
    }
  }

  function eventItem(ev, showDate) {
    const signed = ev.signups.length;
    return el(
      'li',
      { class: 'event', 'data-cat': ev.type },
      el(
        'button',
        { type: 'button', class: 'event-btn', 'data-id': ev.id },
        showDate
          ? el('span', { class: 'event-date' }, fromYmd(ev.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }))
          : null,
        el('span', { class: 'event-time' }, timeLabel(ev)),
        el('span', { class: 'event-title' }, ev.title),
        ev.location ? el('span', { class: 'event-meta' }, `📍 ${ev.location}`) : null,
        el('span', { class: 'event-meta' }, `${signed} signed up`),
        el('span', { class: 'event-tag' }, ev.type),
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

  function renderComments() {
    const list = $('#comments');
    list.replaceChildren();
    if (!state.comments.length) {
      list.append(el('li', { class: 'empty' }, 'No comments yet. Start the conversation.'));
      return;
    }
    for (const c of state.comments) {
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
            el('span', { class: 'comment-author' }, c.name),
            el('span', {}, posted),
          ),
          el('p', {}, c.text),
          state.isAdmin
            ? el('button', { type: 'button', class: 'comment-delete', 'data-comment-id': c.id }, 'Delete')
            : null,
        ),
      );
    }
  }

  // ---------- Month navigation, filters & selection ----------

  $('#filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.cat ?? 'All';
    renderAll();
  });

  $('#month-grid').addEventListener('click', (e) => {
    const cell = e.target.closest('.day');
    if (!cell) return;
    state.selected = cell.dataset.date;
    if (cell.classList.contains('muted')) state.month = startOfMonth(fromYmd(state.selected));
    renderAll();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.event-btn');
    if (btn) openDetail(btn.dataset.id);
  });

  $('#prev-month').addEventListener('click', () => {
    state.month = new Date(state.month.getFullYear(), state.month.getMonth() - 1, 1);
    renderAll();
  });
  $('#next-month').addEventListener('click', () => {
    state.month = new Date(state.month.getFullYear(), state.month.getMonth() + 1, 1);
    renderAll();
  });
  $('#today-btn').addEventListener('click', () => {
    const now = new Date();
    state.month = startOfMonth(now);
    state.selected = ymd(now);
    renderAll();
  });

  // ---------- Add an event ----------

  function openAddDialog() {
    $('#ev-name').value = recall('name');
    $('#ev-title').value = '';
    $('#ev-date').value = state.selected;
    $('#ev-type').replaceChildren(...state.types.map((t) => el('option', { value: t }, t)));
    $('#ev-type').value = 'Social';
    $('#ev-start').value = '';
    $('#ev-end').value = '';
    $('#ev-location').value = '';
    $('#ev-description').value = '';
    $('#ev-website').value = '';
    $('#ev-error').textContent = '';
    $('#add-dialog').showModal();
    $('#ev-title').focus();
  }

  $('#add-btn').addEventListener('click', openAddDialog);
  $('#ev-cancel').addEventListener('click', () => $('#add-dialog').close());

  $('#event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: $('#ev-name').value,
      title: $('#ev-title').value,
      type: $('#ev-type').value,
      date: $('#ev-date').value,
      startTime: $('#ev-start').value,
      endTime: $('#ev-end').value,
      location: $('#ev-location').value,
      description: $('#ev-description').value,
      website: $('#ev-website').value,
    };
    const save = $('#ev-save');
    save.disabled = true;
    $('#ev-error').textContent = '';
    try {
      await api('POST', '/api/events', payload);
      remember('name', payload.name.trim());
      $('#add-dialog').close();
      state.selected = payload.date;
      state.month = startOfMonth(fromYmd(payload.date));
      await loadCalendar();
    } catch (err) {
      $('#ev-error').textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  // ---------- Event details & sign-up ----------

  function openDetail(id) {
    state.detailId = id;
    $('#su-error').textContent = '';
    $('#su-thanks').textContent = '';
    $('#su-name').value = recall('name');
    $('#su-email').value = recall('email');
    $('#su-phone').value = recall('phone');
    $('#su-website').value = '';
    renderDetail();
    $('#detail-dialog').showModal();
  }

  function renderDetail() {
    const ev = state.events.find((e) => e.id === state.detailId);
    if (!ev) {
      $('#detail-dialog').close();
      refreshQuietly();
      return;
    }
    const type = $('#detail-type');
    type.textContent = ev.type;
    type.dataset.cat = ev.type;
    $('#detail-title').textContent = ev.title;
    $('#detail-meta').textContent = [fmtLong(ev.date), timeLabel(ev), ev.location && `📍 ${ev.location}`]
      .filter(Boolean)
      .join(' · ');
    $('#detail-by').textContent = `Added by ${ev.createdBy}`;
    $('#detail-desc').textContent = ev.description || '';
    $('#detail-count-heading').textContent = `Who's signing up (${ev.signups.length})`;
    $('#detail-delete').hidden = !state.isAdmin;

    const list = $('#detail-signups');
    list.replaceChildren();
    if (!ev.signups.length) {
      list.append(el('li', { class: 'empty' }, 'No one has signed up yet. Be the first!'));
    }
    for (const s of ev.signups) {
      const contact = [s.email, s.phone].filter(Boolean).join(' · ');
      list.append(
        el(
          'li',
          { class: 'signup' },
          el('span', { class: 'signup-name' }, s.name),
          state.isAdmin ? el('span', { class: 'signup-contact' }, contact || 'no contact given') : null,
          state.isAdmin
            ? el('button', { type: 'button', class: 'comment-delete', 'data-signup-id': s.id }, 'Remove')
            : null,
        ),
      );
    }
  }

  $('#detail-close').addEventListener('click', () => $('#detail-dialog').close());

  $('#signup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#su-name').value.trim();
    const email = $('#su-email').value.trim();
    const phone = $('#su-phone').value.trim();
    const submit = $('#su-submit');
    submit.disabled = true;
    $('#su-error').textContent = '';
    $('#su-thanks').textContent = '';
    try {
      await api('POST', `/api/events/${state.detailId}/signups`, {
        name,
        email,
        phone,
        website: $('#su-website').value,
      });
      remember('name', name);
      remember('email', email);
      remember('phone', phone);
      $('#su-thanks').textContent = `Thank you, ${name}! You're on the list.`;
      await loadCalendar();
    } catch (err) {
      $('#su-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  $('#detail-signups').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-signup-id]');
    if (!btn || !confirm('Remove this sign-up?')) return;
    try {
      await api('DELETE', `/api/events/${state.detailId}/signups/${btn.dataset.signupId}`);
      await loadCalendar();
    } catch (err) {
      $('#su-error').textContent = err.message;
    }
  });

  $('#detail-delete').addEventListener('click', async () => {
    if (!confirm('Delete this event and its sign-up list for everyone? This cannot be undone.')) return;
    try {
      await api('DELETE', `/api/events/${state.detailId}`);
      $('#detail-dialog').close();
      await loadCalendar();
    } catch (err) {
      $('#su-error').textContent = err.message;
    }
  });

  // ---------- Comments ----------

  $('#comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#cm-name').value.trim();
    const submit = $('#comment-submit');
    submit.disabled = true;
    $('#comment-error').textContent = '';
    try {
      await api('POST', '/api/comments', {
        name,
        text: $('#cm-text').value,
        website: $('#cm-website').value,
      });
      remember('name', name);
      $('#cm-text').value = '';
      await loadCalendar();
    } catch (err) {
      $('#comment-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  $('#cm-name').value = recall('name');

  $('#comments').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-comment-id]');
    if (!btn || !confirm('Delete this comment?')) return;
    try {
      await api('DELETE', `/api/comments/${btn.dataset.commentId}`);
      await loadCalendar();
    } catch (err) {
      $('#comment-error').textContent = err.message;
    }
  });

  // ---------- Organizer sign-in / sign-out ----------

  $('#admin-toggle').addEventListener('click', async () => {
    if (!state.isAdmin) {
      $('#admin-error').textContent = '';
      $('#admin-password').value = '';
      $('#admin-dialog').showModal();
      $('#admin-password').focus();
      return;
    }
    try {
      await api('POST', '/api/admin/logout');
    } finally {
      await loadCalendar();
    }
  });

  $('#admin-cancel').addEventListener('click', () => $('#admin-dialog').close());

  $('#admin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = $('#admin-submit');
    submit.disabled = true;
    $('#admin-error').textContent = '';
    try {
      await api('POST', '/api/admin/login', { password: $('#admin-password').value });
      $('#admin-password').value = '';
      $('#admin-dialog').close();
      await loadCalendar();
    } catch (err) {
      $('#admin-error').textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  // ---------- Start ----------

  async function init() {
    try {
      await loadCalendar();
    } catch {
      $('#sync-status').textContent = 'Offline – retrying';
    }
    startPolling();
  }

  init();
})();
