'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Throwaway data file and a known organizer password, so tests never touch real data.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-test-'));
process.env.DATA_FILE = path.join(dir, 'db.json');
process.env.ADMIN_PASSWORD = 'test-organizer-pass';

const { server } = require('../server');

let base;

before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));

after(() => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    resolve();
  });
}));

async function call(method, route, { body, cookie } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(base + route, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  const setCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, data, cookie: setCookie.split(';')[0] };
}

const validEvent = {
  name: 'Maria Gonzalez',
  title: 'Food Pantry Shift',
  type: 'Outreach',
  date: '2030-03-14',
  startTime: '09:00',
  endTime: '11:00',
  location: 'Community Hall',
  description: 'Bring gloves.',
};

let eventId;
let signupId;
let commentId;
let organizerCookie;

test('anyone can view the calendar without signing in', async () => {
  const res = await call('GET', '/api/calendar');
  assert.equal(res.status, 200);
  assert.equal(res.data.isAdmin, false);
  assert.deepEqual(res.data.events, []);
  assert.ok(res.data.types.includes('Outreach'));
});

test('anyone can add an event with their name, without an account', async () => {
  const res = await call('POST', '/api/events', { body: validEvent });
  assert.equal(res.status, 201);

  const cal = await call('GET', '/api/calendar');
  assert.equal(cal.data.events.length, 1);
  assert.equal(cal.data.events[0].createdBy, 'Maria Gonzalez');
  eventId = cal.data.events[0].id;
});

test('events need a name, a valid type and a valid date', async () => {
  const cases = [
    [{ ...validEvent, name: '' }, /name/i],
    [{ ...validEvent, type: 'Nonsense' }, /event type/i],
    [{ ...validEvent, date: '2030-02-30' }, /date/i],
    [{ ...validEvent, endTime: '08:00' }, /after the start/],
  ];
  for (const [body, pattern] of cases) {
    const res = await call('POST', '/api/events', { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.data.error, pattern);
  }
});

test('signing up needs a name; email and phone are optional but validated', async () => {
  const noName = await call('POST', `/api/events/${eventId}/signups`, { body: { name: ' ' } });
  assert.equal(noName.status, 400);

  const badEmail = await call('POST', `/api/events/${eventId}/signups`, {
    body: { name: 'Sam', email: 'not-an-email' },
  });
  assert.equal(badEmail.status, 400);

  const badPhone = await call('POST', `/api/events/${eventId}/signups`, {
    body: { name: 'Sam', phone: 'call me' },
  });
  assert.equal(badPhone.status, 400);

  const nameOnly = await call('POST', `/api/events/${eventId}/signups`, { body: { name: 'Pat' } });
  assert.equal(nameOnly.status, 201);
});

test('sign-ups show names publicly but keep contact details private', async () => {
  const withContact = await call('POST', `/api/events/${eventId}/signups`, {
    body: { name: 'Lee', email: 'lee@example.com', phone: '(555) 123-4567' },
  });
  assert.equal(withContact.status, 201);

  const pub = await call('GET', '/api/calendar');
  const signups = pub.data.events[0].signups;
  assert.equal(signups.length, 2);
  const lee = signups.find((s) => s.name === 'Lee');
  assert.equal(lee.email, undefined);
  assert.equal(lee.phone, undefined);
  signupId = lee.id;
});

test('the spam trap field blocks automated submissions', async () => {
  const event = await call('POST', '/api/events', { body: { ...validEvent, website: 'http://spam.example' } });
  assert.equal(event.status, 400);

  const signup = await call('POST', `/api/events/${eventId}/signups`, {
    body: { name: 'Bot', website: 'x' },
  });
  assert.equal(signup.status, 400);

  const comment = await call('POST', '/api/comments', { body: { name: 'Bot', text: 'hi', website: 'x' } });
  assert.equal(comment.status, 400);
});

test('anyone can post a comment; it appears in the sidebar list', async () => {
  const empty = await call('POST', '/api/comments', { body: { name: 'Ann', text: '   ' } });
  assert.equal(empty.status, 400);

  const posted = await call('POST', '/api/comments', {
    body: { name: 'Ann', text: 'Could we start a youth night in December?' },
  });
  assert.equal(posted.status, 201);

  const cal = await call('GET', '/api/calendar');
  assert.equal(cal.data.comments.length, 1);
  assert.equal(cal.data.comments[0].name, 'Ann');
  commentId = cal.data.comments[0].id;
});

test('visitors cannot remove anything', async () => {
  assert.equal((await call('DELETE', `/api/events/${eventId}`)).status, 403);
  assert.equal((await call('DELETE', `/api/events/${eventId}/signups/${signupId}`)).status, 403);
  assert.equal((await call('DELETE', `/api/comments/${commentId}`)).status, 403);
});

test('organizer sign-in rejects a wrong password and accepts the right one', async () => {
  const wrong = await call('POST', '/api/admin/login', { body: { password: 'guess' } });
  assert.equal(wrong.status, 401);

  const right = await call('POST', '/api/admin/login', { body: { password: 'test-organizer-pass' } });
  assert.equal(right.status, 200);
  assert.match(right.cookie, /^sid=/);
  organizerCookie = right.cookie;
});

test('organizers can see contact details', async () => {
  const cal = await call('GET', '/api/calendar', { cookie: organizerCookie });
  assert.equal(cal.data.isAdmin, true);
  const lee = cal.data.events[0].signups.find((s) => s.name === 'Lee');
  assert.equal(lee.email, 'lee@example.com');
  assert.equal(lee.phone, '(555) 123-4567');
});

test('organizers can remove a sign-up, a comment and an event', async () => {
  const sign = await call('DELETE', `/api/events/${eventId}/signups/${signupId}`, { cookie: organizerCookie });
  assert.equal(sign.status, 200);

  const com = await call('DELETE', `/api/comments/${commentId}`, { cookie: organizerCookie });
  assert.equal(com.status, 200);

  const ev = await call('DELETE', `/api/events/${eventId}`, { cookie: organizerCookie });
  assert.equal(ev.status, 200);

  const cal = await call('GET', '/api/calendar');
  assert.equal(cal.data.events.length, 0);
  assert.equal(cal.data.comments.length, 0);
});

test('signing out ends organizer access', async () => {
  await call('POST', '/api/admin/logout', { cookie: organizerCookie });
  const cal = await call('GET', '/api/calendar', { cookie: organizerCookie });
  assert.equal(cal.data.isAdmin, false);
});

test('static files are served and path traversal is blocked', async () => {
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Community Master Calendar/);

  const traversal = await fetch(`${base}/..%2Fserver.js`);
  assert.equal(traversal.status, 404);
});
