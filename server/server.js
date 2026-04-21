require('dotenv').config();

const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');

const db = require('./db');
const {
  issueSession, clearSession, readSession,
  requireAuth, requireRole, pageGuard
} = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: false,   // landing page uses inline scripts/styles
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());

// ---------- account lockout (in-memory) ----------
const loginAttempts = new Map(); // key: lowercase identifier, value: { count, firstAttempt }
const LOCKOUT_WINDOW = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_MAX = 5; // max failed attempts before lockout

function isLockedOut(identifier) {
  const key = identifier.toLowerCase();
  const entry = loginAttempts.get(key);
  if (!entry) return false;
  if (Date.now() - entry.firstAttempt > LOCKOUT_WINDOW) {
    loginAttempts.delete(key);
    return false;
  }
  return entry.count >= LOCKOUT_MAX;
}

function recordFailedLogin(identifier) {
  const key = identifier.toLowerCase();
  const entry = loginAttempts.get(key);
  if (!entry || Date.now() - entry.firstAttempt > LOCKOUT_WINDOW) {
    loginAttempts.set(key, { count: 1, firstAttempt: Date.now() });
  } else {
    entry.count++;
  }
}

function clearLoginAttempts(identifier) {
  loginAttempts.delete(identifier.toLowerCase());
}

// Clean up expired lockout entries every 10 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of loginAttempts) {
    if (now - entry.firstAttempt > LOCKOUT_WINDOW) loginAttempts.delete(key);
  }
}, 10 * 60 * 1000);

// ---------- event table cleanup (keep 90 days) ----------
try {
  const deleted = db.prepare("DELETE FROM events WHERE created_at < datetime('now', '-90 days')").run();
  if (deleted.changes > 0) console.log(`[cleanup] Purged ${deleted.changes} old events (>90 days).`);
} catch (err) { console.error('[cleanup]', err.message); }

// ---------- helpers ----------
const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
const EMAIL_RE    = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_TONES = new Set(['info', 'event', 'warn', 'danger']);
const PUBLIC_SETTING_KEYS = new Set(['discord_url', 'github_url', 'latest_version', 'welcome_message', 'banner_title', 'banner_body']);

const clientIp = (req) =>
  (req.headers['x-forwarded-for']?.toString().split(',')[0].trim() || req.ip || '').slice(0, 64);

function logEvent(userId, kind, meta, ip) {
  try {
    db.prepare('INSERT INTO events (user_id, kind, meta, ip) VALUES (?, ?, ?, ?)')
      .run(userId ?? null, kind, meta ? JSON.stringify(meta) : null, ip ?? null);
  } catch (err) { console.error('[events]', kind, err.message); }
}

function getPublicSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  rows.forEach(r => { if (PUBLIC_SETTING_KEYS.has(r.key)) out[r.key] = r.value || ''; });
  return out;
}

function getAnnouncements() {
  return db.prepare(
    `SELECT id, title, body, tone, pinned, created_at FROM announcements
      ORDER BY pinned DESC, id DESC LIMIT 20`
  ).all().map(a => ({ ...a, pinned: !!a.pinned }));
}

// ---------- rate limits ----------
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

