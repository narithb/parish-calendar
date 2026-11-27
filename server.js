'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const util = require('node:util');

const scrypt = util.promisify(crypto.scrypt);

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 100 * 1024;
const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';

const CATEGORIES = [
  'Liturgy',
  'Sacrament',
  'Ministry',
  'Formation',
  'Youth',
  'Fellowship',
  'Outreach',
  'Prayer',
  'Other',
];
const COMMENT_MAX_LENGTH = 500;
const COMMENT_LIST_LIMIT = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (message) => new HttpError(400, message);

// ---------- Storage (JSON file, written atomically) ----------

function loadDb() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { users: [], events: [], comments: [], sessions: {} };
    throw err;
  }
}

const db = loadDb();
db.comments ??= []; // older data files may not have this list yet
let writeQueue = Promise.resolve();

// Snapshot is taken synchronously; writes are serialized so they never interleave.
function save() {
  const snapshot = JSON.stringify(db, null, 2);
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    await fsp.writeFile(tmp, snapshot);
    await fsp.rename(tmp, DATA_FILE);
  });
  return writeQueue;
}

// ---------- Helpers ----------

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'That request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(bad('Invalid request data.'));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function sessionCookie(token) {
  return [
    `sid=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_MS / 1000}`,
    SECURE_COOKIES ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

function clearCookie() {
  return 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isValidDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [saltHex, keyHex] = stored.split(':');
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email };
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { userId, expiresAt: Date.now() + SESSION_TTL_MS };
  return token;
}

function getSessionUser(req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token || !Object.hasOwn(db.sessions, token)) return null;
  const session = db.sessions[token];
  if (session.expiresAt < Date.now()) {
    delete db.sessions[token];
    return null;
  }
  return db.users.find((u) => u.id === session.userId) || null;
}

function requireUser(req) {
  const user = getSessionUser(req);
  if (!user) throw new HttpError(401, 'Please sign in to continue.');
  return user;
}

function nameById(id) {
  const user = db.users.find((u) => u.id === id);
  return user ? user.name : 'Former member';
}

function eventOut(ev) {
  return {
    ...ev,
    createdByName: nameById(ev.createdById),
    updatedByName: nameById(ev.updatedById),
  };
}

function cleanEvent(input) {
  if (!input || typeof input !== 'object') throw bad('Invalid event data.');

  const title = text(input.title);
  if (!title) throw bad('Please give the event a title.');
  if (title.length > 120) throw bad('Title must be 120 characters or fewer.');

  const date = text(input.date);
  if (!isValidDate(date)) throw bad('Please choose a valid date.');

  const startTime = text(input.startTime);
  const endTime = text(input.endTime);
  if ((startTime && !TIME_RE.test(startTime)) || (endTime && !TIME_RE.test(endTime))) {
    throw bad('Times must be in HH:MM format.');
  }
  if (endTime && !startTime) throw bad('Add a start time before an end time.');
  if (startTime && endTime && endTime <= startTime) {
    throw bad('End time must be after the start time.');
  }

  const category = text(input.category);
  if (!CATEGORIES.includes(category)) throw bad('Please choose a category.');

  const location = text(input.location);
  if (location.length > 200) throw bad('Location must be 200 characters or fewer.');

  const description = text(input.description);
  if (description.length > 2000) throw bad('Details must be 2000 characters or fewer.');

  return { title, date, startTime, endTime, category, location, description };
}

function findEvent(id) {
  const ev = db.events.find((e) => e.id === id);
  if (!ev) throw new HttpError(404, 'That event no longer exists. Refresh to see the latest.');
  return ev;
}

// ---------- Route handlers ----------

async function register(req, res) {
  const body = await readJson(req);
  const name = text(body.name);
  const email = text(body.email).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!name) throw bad('Please enter your name.');
  if (name.length > 80) throw bad('Name must be 80 characters or fewer.');
  if (!EMAIL_RE.test(email) || email.length > 254) throw bad('Please enter a valid email address.');
  if (password.length < 8 || password.length > 200) {
    throw bad('Password must be between 8 and 200 characters.');
  }

  // Hash first, then check and insert with no await in between, so two
  // concurrent sign-ups cannot both claim the same email.
  const passwordHash = await hashPassword(password);
  if (db.users.some((u) => u.email === email)) {
    throw new HttpError(409, 'An account with that email already exists. Try signing in.');
  }
  const user = {
    id: crypto.randomUUID(),
    name,
    email,
    passwordHash,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  const token = createSession(user.id);
  await save();
  send(res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
}

async function login(req, res) {
  const body = await readJson(req);
  const email = text(body.email).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  const user = db.users.find((u) => u.email === email);
  const ok = user && (await verifyPassword(password, user.passwordHash));
  if (!ok) throw new HttpError(401, 'Email or password is incorrect.');

  const token = createSession(user.id);
  await save();
  send(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
}

async function logout(req, res) {
  const token = parseCookies(req.headers.cookie).sid;
  if (token && Object.hasOwn(db.sessions, token)) {
    delete db.sessions[token];
    await save();
  }
  send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });
}

