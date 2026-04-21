// tiny shared helpers for the auth + dashboard pages
export async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

export async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  location.href = '/';
}

export function wireLogout(sel = '[data-logout]') {
  document.querySelectorAll(sel).forEach(el => el.addEventListener('click', e => { e.preventDefault(); logout(); }));
}

export function fmt(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '—';
  return new Intl.NumberFormat().format(n);
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const then = new Date(iso.endsWith('Z') ? iso : iso + 'Z').getTime();
  const s = Math.max(1, Math.floor((Date.now() - then) / 1000));
  if (s < 60)    return s + 's ago';
  if (s < 3600)  return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

export function revealOnScroll() {
  const io = new IntersectionObserver(es => {
    es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { threshold: 0.1 });
  document.querySelectorAll('[data-reveal]').forEach(el => io.observe(el));
}

export function humanKind(k) {
  return ({
    login:          'Logged in',
    login_failed:   'Failed login',
    logout:         'Logged out',
    signup:         'Signed up',
    pageview:       'Page view',
    download_launcher: 'Launcher DL',
    download_jar:   'Jar DL',
    admin_role_change: 'Role change',
    admin_user_delete: 'User deleted'
  })[k] || k;
}

/** Animate a number counting up from 0 to `target`. */
export function countUp(el, target, duration = 700) {
  if (typeof target !== 'number' || !isFinite(target)) { el.textContent = '—'; return; }
  const intl = new Intl.NumberFormat();
  const start = performance.now();
  const ease = t => t < 0.5 ? 2*t*t : 1 - Math.pow(-2*t + 2, 2) / 2;
  function tick(now) {
    const t = Math.min(1, (now - start) / duration);
    el.textContent = intl.format(Math.round(ease(t) * target));
    if (t < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/** Wire password visibility toggles. Call after DOM ready. */
export function wirePwToggles() {
  document.querySelectorAll('.pw-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = btn.closest('.pw-wrap').querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.innerHTML = show
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M1 1l22 22"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    });
  });
}
