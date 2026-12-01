'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // organizer sessions last 12 hours
const MAX_BODY_BYTES = 100 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_WRITES = 60; // per IP per minute
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5; // per IP per 15 minutes
const COMMENT_LIST_LIMIT = 100;

const EVENT_TYPES = [
  'Worship',
  'Sacrament',
  'Ministry',
  'Youth',
  'Family',
  'Education',
  'Fundraiser',
  'Outreach',
  'Social',
  'Other',
];
const LIMITS = { name: 80, title: 120, location: 200, description: 2000, comment: 500, email: 254 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ()\-.]{7,20}$/;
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
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return {
    events: data.events || [],
    comments: data.comments || [],
    sessions: data.sessions || {},
  };
}

const db = loadDb();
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

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) {
    return req.headers['x-forwarded-for'].split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

// Simple fixed-window limiter for writes, to slow down spam and scripted abuse.
const writeHits = new Map();
function writeRateLimited(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const entry = writeHits.get(ip);
  if (!entry || entry.reset < now) {
    writeHits.set(ip, { count: 1, reset: now + RATE_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_MAX_WRITES;
}

// Failed organizer sign-ins are limited more tightly to block password guessing.
const loginFailures = new Map();

function isValidDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

function requireText(value, message, max) {
  const s = text(value);
  if (!s) throw bad(message);
  if (s.length > max) throw bad(`Please keep it to ${max} characters or fewer.`);
  return s;
}

function optionalEmail(value) {
  const s = text(value).toLowerCase();
  if (!s) return '';
  if (!EMAIL_RE.test(s) || s.length > LIMITS.email) throw bad('That email address does not look right.');
  return s;
}

function optionalPhone(value) {
  const s = text(value);
  if (!s) return '';
  if (!PHONE_RE.test(s) || s.replace(/\D/g, '').length < 7) {
    throw bad('That phone number does not look right.');
  }
  return s;
}

// The honeypot field is hidden from people; only automated form-fillers complete it.
function rejectSpam(body) {
  if (text(body.website)) throw bad('Submission could not be accepted.');
}

function cleanEvent(body) {
  rejectSpam(body);
  const createdBy = requireText(body.name, 'Please enter your name so others know who added this event.', LIMITS.name);
  const title = requireText(body.title, 'Please give the event a title.', LIMITS.title);
  const type = text(body.type);
  if (!EVENT_TYPES.includes(type)) throw bad('Please choose an event type.');
  const date = text(body.date);
  if (!isValidDate(date)) throw bad('Please choose a valid date.');

  const startTime = text(body.startTime);
  const endTime = text(body.endTime);
  if ((startTime && !TIME_RE.test(startTime)) || (endTime && !TIME_RE.test(endTime))) {
    throw bad('Times must be in HH:MM format.');
  }
  if (endTime && !startTime) throw bad('Add a start time before an end time.');
  if (startTime && endTime && endTime <= startTime) throw bad('End time must be after the start time.');

  const location = text(body.location);
  if (location.length > LIMITS.location) throw bad(`Location must be ${LIMITS.location} characters or fewer.`);
  const description = text(body.description);
  if (description.length > LIMITS.description) {
    throw bad(`Details must be ${LIMITS.description} characters or fewer.`);
  }

  return { title, type, date, startTime, endTime, location, description, createdBy };
}

function findEvent(id) {
  const ev = db.events.find((e) => e.id === id);
  if (!ev) throw new HttpError(404, 'That event no longer exists. Refresh to see the latest.');
  return ev;
}

// ---------- Organizer sessions ----------

function isAdmin(req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token || !Object.hasOwn(db.sessions, token)) return false;
  if (db.sessions[token].expiresAt < Date.now()) {
    delete db.sessions[token];
    return false;
  }
  return true;
}

function requireAdmin(req) {
  if (!isAdmin(req)) throw new HttpError(403, 'Organizer sign-in is required for this action.');
}

// ---------- Output shaping (contact details only for organizers) ----------

function signupOut(s, admin) {
  const base = { id: s.id, name: s.name, createdAt: s.createdAt };
  return admin ? { ...base, email: s.email, phone: s.phone } : base;
}

function eventOut(ev, admin) {
  return {
    id: ev.id,
    title: ev.title,
    type: ev.type,
    date: ev.date,
    startTime: ev.startTime,
    endTime: ev.endTime,
    location: ev.location,
    description: ev.description,
    createdBy: ev.createdBy,
    createdAt: ev.createdAt,
    signups: ev.signups.map((s) => signupOut(s, admin)),
  };
}

function commentOut(c) {
  return { id: c.id, name: c.name, text: c.text, createdAt: c.createdAt };
}

function calendarOut(admin) {
  const events = db.events
    .map((ev) => eventOut(ev, admin))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || ''));
  const comments = db.comments
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, COMMENT_LIST_LIMIT)
    .map(commentOut);
  return { events, comments, types: EVENT_TYPES, isAdmin: admin };
}

// ---------- Route handlers ----------

