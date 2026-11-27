'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Use a throwaway data file so tests never touch real data.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parish-calendar-test-'));
process.env.DATA_FILE = path.join(dir, 'db.json');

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
  return { status: res.status, data, cookie: setCookie.split(';')[0], setCookie };
}

const validEvent = {
  title: 'Rosary Group',
  date: '2030-03-14',
  startTime: '19:00',
  endTime: '20:00',
  category: 'Prayer',
  location: 'Chapel',
  description: 'Bring your own beads.',
};

let aliceCookie;
let bobCookie;
let eventId;
let commentId;

test('registering creates an account and signs the user in', async () => {
  const res = await call('POST', '/api/register', {
    body: { name: 'Alice Example', email: 'Alice@Example.com', password: 'correct-horse' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.email, 'alice@example.com');
  assert.match(res.setCookie, /HttpOnly/);
  aliceCookie = res.cookie;
});

test('registering the same email twice is rejected', async () => {
  const res = await call('POST', '/api/register', {
    body: { name: 'Other', email: 'alice@example.com', password: 'another-password' },
  });
  assert.equal(res.status, 409);
});

test('registration validates name, email and password', async () => {
  const noName = await call('POST', '/api/register', {
    body: { name: '  ', email: 'x@example.com', password: 'long-enough' },
  });
  assert.equal(noName.status, 400);

  const badEmail = await call('POST', '/api/register', {
    body: { name: 'X', email: 'not-an-email', password: 'long-enough' },
  });
  assert.equal(badEmail.status, 400);

  const shortPw = await call('POST', '/api/register', {
    body: { name: 'X', email: 'x@example.com', password: 'short' },
  });
  assert.equal(shortPw.status, 400);
});

test('signing in with the wrong password fails and the right one works', async () => {
  const wrong = await call('POST', '/api/login', {
    body: { email: 'alice@example.com', password: 'wrong-password' },
  });
  assert.equal(wrong.status, 401);

  const right = await call('POST', '/api/login', {
    body: { email: 'alice@example.com', password: 'correct-horse' },
  });
  assert.equal(right.status, 200);
  assert.equal(right.data.user.name, 'Alice Example');
});

test('a second member can register and sign in', async () => {
  const res = await call('POST', '/api/register', {
    body: { name: 'Bob Builder', email: 'bob@example.com', password: 'bob-password' },
  });
  assert.equal(res.status, 201);
  bobCookie = res.cookie;
});

test('calendar data requires sign-in', async () => {
  const anon = await call('GET', '/api/events');
  assert.equal(anon.status, 401);

  const me = await call('GET', '/api/me');
  assert.equal(me.status, 401);
});

test('a signed-in member can create an event and see it listed', async () => {
  const created = await call('POST', '/api/events', { body: validEvent, cookie: aliceCookie });
  assert.equal(created.status, 201);
  assert.equal(created.data.event.createdByName, 'Alice Example');
  eventId = created.data.event.id;

  const list = await call('GET', '/api/events', { cookie: bobCookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.events.length, 1);
  assert.equal(list.data.events[0].title, 'Rosary Group');
  assert.ok(list.data.categories.includes('Prayer'));
});

test('invalid event data is rejected with a helpful message', async () => {
  const cases = [
    [{ ...validEvent, title: '' }, /title/i],
    [{ ...validEvent, date: '2030-02-30' }, /date/i],
    [{ ...validEvent, startTime: '25:00' }, /HH:MM/],
    [{ ...validEvent, endTime: '18:00' }, /after the start/],
    [{ ...validEvent, category: 'Nonsense' }, /category/i],
  ];
  for (const [body, pattern] of cases) {
    const res = await call('POST', '/api/events', { body, cookie: aliceCookie });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.data.error, pattern);
  }
});

test('members can collaboratively edit each other\'s events', async () => {
  const res = await call('PUT', `/api/events/${eventId}`, {
    body: { ...validEvent, location: 'Parish Hall' },
    cookie: bobCookie,
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.event.location, 'Parish Hall');
  assert.equal(res.data.event.createdByName, 'Alice Example');
  assert.equal(res.data.event.updatedByName, 'Bob Builder');
});

test('editing a missing event returns 404', async () => {
  const res = await call('PUT', '/api/events/does-not-exist', {
    body: validEvent,
    cookie: bobCookie,
  });
  assert.equal(res.status, 404);
});

test('an event can be deleted by any member', async () => {
  const res = await call('DELETE', `/api/events/${eventId}`, { cookie: bobCookie });
  assert.equal(res.status, 200);

  const list = await call('GET', '/api/events', { cookie: aliceCookie });
  assert.equal(list.data.events.length, 0);
});

test('members can post comments that show up for everyone', async () => {
  const empty = await call('POST', '/api/comments', { body: { text: '   ' }, cookie: aliceCookie });
  assert.equal(empty.status, 400);

  const posted = await call('POST', '/api/comments', {
    body: { text: 'Can we add a youth night in December?' },
    cookie: aliceCookie,
  });
  assert.equal(posted.status, 201);
  assert.equal(posted.data.comment.authorName, 'Alice Example');
  commentId = posted.data.comment.id;

  const list = await call('GET', '/api/events', { cookie: bobCookie });
  assert.equal(list.data.comments.length, 1);
  assert.equal(list.data.comments[0].text, 'Can we add a youth night in December?');
});

test('only the author can delete a comment', async () => {
  const forbidden = await call('DELETE', `/api/comments/${commentId}`, { cookie: bobCookie });
  assert.equal(forbidden.status, 403);

  const allowed = await call('DELETE', `/api/comments/${commentId}`, { cookie: aliceCookie });
  assert.equal(allowed.status, 200);

  const list = await call('GET', '/api/events', { cookie: aliceCookie });
  assert.equal(list.data.comments.length, 0);
});

test('signing out ends the session', async () => {
  const out = await call('POST', '/api/logout', { cookie: aliceCookie });
  assert.equal(out.status, 200);

  const after = await call('GET', '/api/events', { cookie: aliceCookie });
  assert.equal(after.status, 401);
});

test('static files are served and path traversal is blocked', async () => {
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Parish Planning Calendar/);

  const traversal = await fetch(`${base}/..%2Fserver.js`);
  assert.equal(traversal.status, 404);
});
