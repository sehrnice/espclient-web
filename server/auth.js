const jwt = require('jsonwebtoken');

const COOKIE_NAME = 'esp_session';
const TOKEN_TTL = '7d';

function getSecret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) {
    throw new Error('JWT_SECRET must be set and at least 16 characters. Copy .env.example to .env.');
  }
  return s;
}

function issueSession(res, user) {
  const token = jwt.sign(
    { sub: user.id, email: user.email, username: user.username, role: user.role },
    getSecret(),
    { expiresIn: TOKEN_TTL }
  );
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

function clearSession(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

function readSession(req) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return null;
  try {
    return jwt.verify(token, getSecret());
  } catch {
    return null;
  }
}

function requireAuth(req, res, next) {
  const session = readSession(req);
  if (!session) return res.status(401).json({ error: 'not signed in' });
  req.user = session;
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    const session = readSession(req);
    if (!session) return res.status(401).json({ error: 'not signed in' });
    if (session.role !== role) return res.status(403).json({ error: 'forbidden' });
    req.user = session;
    next();
  };
}

function pageGuard(role /* optional */) {
  return (req, res, next) => {
    const session = readSession(req);
    if (!session) return res.redirect('/login.html?next=' + encodeURIComponent(req.originalUrl));
    if (role && session.role !== role) return res.redirect('/dashboard.html');
    req.user = session;
    next();
  };
}

module.exports = { issueSession, clearSession, readSession, requireAuth, requireRole, pageGuard };
