# ESP Client website

The marketing site + a real, role-aware login system and an admin analytics dashboard.

The existing landing page (hero, 3D ClickGUI, module explorer, launcher/servers/compare/install/FAQ sections) is preserved. The old in-page "frontend admin gate" was replaced with a dedicated `/admin` page behind a real backend-enforced JWT session.

---

## Stack

| Layer      | Choice                                                         |
|------------|----------------------------------------------------------------|
| Runtime    | Node.js 18+                                                    |
| Server     | Express                                                        |
| Database   | SQLite (via `better-sqlite3`, file is `data/app.db`)           |
| Passwords  | `bcryptjs`, 12 rounds                                          |
| Sessions   | `jsonwebtoken` in an httpOnly `esp_session` cookie, 7-day TTL  |
| Frontend   | Hand-written HTML + vanilla JS modules, no build step          |

Why: one process, one binary dependency (SQLite), no React toolchain, works in any low-spec VPS or on a free Fly/Render/Railway instance.

---

## File layout

```
espclient website/
├─ package.json
├─ .env.example
├─ README.md
├─ server/
│  ├─ server.js     # Express app, API, page guards
│  ├─ auth.js       # JWT issue/verify, cookie helpers, middleware
│  └─ db.js         # SQLite setup + schema + admin seed
├─ public/          # Everything the browser sees
│  ├─ index.html    # Landing (cleaned — no embedded admin gate)
│  ├─ login.html
│  ├─ signup.html
│  ├─ dashboard.html  # protected — any signed-in user
│  ├─ admin.html      # protected — admin role only
│  ├─ assets/        # logo, screenshots
│  └─ js/
│     ├─ app.css    # Shared dark-theme styles for auth/dashboard pages
│     └─ app.js     # `api()`, `logout()`, formatters
└─ data/             # Created at first run; holds app.db (gitignored)
```

---

## Run it locally

Assumes Node.js 18 or newer and a C/C++ toolchain for `better-sqlite3` (on Windows: run `npm install --global --production windows-build-tools` once, or install the [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)).

```bash
# 1. copy the env template and fill it in
cp .env.example .env
# edit .env and set JWT_SECRET to something long and random

# 2. install
npm install

# 3. start
npm start      # or `npm run dev` for file-watch reload

# 4. open
# http://localhost:3000
```

On first start:

- `data/app.db` is created.
- An admin account is seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env`. Defaults to the creds you asked for: **`sehrcool72@gmail.com` / `sehrnice1234`**.
- Re-running never re-seeds — change the password in SQLite (see below) if you rotate it.

### Credentials you'll test with

| Role   | Identifier                  | Password            |
|--------|-----------------------------|---------------------|
| Admin  | `sehrcool72@gmail.com`      | `sehrnice1234`      |
| User   | `mniklas@189@gmail.com`     | `Niklasisking123`   |
| User   | anything you sign up with at `/signup.html` | your choice |

The second user is seeded directly in SQL because the email contains two `@` signs, which the signup form rejects. Login accepts it as a literal identifier.

---

## How the auth flow works

1. User submits `/api/auth/login` or `/api/auth/signup` — JSON POST.
2. Server verifies with bcrypt, signs a JWT (`{sub, email, username, role}`), and sets it in an httpOnly `esp_session` cookie (`SameSite=Lax`, `Secure` in production).
3. Every protected request pulls that cookie, verifies the JWT, attaches `req.user`.
4. Page guards (`server/auth.js`) run **before** `express.static`, so `/admin` and `/dashboard` never serve the HTML to an unauthed visitor — they 302 to `/login.html?next=<orig>`.
5. Logout POSTs to `/api/auth/logout`, which clears the cookie.

Roles: `user` (default) and `admin`. `/admin` is gated with `pageGuard('admin')` and `requireRole('admin')` on the API side, so a logged-in normal user hitting `/admin` gets bounced to `/dashboard`.

---

## What's tracked

The `events` table logs: `login`, `login_failed`, `logout`, `signup`, `download_launcher`, `download_jar`, `pageview`, plus `admin_role_change` / `admin_user_delete` when the admin edits accounts. Every row carries `user_id` (nullable, so guest clicks still land), `ip`, `meta` (JSON), and `created_at`.

- The landing page POSTs `/api/track/view` on load and `/api/track/download` when someone clicks the `.exe`/`.jar` buttons.
- The admin dashboard aggregates the last 14 days into a bar chart, a 25-row live feed, a full user table with last-IP / last-login / downloads, and a click-through modal that shows each user's last 40 events with role/delete controls.
- The user dashboard does **not** show raw events. Users see: a welcome hero with their avatar, the current pinned announcements, the Discord invite, the latest version, a GitHub link, and launcher/modules/install quick actions — all driven by values the admin edits in the **Site settings** panel.

---

## API summary

| Method | Path                                  | Auth   | Purpose                                               |
|--------|---------------------------------------|--------|-------------------------------------------------------|
| POST   | `/api/auth/signup`                    | —      | Create account, auto-login                            |
| POST   | `/api/auth/login`                     | —      | Login with email-or-username                          |
| POST   | `/api/auth/logout`                    | —      | Clear session cookie                                  |
| GET    | `/api/auth/me`                        | —      | `{user}` or `{user:null}`                             |
| POST   | `/api/track/view`                     | —      | Record a pageview                                     |
| POST   | `/api/track/download`                 | —      | Record launcher/jar click                             |
| GET    | `/api/announcements`                  | —      | Public announcements list                             |
| GET    | `/api/settings/public`                | —      | Discord URL, GitHub URL, version, welcome message     |
| GET    | `/api/me/overview`                    | user   | User profile + downloads + announcements + settings   |
| GET    | `/api/admin/stats`                    | admin  | KPIs, 14-day series, 25-row recent feed               |
| GET    | `/api/admin/users`                    | admin  | Full user list with downloads + last-IP               |
| GET    | `/api/admin/users/:id`                | admin  | Single user detail + last 40 events                   |
| PATCH  | `/api/admin/users/:id`                | admin  | Change role (self-demotion blocked)                   |
| DELETE | `/api/admin/users/:id`                | admin  | Remove a user (self-delete blocked)                   |
| GET    | `/api/admin/announcements`            | admin  | All announcements with author                         |
| POST   | `/api/admin/announcements`            | admin  | Publish an announcement                               |
| PATCH  | `/api/admin/announcements/:id`        | admin  | Edit an announcement                                  |
| DELETE | `/api/admin/announcements/:id`        | admin  | Delete an announcement                                |
| GET    | `/api/admin/settings`                 | admin  | Read all settings                                     |
| PUT    | `/api/admin/settings`                 | admin  | Upsert whitelisted settings (discord, github, etc.)   |

Signup and login are rate-limited (30 requests / 15 min / IP). Tones on announcements are `info` / `event` / `warn` / `danger`.

---

## Resetting / admin tasks

```bash
# look at the DB directly
sqlite3 data/app.db
sqlite> .tables
sqlite> select id, email, username, role, login_count from users;