function listEvents(res) {
  const events = db.events
    .map(eventOut)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || ''));
  const comments = db.comments
    .map(commentOut)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, COMMENT_LIST_LIMIT);
  send(res, 200, { events, categories: CATEGORIES, comments });
}

function commentOut(c) {
  return {
    id: c.id,
    text: c.text,
    createdAt: c.createdAt,
    authorId: c.authorId,
    authorName: nameById(c.authorId),
  };
}

async function createComment(req, res, user) {
  const body = await readJson(req);
  const content = text(body.text);
  if (!content) throw bad('Please write a comment before posting.');
  if (content.length > COMMENT_MAX_LENGTH) {
    throw bad(`Comments must be ${COMMENT_MAX_LENGTH} characters or fewer.`);
  }
  const comment = {
    id: crypto.randomUUID(),
    text: content,
    authorId: user.id,
    createdAt: new Date().toISOString(),
  };
  db.comments.push(comment);
  await save();
  send(res, 201, { comment: commentOut(comment) });
}

async function deleteComment(res, user, id) {
  const idx = db.comments.findIndex((c) => c.id === id);
  if (idx === -1) throw new HttpError(404, 'That comment no longer exists.');
  if (db.comments[idx].authorId !== user.id) {
    throw new HttpError(403, 'You can only delete your own comments.');
  }
  db.comments.splice(idx, 1);
  await save();
  send(res, 200, { ok: true });
}

async function createEvent(req, res, user) {
  const input = cleanEvent(await readJson(req));
  const now = new Date().toISOString();
  const ev = {
    id: crypto.randomUUID(),
    ...input,
    createdById: user.id,
    createdAt: now,
    updatedById: user.id,
    updatedAt: now,
  };
  db.events.push(ev);
  await save();
  send(res, 201, { event: eventOut(ev) });
}

async function updateEvent(req, res, user, id) {
  const ev = findEvent(id);
  const input = cleanEvent(await readJson(req));
  // Collaborative: any signed-in member can edit any event.
  Object.assign(ev, input, { updatedById: user.id, updatedAt: new Date().toISOString() });
  await save();
  send(res, 200, { event: eventOut(ev) });
}

async function deleteEvent(res, id) {
  const idx = db.events.findIndex((e) => e.id === id);
  if (idx === -1) throw new HttpError(404, 'That event no longer exists. Refresh to see the latest.');
  db.events.splice(idx, 1);
  await save();
  send(res, 200, { ok: true });
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const route = `${req.method} ${pathname}`;

  if (route === 'POST /api/register') return register(req, res);
  if (route === 'POST /api/login') return login(req, res);
  if (route === 'POST /api/logout') return logout(req, res);
  if (route === 'GET /api/me') {
    const user = requireUser(req);
    return send(res, 200, { user: publicUser(user) });
  }

  const user = requireUser(req);

  if (route === 'GET /api/events') return listEvents(res);
  if (route === 'POST /api/events') return createEvent(req, res, user);

  const match = pathname.match(/^\/api\/events\/([\w-]+)$/);
  if (match) {
    const id = match[1];
    if (req.method === 'PUT') return updateEvent(req, res, user, id);
    if (req.method === 'DELETE') return deleteEvent(res, id);
  }

  if (route === 'POST /api/comments') return createComment(req, res, user);
  const commentMatch = pathname.match(/^\/api\/comments\/([\w-]+)$/);
  if (commentMatch && req.method === 'DELETE') return deleteComment(res, user, commentMatch[1]);

  throw new HttpError(404, 'Not found.');
}

// ---------- Static files ----------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw bad('Bad request.');
  }
  if (rel === '/') rel = '/index.html';

  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found.');

  let data;
  try {
    data = await fsp.readFile(file);
  } catch {
    throw new HttpError(404, 'Not found.');
  }
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ...SECURITY_HEADERS,
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// ---------- Server ----------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await serveStatic(req, res, url.pathname);
    } else {
      throw new HttpError(405, 'Method not allowed.');
    }
  } catch (err) {
    if (res.headersSent) return;
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Parish planning calendar running at http://localhost:${PORT}`);
  });
}

module.exports = { server, CATEGORIES };
