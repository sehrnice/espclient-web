const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT    NOT NULL UNIQUE,
    username      TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user',
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT,
    login_count   INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER,
    kind       TEXT    NOT NULL,
    meta       TEXT,
    ip         TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_events_kind       ON events(kind);
  CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at);
  CREATE INDEX IF NOT EXISTS idx_events_user       ON events(user_id);

  CREATE TABLE IF NOT EXISTS announcements (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    tone       TEXT    NOT NULL DEFAULT 'info',
    pinned     INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_anns_created_at ON announcements(created_at DESC);

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
`);

function seedAdmin() {
  const email = (process.env.ADMIN_EMAIL || 'sehrcool72@gmail.com').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'sehrnice1234';
  const existing = db.prepare('SELECT id, role FROM users WHERE email = ?').get(email);
  if (existing) {
    if (existing.role !== 'admin') db.prepare('UPDATE users SET role = ? WHERE id = ?').run('admin', existing.id);
    return;
  }
  const hash = bcrypt.hashSync(password, 12);
  db.prepare(`INSERT INTO users (email, username, password_hash, role) VALUES (?, ?, ?, 'admin')`)
    .run(email, 'admin', hash);
  console.log(`[db] seeded admin: ${email}`);
}

function seedTestUser() {
  // Seeded exactly as provided by the owner. Login accepts this string as-is;
  // DB has no format constraint, so an unconventional email is fine here.
  const email = 'mniklas@189@gmail.com';
  const username = 'mniklas';
  const password = 'Niklasisking123';
  const existing = db.prepare('SELECT id FROM users WHERE email = ? OR username = ?').get(email, username);
  if (existing) return;
  const hash = bcrypt.hashSync(password, 12);
  db.prepare(`INSERT INTO users (email, username, password_hash, role) VALUES (?, ?, ?, 'user')`)
    .run(email, username, hash);
  console.log(`[db] seeded test user: ${email}`);
}

function seedSettings() {
  const defaults = {
    discord_url:     '',
    github_url:      'https://github.com/sehrcool72-code/espclient',
    latest_version:  '1.0.0',
    welcome_message: 'Your launcher, modules, and changelog — one click away.',
    banner_title:    '',
    banner_body:     ''
  };
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
}

function seedWelcomeAnnouncement() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM announcements').get().n;
  if (count > 0) return;
  db.prepare(
    `INSERT INTO announcements (title, body, tone, pinned) VALUES (?, ?, 'info', 1)`
  ).run(
    'ESP Client 1.0.0 is live',
    'Launcher is out on Windows, the 214-module pack is bundled, and autoblock + Hypixel bypass are working out of the box. Pin this tab and we\'ll drop updates here first.'
  );
}

seedAdmin();
seedTestUser();
seedSettings();
seedWelcomeAnnouncement();

module.exports = db;