# wipe everything and start clean
rm data/app.db && npm start

# change the admin password after first boot (better than editing .env)
node -e "const b=require('bcryptjs');const d=require('better-sqlite3')('data/app.db');d.prepare('UPDATE users SET password_hash=? WHERE email=?').run(b.hashSync('NEW_PASSWORD',12),'sehrcool72@gmail.com');"
```

---

## Deploying

The app is a single Node process with one on-disk SQLite file. Anything that gives you persistent disk works.

### Option A — Fly.io (cheap, persistent volume)

```bash
# one-time
fly launch --no-deploy    # pick Node.js, say "no" to Postgres
fly volumes create espdata --size 1 --region <your region>

# edit fly.toml, add under [mounts]:
#   source = "espdata"
#   destination = "/app/data"

# set secrets (do NOT commit .env)
fly secrets set JWT_SECRET="$(openssl rand -hex 32)" \
                ADMIN_EMAIL="sehrcool72@gmail.com" \
                ADMIN_PASSWORD="sehrnice1234" \
                NODE_ENV=production

fly deploy
```

### Option B — Render

1. Push this folder to GitHub.
2. New → Web Service → Node.
3. Build: `npm install`. Start: `node server/server.js`.
4. Attach a persistent disk at `/opt/render/project/src/data` (1 GB is overkill but fine).
5. Add env vars: `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `NODE_ENV=production`.

### Option C — Plain VPS (Ubuntu + Caddy)

```bash
# on the server
git clone <your repo> espclient && cd espclient
npm install --production
cp .env.example .env && nano .env     # set JWT_SECRET etc.
pm2 start server/server.js --name esp-web

# Caddyfile (auto HTTPS)
espclient.wtf {
  reverse_proxy 127.0.0.1:3000
}
```

### Production checklist

- [ ] `JWT_SECRET` is 32+ random bytes and **not** the example value.
- [ ] `NODE_ENV=production` so the session cookie gets `Secure`.
- [ ] Server is behind HTTPS (Caddy, nginx + certbot, Cloudflare, or Fly/Render built-in).
- [ ] `data/` is on persistent storage (not ephemeral container FS).
- [ ] Back up `data/app.db` — it's the whole database.
- [ ] Change the seeded admin password after first login.

---

## Admin workflow

1. Log in as the seeded admin.
2. Open **/admin**.
3. Scroll to **Site settings** — set the Discord invite URL, GitHub URL, latest version, and welcome message. Save. Those values appear instantly on every user's dashboard.
4. Scroll to **Announcements** — write a title + body, pick a tone (Info / Event / Warning / Critical), optionally pin it, and publish. Edit or delete with the row icons.
5. Click any row in **All users** to open the detail modal — promote to admin, demote to user, or delete the account. The last 40 events for that user are shown for context.

Tones map to colors on the user dashboard: `info` blue, `event` green, `warn` amber, `danger` red.

---

## Design notes

- **Kept**: hero, 3D ClickGUI scene, module explorer, launcher/servers/compare/install/FAQ sections, marquee, footer — all the "client panels" that make the site feel like the product.
- **Removed**: the in-page admin section, the two side cards ("What is tracked" and "Important note"), the top "AI-coded LiquidBounce fork" notification strip, the frontend-only password gate, and the defunct `visitor.6developer.com` API calls.
- **Added**: a cohesive dark theme for the auth + dashboard pages (Space Grotesk display, JetBrains Mono for labels), subtle `enter` stagger, reveal-on-scroll for KPI cards, animated bar-chart growth. The user dashboard uses a gradient avatar, tone-coded announcements, a dedicated Discord CTA, and a version row. No generic blue card grids, no Material/Tailwind defaults.
- **Respects** `prefers-reduced-motion`.