async function adminLogin(req, res) {
  if (!ADMIN_PASSWORD) {
    throw new HttpError(503, 'Organizer sign-in is not set up yet. The site administrator needs to set ADMIN_PASSWORD.');
  }
  const ip = clientIp(req);
  const now = Date.now();
  const failures = loginFailures.get(ip);
  if (failures && failures.count >= LOGIN_MAX_FAILURES && failures.reset > now) {
    throw new HttpError(429, 'Too many wrong attempts. Please wait 15 minutes and try again.');
  }

  const body = await readJson(req);
  const given = typeof body.password === 'string' ? body.password : '';
  if (!crypto.timingSafeEqual(sha256(given), sha256(ADMIN_PASSWORD))) {
    const entry = loginFailures.get(ip);
    if (!entry || entry.reset < now) loginFailures.set(ip, { count: 1, reset: now + LOGIN_WINDOW_MS });
    else entry.count += 1;
    throw new HttpError(401, 'That password is not correct.');
  }

  loginFailures.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { expiresAt: Date.now() + SESSION_TTL_MS };
  await save();
  send(res, 200, { isAdmin: true }, { 'Set-Cookie': sessionCookie(token) });
}

async function adminLogout(req, res) {
  const token = parseCookies(req.headers.cookie).sid;
  if (token && Object.hasOwn(db.sessions, token)) {
    delete db.sessions[token];
    await save();
  }
  send(res, 200, { isAdmin: false }, { 'Set-Cookie': clearCookie() });
}

async function createEvent(req, res) {
  const input = cleanEvent(await readJson(req));
  const now = new Date().toISOString();
  const ev = { id: crypto.randomUUID(), ...input, createdAt: now, signups: [] };
  db.events.push(ev);
  await save();
  send(res, 201, { ok: true });
}

async function createSignup(req, res, eventId) {
  const ev = findEvent(eventId);
  const body = await readJson(req);
  rejectSpam(body);
  const name = requireText(body.name, 'Please enter your name to sign up.', LIMITS.name);
  const signup = {
    id: crypto.randomUUID(),
    name,
    email: optionalEmail(body.email),
    phone: optionalPhone(body.phone),
    createdAt: new Date().toISOString(),
  };
  ev.signups.push(signup);
  await save();
  send(res, 201, { ok: true });
}

async function createComment(req, res) {
  const body = await readJson(req);
  rejectSpam(body);
  const name = requireText(body.name, 'Please enter your name.', LIMITS.name);
  const content = requireText(body.text, 'Please write a comment before posting.', LIMITS.comment);
  const comment = { id: crypto.randomUUID(), name, text: content, createdAt: new Date().toISOString() };
  db.comments.push(comment);
  await save();
  send(res, 201, { ok: true });
}

async function deleteEvent(res, id) {
  const idx = db.events.findIndex((e) => e.id === id);
  if (idx === -1) throw new HttpError(404, 'That event no longer exists.');
  db.events.splice(idx, 1);
  await save();
  send(res, 200, { ok: true });
}

async function deleteSignup(res, eventId, signupId) {
  const ev = findEvent(eventId);
  const idx = ev.signups.findIndex((s) => s.id === signupId);
  if (idx === -1) throw new HttpError(404, 'That sign-up no longer exists.');
  ev.signups.splice(idx, 1);
  await save();
  send(res, 200, { ok: true });
}

async function deleteComment(res, id) {
  const idx = db.comments.findIndex((c) => c.id === id);
  if (idx === -1) throw new HttpError(404, 'That comment no longer exists.');
  db.comments.splice(idx, 1);
  await save();
  send(res, 200, { ok: true });
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const route = `${req.method} ${pathname}`;

  if (route === 'GET /api/calendar') return send(res, 200, calendarOut(isAdmin(req)));

  if (req.method !== 'GET' && writeRateLimited(req)) {
    throw new HttpError(429, 'Too many requests. Please wait a minute and try again.');
  }

  if (route === 'POST /api/admin/login') return adminLogin(req, res);
  if (route === 'POST /api/admin/logout') return adminLogout(req, res);
  if (route === 'POST /api/events') return createEvent(req, res);
  if (route === 'POST /api/comments') return createComment(req, res);

  let m = pathname.match(/^\/api\/events\/([\w-]+)\/signups$/);
  if (m && req.method === 'POST') return createSignup(req, res, m[1]);

  m = pathname.match(/^\/api\/events\/([\w-]+)\/signups\/([\w-]+)$/);
  if (m && req.method === 'DELETE') {
    requireAdmin(req);
    return deleteSignup(res, m[1], m[2]);
  }

  m = pathname.match(/^\/api\/events\/([\w-]+)$/);
  if (m && req.method === 'DELETE') {
    requireAdmin(req);
    return deleteEvent(res, m[1]);
  }

  m = pathname.match(/^\/api\/comments\/([\w-]+)$/);
  if (m && req.method === 'DELETE') {
    requireAdmin(req);
    return deleteComment(res, m[1]);
  }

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
  if (!ADMIN_PASSWORD) {
    console.warn('ADMIN_PASSWORD is not set: organizer sign-in will be unavailable.');
  }
  server.listen(PORT, () => {
    console.log(`Community master calendar running at http://localhost:${PORT}`);
  });
}

module.exports = { server, EVENT_TYPES };