// ---------- protected pages (before static) ----------
app.get(['/admin', '/admin.html'],         pageGuard('admin'), (_, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.get(['/dashboard', '/dashboard.html'], pageGuard(),        (_, res) => res.sendFile(path.join(PUBLIC_DIR, 'dashboard.html')));

// static
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

// ===========================================================================
// AUTH
// ===========================================================================
app.post('/api/auth/signup', authLimiter, (req, res) => {
  const { email = '', username = '', password = '' } = req.body || {};
  const cleanEmail = String(email).trim().toLowerCase();
  const cleanUser  = String(username).trim();
  if (!EMAIL_RE.test(cleanEmail))   return res.status(400).json({ error: 'Invalid email.' });
  if (!USERNAME_RE.test(cleanUser)) return res.status(400).json({ error: 'Username must be 3–24 chars (letters, numbers, underscore).' });
  if (String(password).length < 8)  return res.status(400).json({ error: 'Password must be at least 8 characters.' });

  const taken = db.prepare('SELECT 1 FROM users WHERE email = ? OR username = ?').get(cleanEmail, cleanUser);
  if (taken) return res.status(409).json({ error: 'Email or username already in use.' });

  const hash = bcrypt.hashSync(password, 12);
  const info = db.prepare(
    `INSERT INTO users (email, username, password_hash, role, last_login_at, login_count)
     VALUES (?, ?, ?, 'user', datetime('now'), 1)`
  ).run(cleanEmail, cleanUser, hash);

  const user = { id: info.lastInsertRowid, email: cleanEmail, username: cleanUser, role: 'user' };
  issueSession(res, user);
  logEvent(user.id, 'signup', null, clientIp(req));
  logEvent(user.id, 'login',  { via: 'signup' }, clientIp(req));
  res.json({ user });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { identifier = '', password = '' } = req.body || {};
  const raw = String(identifier).trim();
  const low = raw.toLowerCase();
  if (!raw || !password) return res.status(400).json({ error: 'Missing credentials.' });

  // Account lockout check
  if (isLockedOut(raw)) {
    return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
  }

  const row = db.prepare(
    'SELECT id, email, username, password_hash, role FROM users WHERE email = ? OR email = ? OR username = ? OR username = ?'
  ).get(low, raw, raw, low);

  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    recordFailedLogin(raw);
    logEvent(null, 'login_failed', { identifier: low }, clientIp(req));
    const entry = loginAttempts.get(low);
    const remaining = entry ? Math.max(0, LOCKOUT_MAX - entry.count) : LOCKOUT_MAX;
    return res.status(401).json({ error: `Wrong email/username or password.${remaining <= 2 ? ` ${remaining} attempts remaining.` : ''}` });
  }

  clearLoginAttempts(raw);
  db.prepare(`UPDATE users SET last_login_at = datetime('now'), login_count = login_count + 1 WHERE id = ?`).run(row.id);

  const user = { id: row.id, email: row.email, username: row.username, role: row.role };
  issueSession(res, user);
  logEvent(user.id, 'login', null, clientIp(req));
  res.json({ user });
});

app.post('/api/auth/logout', (req, res) => {
  const s = readSession(req);
  if (s) logEvent(s.sub, 'logout', null, clientIp(req));
  clearSession(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const s = readSession(req);
  if (!s) return res.json({ user: null });
  res.json({ user: { id: s.sub, email: s.email, username: s.username, role: s.role } });
});

// ===========================================================================
// TRACKING (public)
// ===========================================================================
app.post('/api/track/download', (req, res) => {
  const { kind } = req.body || {};
  if (!['launcher', 'jar'].includes(kind)) return res.status(400).json({ error: 'bad kind' });
  const s = readSession(req);
  logEvent(s?.sub ?? null, `download_${kind}`, null, clientIp(req));
  res.json({ ok: true });
});
app.post('/api/track/view', (req, res) => {
  const s = readSession(req);
  const viewPath = String(req.body?.path || '').slice(0, 120);
  logEvent(s?.sub ?? null, 'pageview', { path: viewPath }, clientIp(req));
  res.json({ ok: true });
});

// ===========================================================================
// PUBLIC CONTENT (settings + announcements)
// ===========================================================================
app.get('/api/announcements', (_, res) => res.json({ announcements: getAnnouncements() }));
app.get('/api/settings/public', (_, res) => res.json({ settings: getPublicSettings() }));

// ===========================================================================
// USER — personal overview (no raw event feed)
// ===========================================================================
app.get('/api/me/overview', requireAuth, (req, res) => {
  const u = db.prepare(
    'SELECT id, email, username, role, created_at, last_login_at, login_count FROM users WHERE id = ?'
  ).get(req.user.sub);
  if (!u) return res.status(404).json({ error: 'not found' });
  const downloads = db.prepare(
    `SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND kind LIKE 'download_%'`
  ).get(u.id).n;
  res.json({
    user: u,
    downloads,
    announcements: getAnnouncements(),
    settings: getPublicSettings()
  });
});

// ===========================================================================
// ADMIN — stats + management
// ===========================================================================
app.get('/api/admin/stats', requireRole('admin'), (_, res) => {
  const kpi = {
    users_total:     db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    users_today:     db.prepare(`SELECT COUNT(*) AS n FROM users WHERE date(created_at) = date('now')`).get().n,
    logins_total:    db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'login'`).get().n,
    logins_today:    db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'login' AND date(created_at) = date('now')`).get().n,
    downloads_total: db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind LIKE 'download_%'`).get().n,
    downloads_today: db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind LIKE 'download_%' AND date(created_at) = date('now')`).get().n,
    launcher_total:  db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'download_launcher'`).get().n,
    jar_total:       db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'download_jar'`).get().n,
    pageviews_total: db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'pageview'`).get().n,
    pageviews_today: db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'pageview' AND date(created_at) = date('now')`).get().n,
    failed_logins_24h: db.prepare(`SELECT COUNT(*) AS n FROM events WHERE kind = 'login_failed' AND created_at > datetime('now','-1 day')`).get().n
  };
  const daily = db.prepare(`
    SELECT date(created_at) AS day,
           SUM(CASE WHEN kind = 'login'          THEN 1 ELSE 0 END) AS logins,
           SUM(CASE WHEN kind = 'signup'         THEN 1 ELSE 0 END) AS signups,
           SUM(CASE WHEN kind LIKE 'download_%'  THEN 1 ELSE 0 END) AS downloads,
           SUM(CASE WHEN kind = 'pageview'       THEN 1 ELSE 0 END) AS views
      FROM events WHERE created_at > datetime('now','-14 days')
     GROUP BY day ORDER BY day ASC
  `).all();
  const recent = db.prepare(`
    SELECT e.kind, e.meta, e.ip, e.created_at, u.username
      FROM events e LEFT JOIN users u ON u.id = e.user_id
     ORDER BY e.id DESC LIMIT 25
  `).all().map(r => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null }));
  res.json({ kpi, daily, recent });
});

app.get('/api/admin/users', requireRole('admin'), (_, res) => {
  const users = db.prepare(`
    SELECT u.id, u.email, u.username, u.role, u.created_at, u.last_login_at, u.login_count,
           (SELECT COUNT(*) FROM events e WHERE e.user_id = u.id AND e.kind LIKE 'download_%') AS downloads,
           (SELECT ip FROM events e WHERE e.user_id = u.id AND e.kind = 'login' ORDER BY e.id DESC LIMIT 1) AS last_ip
      FROM users u
     ORDER BY u.last_login_at IS NULL, u.last_login_at DESC, u.created_at DESC
  `).all();
  res.json({ users });
});

app.get('/api/admin/users/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const user = db.prepare(`
    SELECT id, email, username, role, created_at, last_login_at, login_count FROM users WHERE id = ?
  `).get(id);
  if (!user) return res.status(404).json({ error: 'not found' });
  const downloads = db.prepare(`SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND kind LIKE 'download_%'`).get(id).n;
  const logins    = db.prepare(`SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND kind = 'login'`).get(id).n;
  const events = db.prepare(`
    SELECT kind, meta, ip, created_at FROM events WHERE user_id = ? ORDER BY id DESC LIMIT 40
  `).all(id).map(r => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null }));
  res.json({ user, stats: { downloads, logins }, events });
});

app.patch('/api/admin/users/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const { role } = req.body || {};
  if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'bad role' });
  if (id === req.user.sub && role !== 'admin') return res.status(400).json({ error: "can't demote yourself" });
  const row = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  logEvent(req.user.sub, 'admin_role_change', { target: id, role }, clientIp(req));
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.sub) return res.status(400).json({ error: "can't delete yourself" });
  const row = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  logEvent(req.user.sub, 'admin_user_delete', { target: id }, clientIp(req));
  res.json({ ok: true });
});

// ----- announcements -----
app.get('/api/admin/announcements', requireRole('admin'), (_, res) => {
  const rows = db.prepare(`
    SELECT a.id, a.title, a.body, a.tone, a.pinned, a.created_at, u.username AS author
      FROM announcements a LEFT JOIN users u ON u.id = a.created_by
     ORDER BY a.pinned DESC, a.id DESC
  `).all().map(r => ({ ...r, pinned: !!r.pinned }));
  res.json({ announcements: rows });
});

app.post('/api/admin/announcements', requireRole('admin'), (req, res) => {
  const title  = String(req.body?.title  || '').trim().slice(0, 120);
  const body   = String(req.body?.body   || '').trim().slice(0, 2000);
  const tone   = VALID_TONES.has(req.body?.tone) ? req.body.tone : 'info';
  const pinned = req.body?.pinned ? 1 : 0;
  if (!title || !body) return res.status(400).json({ error: 'Title and body are required.' });
  const info = db.prepare(
    `INSERT INTO announcements (title, body, tone, pinned, created_by) VALUES (?, ?, ?, ?, ?)`
  ).run(title, body, tone, pinned, req.user.sub);
  res.json({ id: info.lastInsertRowid });
});

app.patch('/api/admin/announcements/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT id FROM announcements WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'not found' });
  const cur = db.prepare('SELECT title, body, tone, pinned FROM announcements WHERE id = ?').get(id);
  const title  = req.body?.title  !== undefined ? String(req.body.title).trim().slice(0, 120)  : cur.title;
  const body   = req.body?.body   !== undefined ? String(req.body.body).trim().slice(0, 2000) : cur.body;
  const tone   = req.body?.tone   !== undefined && VALID_TONES.has(req.body.tone) ? req.body.tone : cur.tone;
  const pinned = req.body?.pinned !== undefined ? (req.body.pinned ? 1 : 0) : cur.pinned;
  if (!title || !body) return res.status(400).json({ error: 'Title and body are required.' });
  db.prepare(`UPDATE announcements SET title=?, body=?, tone=?, pinned=? WHERE id=?`).run(title, body, tone, pinned, id);
  res.json({ ok: true });
});

app.delete('/api/admin/announcements/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ----- settings -----
app.get('/api/admin/settings', requireRole('admin'), (_, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  rows.forEach(r => { out[r.key] = r.value || ''; });
  res.json({ settings: out });
});

app.put('/api/admin/settings', requireRole('admin'), (req, res) => {
  const updates = req.body?.settings || {};
  if (!updates || typeof updates !== 'object') return res.status(400).json({ error: 'bad payload' });
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const tx = db.transaction((obj) => {
    for (const [k, v] of Object.entries(obj)) {
      if (!PUBLIC_SETTING_KEYS.has(k)) continue;
      upsert.run(k, String(v ?? '').slice(0, 1000));
    }
  });
  tx(updates);
  res.json({ ok: true });
});

// ---------- 404 ----------
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not found' });
  res.status(404).sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, () => console.log(`ESP Client site on http://localhost:${PORT}`));
