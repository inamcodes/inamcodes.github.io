# Portfolio CMS — Setup and Operations

This repository powers the public portfolio from JSON files in `data/`.
A plain HTML/CSS/JS admin dashboard edits those files through a Cloudflare
Worker, which commits changes back to GitHub using the GitHub Contents API.

- **Public site:** static HTML/CSS/JS on GitHub Pages (`main`, repository root).
- **Content:** `data/*.json`, fetched once per page load by the public site.
- **Admin:** `admin/`, served by the Worker at `/admin/` (recommended).
- **API:** Cloudflare Worker at `/api/session`, `/api/content` and
  `/api/content/:file`.
- **Auth:** GitHub OAuth (only the `inamcodes` GitHub account) with signed,
  HttpOnly session cookies verified server-side by the Worker.
- **CMS writes:** committed to `cms-migration`, never `main` or `master`.

No frameworks, build tools, or npm dependencies are required for the site,
admin, or Worker.

---

## 1. Architecture

```
Visitor ──► GitHub Pages (index.html + assets/js/script.js)
                 │
                 └── fetch data/*.json (read-only, same origin)

You ──► GET /admin/  ──► Worker checks signed session cookie
             │                    │
             │ no session         │ valid session
             ▼                    ▼
        Sign-in page         Admin dashboard
             │
             └──► /auth/github/start ──► GitHub OAuth consent
                                                │
                                                ▼
                              /auth/github/callback ──► GitHub token exchange
                                                │              + GET /user
                                                ▼
                                      verify numeric user ID
                                                │
                                                ▼
                                  set HttpOnly signed session cookie

Admin dashboard ──► /api/content ──► Worker verifies session
                                      └──► GitHub Contents API (GITHUB_TOKEN)
                                                │
                                                ▼
                                      commit on cms-migration
```

### Why the Worker serves the admin

The Worker sets the OAuth state and session cookies on its own hostname. Serving
the dashboard from that same origin (`https://<worker>/admin/`) means the
dashboard and API share the cookie and avoid cross-site cookie problems.

Hosting `admin/` on GitHub Pages is not recommended with GitHub OAuth: the
`SameSite=Lax` session cookie belongs to the Worker origin and will not be sent
on cross-site API requests from GitHub Pages.

---

## 2. Repository layout

```
index.html                 Public portfolio shell; content containers use data-* hooks
assets/css/style.css       Existing theme + small content-state rules
assets/js/script.js        Fetches JSON and renders the public site safely
data/
  profile.json             Name, headline, avatar, contact, about, learning cards, CV, map, form endpoint
  socials.json             Sidebar social links
  projects.json            Categories and projects
  education.json           Education timeline
  experience.json          Work experience timeline
  volunteering.json        Volunteering cards with positions and footer links
  skills.json              Skill categories and chips with icon metadata
  certifications.json      Certifications (empty until added; section hidden while empty)
  achievements.json        Achievements (empty until added; section hidden while empty)
admin/
  index.html               Dashboard shell
  style.css                Dashboard styles + sign-in page styles
  app.js                   Dashboard logic (vanilla JS, no dependencies)
  config.js                Non-secret admin config (`apiBase`, `publicSiteUrl`)
worker/
  src/index.js             Worker entry point, routes, GitHub client, admin assets
  src/auth.js              GitHub OAuth, state checks and signed session cookies
  src/validation.js        Content schema, URL and safety validation
  test/                    Node built-in tests (mocked GitHub OAuth + Contents API)
  wrangler.toml            Worker configuration and non-secret vars
  .dev.vars.example        Local-only secret template (never commit `.dev.vars`)
  package.json             `npm test` / `npm run check` scripts, no dependencies
docs/
  CMS.md                   This guide
```

### Data notes

- Array order in the JSON is the display order on the public site. The admin has
  up/down controls for reordering.
- Each entity has a stable `id`. The admin generates unique IDs from labels for
  new entries and keeps existing IDs when editing.
- `profile.about.paragraphs` supports `**bold**` only. Everything is rendered via
  DOM APIs (`textContent` / `createElement`); raw HTML from JSON is never
  injected.
- `skills.json` stores icon metadata:
  - `{ "type": "ionicon", "value": "logo-python" }`
  - `{ "type": "fontawesome", "value": "fa-brands fa-java" }`
  - `{ "type": "image", "value": "assets/images/icon.svg" }`
  - `null` for no icon.
- Image/logo fields accept an existing repository path such as
  `assets/images/ChessMate.png` or an `https://` URL. The CMS does not upload
  images; commit new image files with git first (or enter an external URL).
- `certifications` and `achievements` start empty by design because the original
  site had no public sections for them. Their public sections are hidden while
  the arrays are empty and appear once an entry is added.

---

## 3. Public site behavior

`assets/js/script.js` fetches all nine files once per page load with
`Promise.allSettled`, `cache: 'no-cache'`, and `Accept: application/json`. Each
response is cached in memory for the page lifetime. It:

- renders contacts, social icons, about paragraphs, learning cards, education,
  experience, volunteering, skills, projects, certifications and achievements;
- builds DOM with `createElement` / `textContent` / `DocumentFragment`-style
  append helpers and a small safe `**bold**` parser;
- skips malformed entries and hides empty optional sections;
- shows a status message if some files fail, while keeping the rest of the page
  usable;
- preserves the existing navigation, sidebar toggle, CV download, Formspree
  contact form, toast, project filters, and guarded testimonial modal code;
- never fetches anything from the Worker or admin API.

The public site still works for its original external resources (Google Fonts,
Font Awesome, Ionicons, Google Analytics, Statcounter, Formspree, Dante AI
chatbot, Google Maps embed, raw GitHub CV URL).

---

## 4. Admin dashboard

Open `https://<worker-hostname>/admin/` after deploying.

- **Sign in:** unauthenticated visits show a sign-in page with a
  **Sign in with GitHub** button. Only the configured GitHub account can
  complete the OAuth flow.
- **Sign out:** the **Sign out** button in the top bar calls `POST /auth/logout`
  and returns to the sign-in screen.
- **Session expiry:** if the session expires while the dashboard is open, API
  calls return `401` and the dashboard shows a sign-in link instead of saving.

The dashboard provides:

- **Overview:** counts for projects, experience, skills, certifications,
  education, volunteering, achievements and social links, plus each file's
  `updatedAt` and the latest update time.
- **Profile:** identity, avatar, CV URL, contact details, about title/bio,
  map embed, contact form endpoint, plus full management of learning cards and
  their linked icons.
- **Social links:** add, edit, delete, reorder, icon selection.
- **Projects:** add, edit, delete, reorder, **featured** flag toggle, category
  management (renaming keeps stable IDs; deleting a category in use is blocked),
  and a live **card preview** in the editor.
- **Experience / Education / Volunteering:** add, edit, delete, reorder.
  Volunteering supports nested positions and footer links.
- **Skills:** categories with nested skill items and icon metadata, reorder and
  delete.
- **Certifications / Achievements:** add, edit, delete, reorder. The public
  section appears automatically when the list is non-empty.
- **Validation and feedback:** browser + manual validation, Worker validation
  errors shown as a banner/toast, delete confirmation dialogs, and success
  notifications.
- **Conflict handling:** every save sends the GitHub `baseSha` it loaded. If the
  file changed meanwhile, the Worker returns `409` with the latest content and
  the dashboard asks whether to reload it.

`admin/config.js` contains only non-secret settings:

```js
window.PORTFOLIO_ADMIN_CONFIG = {
  apiBase: "",
  publicSiteUrl: "https://inamcodes.github.io/"
};
```

- `apiBase: ""` means "same origin as the dashboard" (recommended Worker setup).
- `publicSiteUrl` is used for the "View live site" link and project image
  previews.

---

## 5. Prerequisites

You need:

1. A GitHub account with admin access to `inamcodes/inamcodes.github.io`.
2. A Cloudflare account with Workers enabled. Cloudflare Access/Zero Trust is
   no longer required for the CMS.
3. Node.js 20+ and npm/npx available locally for Wrangler.
4. This repository on the `cms-migration` branch (or merged to `main` when ready
   to publish).

Never commit a GitHub token, OAuth client secret, session secret, Cloudflare API
token, `.dev.vars`, or `.wrangler/`. Those paths are ignored by `.gitignore`.

---

## 6. GitHub setup

### 6.1 Repository PAT for content writes

1. GitHub → **Settings** → **Developer settings** → **Personal access tokens**
   → **Fine-grained tokens** → **Generate new token**.
2. **Repository access:** Only select repositories →
   `inamcodes/inamcodes.github.io`.
3. **Permissions:**
   - **Contents:** Read and write (required to read files and create commits).
   - **Metadata:** Read-only (usually selected automatically).
4. Generate the token and copy it once. It starts with `github_pat_...`.
5. Store it as the Worker secret named `GITHUB_TOKEN`:

   ```bash
   cd worker
   npx wrangler secret put GITHUB_TOKEN
   ```

The Worker uses this token only server-side for the GitHub Contents API. It is
never returned to the browser and is not used for login.

### 6.2 GitHub OAuth App

1. GitHub → **Settings** → **Developer settings** → **OAuth Apps** →
   **New OAuth App**.
2. Fill in:
   - **Application name:** e.g. `Portfolio CMS`
   - **Homepage URL:** `https://inamcodes-portfolio-cms.inamcodes.workers.dev/admin/`
     (or `https://inamcodes.github.io/`)
   - **Authorization callback URL:**

     ```text
     https://inamcodes-portfolio-cms.inamcodes.workers.dev/auth/github/callback
     ```

3. Create the app. Copy:
   - **Client ID** → non-secret Worker variable `GITHUB_CLIENT_ID` in
     `worker/wrangler.toml` (or the Cloudflare dashboard).
   - **Client Secret** → Worker secret `GITHUB_CLIENT_SECRET`:

     ```bash
     cd worker
     npx wrangler secret put GITHUB_CLIENT_SECRET
     ```

The callback URL must match exactly (scheme, hostname and path). If you attach a
custom domain to the Worker, register and use that domain's callback URL instead
and update `OAUTH_CALLBACK_URL`.

### 6.3 GitHub Pages

The public site is served from `main` at `https://inamcodes.github.io/` using the
legacy Pages build (branch `main`, folder `/`). No build step is needed.

**Important branch note:** the CMS Worker reads and commits to `GITHUB_BRANCH`,
which is configured as `cms-migration`, and the Worker refuses writes to `main`
or `master`. Edits saved in the dashboard therefore create commits on
`cms-migration`; the public Pages site on `main` will not change until you
review and merge `cms-migration` into `main`. Do not change `GITHUB_BRANCH` to
`main`.

---

## 7. GitHub OAuth and session security

### 7.1 Login flow

1. `GET /auth/github/start` generates a random `state` value (32 bytes),
   stores it in a short-lived `__Host-cms_oauth_state` cookie
   (`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`) and redirects to
   `https://github.com/login/oauth/authorize` with the Client ID, callback URL
   and `state`.
2. `GET /auth/github/callback` checks that the `state` query parameter matches
   the cookie before exchanging anything. Missing, mismatched or cancelled
   attempts are rejected (`400`/`403`) and no token exchange occurs.
3. The Worker exchanges the `code` at GitHub using `GITHUB_CLIENT_ID` and
   `GITHUB_CLIENT_SECRET`, then calls `GET https://api.github.com/user` with the
   temporary OAuth token.
4. The Worker checks the immutable numeric GitHub user ID against
   `GITHUB_ALLOWED_USER_ID` (`157798866`) and the login against
   `GITHUB_ALLOWED_LOGIN` (`inamcodes`) server-side. Any other account receives
   `403` and no session.
5. On success the OAuth token is discarded. The Worker sets a signed session
   cookie and redirects to `/admin/`.

### 7.2 Session cookie

- Name: `__Host-cms_session`
- Attributes: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=<SESSION_TTL_SECONDS>`
- No `Domain` attribute, so the `__Host-` prefix requirements are satisfied.
- Value: base64url JSON claims (`v`, `sub` = GitHub user ID, `login`, `iat`,
  `exp`) plus an HMAC-SHA256 signature using `SESSION_SECRET`.
- The cookie never contains the OAuth access token or the repository PAT.
- Every `/api/*` request except `/api/health` verifies the signature, expiry and
  allowed GitHub account server-side.
- `POST /auth/logout` clears the cookie. Because sessions are stateless signed
  cookies, rotating `SESSION_SECRET` invalidates every existing session.

`SESSION_SECRET` must be a random value of at least 32 characters. Generate one
locally and store it as a Worker secret:

```bash
openssl rand -base64 48
cd worker
npx wrangler secret put SESSION_SECRET
```

Do not commit the value.

### 7.3 Removed Cloudflare Access code

Cloudflare Access JWT verification (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`,
`ALLOWED_EMAIL`, JWKS caching and `CF-Access-Jwt-Assertion` handling) has been
removed from the Worker. You can delete any existing Access application that
was protecting the Worker hostname (optional but recommended so it does not
redirect or block the new OAuth routes). The CMS no longer depends on Zero
Trust.

---

## 8. Configure and deploy the Worker

Edit `worker/wrangler.toml` `[vars]` and confirm:

```toml
[vars]
GITHUB_OWNER = "inamcodes"
GITHUB_REPO = "inamcodes.github.io"
GITHUB_BRANCH = "cms-migration"
GITHUB_CLIENT_ID = "YOUR_GITHUB_OAUTH_CLIENT_ID"
GITHUB_ALLOWED_USER_ID = "157798866"
GITHUB_ALLOWED_LOGIN = "inamcodes"
OAUTH_CALLBACK_URL = "https://inamcodes-portfolio-cms.inamcodes.workers.dev/auth/github/callback"
SESSION_TTL_SECONDS = "43200"
ALLOWED_FILES = "profile.json,socials.json,projects.json,education.json,experience.json,volunteering.json,skills.json,certifications.json,achievements.json"
ALLOWED_ORIGIN = "https://inamcodes.github.io"
```

Replace `YOUR_GITHUB_OAUTH_CLIENT_ID` with the Client ID from the GitHub OAuth
App. Keep `GITHUB_CLIENT_SECRET`, `SESSION_SECRET` and `GITHUB_TOKEN` as Worker
secrets only.

Notes:

- `ALLOWED_FILES` is the complete write allowlist. Paths are always resolved as
  `data/<file>` in `GITHUB_REPO`; the API cannot write outside `data/`.
- `GITHUB_BRANCH` is `cms-migration`. Writes to `main` or `master` are rejected
  by the Worker with `write_branch_forbidden`.
- The Worker's own origin is always allowed for same-origin API calls, so
  `ALLOWED_ORIGIN` only needs extra origins such as GitHub Pages.
- `worker/wrangler.toml` uses `[assets] directory = "../admin"` with
  `run_worker_first = true`, so the Worker serves the dashboard at `/admin/`
  and handles API/auth routes itself. This was verified with:
  `npx wrangler deploy --dry-run` (Wrangler 4.176).
- If your Wrangler version rejects an assets directory outside the config
  directory, copy `admin/` into `worker/public/` for deployment and point
  `directory` at `"public"` instead. Keep `admin/` as the source of truth.
- `workers_dev = true` in `wrangler.toml` enables the
  `*.workers.dev` hostname. If your Cloudflare dashboard has disabled the
  Workers Dev route for `inamcodes-portfolio-cms`, the callback URL will return
  a 404/1042 until it is enabled or a custom domain route is added.

Deploy:

```bash
cd worker
npx wrangler login
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler deploy
```

Check the required secrets exist (names only, values are never shown):

```bash
npx wrangler secret list
```

Wrangler prints the deployed Worker URL. The configured callback is:

```text
https://inamcodes-portfolio-cms.inamcodes.workers.dev/auth/github/callback
```

Verify:

```bash
# Public liveness check (no login needed):
curl -i https://inamcodes-portfolio-cms.inamcodes.workers.dev/api/health

# Protected API should return 401 JSON without a session:
curl -i https://inamcodes-portfolio-cms.inamcodes.workers.dev/api/content

# Unauthenticated /admin/ should return the sign-in page:
curl -i https://inamcodes-portfolio-cms.inamcodes.workers.dev/admin/
```

Then open `https://inamcodes-portfolio-cms.inamcodes.workers.dev/admin/` in a
browser and click **Sign in with GitHub**.

What happens on first load:

1. The Worker sees no session cookie and serves the sign-in page.
2. Clicking **Sign in with GitHub** goes to `/auth/github/start`, then GitHub.
3. After GitHub redirects to `/auth/github/callback`, the Worker verifies the
   state and GitHub account, sets the session cookie and redirects to `/admin/`.
4. The dashboard calls `GET /api/content`; the Worker verifies the session,
   reads each allowed `data/*.json` from `GITHUB_BRANCH`, and returns content
   plus file SHAs.
5. Saving a section calls `PUT /api/content/<file>` with `baseSha`.
6. The Worker verifies the session, refuses protected branches, validates the
   content, stamps `updatedAt`, and commits to `cms-migration`.
7. Merge `cms-migration` to `main` when you want GitHub Pages to publish the
   changes.

### Local development

```bash
cd worker
npm test          # 64 mocked tests, no network or secrets needed
npm run check     # syntax checks
```

To run locally with `wrangler dev`:

1. Copy `worker/.dev.vars.example` to `worker/.dev.vars` and fill in real local
   placeholders (never commit `.dev.vars`).
2. Set `OAUTH_CALLBACK_URL=http://localhost:8787/auth/github/callback`. GitHub
   OAuth Apps accept one callback URL per app; use a separate development OAuth
   App or temporarily update the callback URL in GitHub while testing locally.
3. Run `npx wrangler dev` and open `http://localhost:8787/admin/`.

Never use production secrets in a committed file.

---

## 9. Data update workflow

1. Open the Worker `/admin/` URL and sign in with the allowed GitHub account.
2. Edit a section and click Save. The dialog shows validation errors without
   closing; successful saves show a toast and update the overview counts.
3. If someone else changed the same file, the dashboard asks whether to reload
   the latest version. Choosing reload discards your local edit; cancelling
   leaves the dialog open and restores the last saved state.
4. Saves commit to `cms-migration`. Review and merge the branch into `main` when
   ready to publish through GitHub Pages.
5. After merging, wait for the GitHub Pages rebuild, then refresh the public
   site. If the change is not visible immediately, GitHub Pages CDN caching may
   need a few minutes; the public site also sends `cache: "no-cache"`.

### Validating content manually

Run the Worker test suite, which validates the current `data/*.json` files:

```bash
cd worker
npm test
```

The Worker also rejects invalid content on every `PUT` with `400` and a
structured error message.

---

## 10. API reference

Base URL: `https://inamcodes-portfolio-cms.inamcodes.workers.dev`.

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/admin/` | GET | Session; otherwise sign-in page | Admin dashboard |
| `/auth/github/start` | GET | none | Start GitHub OAuth; redirects to GitHub |
| `/auth/github/callback` | GET | OAuth `state` cookie + GitHub code | Complete login and set session cookie |
| `/auth/logout` | POST | none (clears session cookie) | Sign out |
| `/api/session` | GET | Session cookie | Current GitHub user and session expiry |
| `/api/health` | GET | none | `{ "ok": true }` liveness check |
| `/api/content` | GET | Session cookie | Read all allowed files |
| `/api/content/:file` | PUT | Session cookie | Validate and commit one allowed file |
| `/api/*` | OPTIONS | none | CORS preflight for allowed origins |

Request body for `PUT /api/content/:file`:

```json
{
  "content": { "...": "..." },
  "baseSha": "current-github-blob-sha"
}
```

- For an existing file, `baseSha` is required and must match the current file SHA.
- For a new file, send `baseSha: null`.
- The Worker overwrites `content.updatedAt` with the current ISO timestamp.

Responses are JSON except browser-facing auth/admin pages:

```json
{
  "ok": true,
  "files": { "profile.json": { "content": {}, "sha": "..." } },
  "user": { "login": "inamcodes", "id": 157798866 }
}
```

```json
{ "ok": false, "error": { "code": "invalid_content", "message": "..." } }
```

Validation covers:

- allowed filename and JSON object shape;
- file-specific required fields and types;
- unique stable IDs;
- project category references;
- image/asset paths (`assets/...` without `..`) and `http(s)` URLs;
- email format;
- safe strings (rejects `<script>`, `javascript:`, inline event handlers,
  `iframe`/`object`/`embed`, NUL characters, oversized strings);
- forbidden keys (`__proto__`, `constructor`, `prototype`);
- maximum body size of 512 KB.

No secrets are ever returned in API responses or error messages.

---

## 11. Security summary

- **OAuth state:** random per-login `state` stored in an HttpOnly cookie and
  compared before any token exchange, protecting the callback from login CSRF.
- **Account restriction:** the GitHub user ID and login returned by GitHub's
  `/user` endpoint are verified server-side; only `inamcodes` can obtain a
  session.
- **Session cookie:** HMAC-SHA256 signed, HttpOnly, Secure, `SameSite=Lax`,
  `Path=/`, `__Host-` prefix, bounded lifetime. Contains only the GitHub
  identity and timestamps.
- **Token isolation:** `GITHUB_TOKEN`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`
  and the temporary OAuth token exist only server-side. The OAuth token is
  discarded after the `/user` lookup.
- **API protection:** every CMS route requires a valid session; `/admin/`
  serves only the sign-in page without one.
- **Branch restriction:** writes are refused unless `GITHUB_BRANCH` is a
  non-protected branch; `main` and `master` are hard-blocked.
- **Least privilege:** the repository PAT is fine-grained and scoped to only
  `inamcodes/inamcodes.github.io` with `Contents: Read and write`.
- **Path restriction:** API writes are limited to `data/<file>` for filenames in
  `ALLOWED_FILES`; traversal is rejected.
- **Concurrency:** GitHub `baseSha` checks prevent blind overwrites and return a
  conflict with current content.
- **Output safety:** the public site and admin use DOM APIs/textContent for
  rendering; the Worker rejects unsafe HTML/JS patterns before committing.
- **CORS:** only the Worker origin plus explicitly configured origins can make
  credentialed API calls; `Access-Control-Allow-Credentials: true` is returned
  only for those origins.
- **Headers:** API responses use `Cache-Control: no-store` and
  `X-Content-Type-Options: nosniff`; admin assets and sign-in pages also set
  `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`; the sign-in page
  sends a restrictive Content-Security-Policy.

---

## 12. Testing checklist

### Automated

```bash
# From repository root
python3 - <<'PY'
import json, pathlib
for path in sorted(pathlib.Path('data').glob('*.json')):
    json.loads(path.read_text())
    print('OK', path)
PY

node --check assets/js/script.js
node --check admin/app.js
cd worker
npm run check
npm test
npx wrangler deploy --dry-run   # validates Worker config and admin assets
```

### Manual browser checks

Public site:

1. Serve locally: `python3 -m http.server 8000` from the repository root, then
   open `http://localhost:8000/`.
2. Confirm the sidebar shows the name, headline, avatar and contact/social
   links; the About page shows bio paragraphs and four learning cards.
3. Switch to Resume and confirm education, experience, volunteering cards,
   skills categories and skill chips render. Certifications/Achievements stay
   hidden while empty.
4. Switch to Projects and test both the filter buttons and the mobile category
   select. Confirm two project cards and their links.
5. Switch to Inam and Contact; confirm the chatbot iframe, map, Formspree form,
   and CV download still work.
6. Resize to mobile width and test the sidebar toggle and navigation.
7. In DevTools → Network, confirm only `data/*.json` are fetched for content,
   once each, and no `/api/*` requests occur.
8. Temporarily rename one JSON file and reload to see the error banner and
   graceful fallback; restore it afterward.

Admin/Worker (requires deployment):

1. Open `https://<worker-hostname>/admin/` in a private window; confirm the
   sign-in page appears and `/api/content` returns `401` without a session.
2. Click **Sign in with GitHub** with the allowed account; confirm the OAuth
   consent screen uses the callback URL above, then lands on `/admin/` with
   overview counts and last-updated values matching `data/*.json`.
3. Confirm the `__Host-cms_session` cookie is HttpOnly, Secure, `SameSite=Lax`,
   and that no OAuth client secret, PAT or OAuth token is visible in browser
   storage, network responses, or cookies.
4. Edit a profile field, save, and confirm the success toast, updated
   `updatedAt`, and a new commit on `cms-migration`.
5. Add, edit, reorder, and delete a project; verify the preview card updates
   before saving. Toggle **Feature** and save.
6. Delete an item and confirm the confirmation dialog appears; cancel once, then
   confirm.
7. Edit the same file in another tab, save there, then save in the first tab and
   confirm the conflict dialog offers to reload the latest version.
8. Try an invalid email or unsafe string (for example `<script>alert(1)</script>`)
   and confirm validation feedback.
9. Sign in with a different GitHub account and confirm `403` and no session;
   confirm tampering with the session cookie returns `401`.
10. Click **Sign out** and confirm the sign-in page returns and API calls are
    rejected.
11. Confirm `GET /api/content` responses do not contain `GITHUB_TOKEN`,
    `GITHUB_CLIENT_SECRET`, `SESSION_SECRET` or the OAuth token.

---

## 13. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| GitHub says `redirect_uri` is not associated with this application | Callback URL in GitHub OAuth App does not exactly match `OAUTH_CALLBACK_URL` | Update the OAuth App callback URL to the exact `/auth/github/callback` URL and redeploy if needed |
| Callback returns 404 / Cloudflare error 1042 | Worker `workers.dev` route disabled or wrong hostname | Enable `workers_dev` (or attach a custom domain) and use that hostname in the callback URL |
| `400` "sign-in request could not be verified" | OAuth state cookie missing, expired, or mismatched | Retry from `/admin/`; ensure cookies are enabled and the callback is opened on the same hostname |
| `403` "not allowed to manage" | Signed in to a different GitHub account | Sign out of GitHub or use the `inamcodes` account; verify `GITHUB_ALLOWED_USER_ID` and `GITHUB_ALLOWED_LOGIN` |
| `500 server_misconfigured` | Missing `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, `GITHUB_ALLOWED_USER_ID`, or `GITHUB_TOKEN` | Set Worker vars/secrets and redeploy |
| `401 session_invalid` / `session_expired` | Cookie tampered, `SESSION_SECRET` changed, or session expired | Sign in again; adjust `SESSION_TTL_SECONDS` if needed |
| `500 write_branch_forbidden` | `GITHUB_BRANCH` is `main` or `master` | Set `GITHUB_BRANCH = "cms-migration"` and redeploy |
| `409 conflict` | File changed on GitHub since it was loaded | Reload the latest version in the dashboard and reapply the edit |
| `502 github_auth_failed` | PAT expired or lacks Contents write | Regenerate the fine-grained token and update `GITHUB_TOKEN` |
| `502 github_error` | GitHub API error or rate limit | Retry; check GitHub status and token permissions |
| `400 invalid_content` | Content failed schema/safety validation | Read the error message; fix the field |
| Admin shows "Connection error" / 404 | Dashboard hosted on GitHub Pages without `apiBase` | Use the Worker-served `/admin/` instead |
| CORS/cookie problem on cross-origin admin | `SameSite=Lax` cookie not sent cross-site | Use the same-origin Worker admin at `/admin/` |
| Public site shows old JSON | Commits are on `cms-migration` or Pages/CDN cache | Merge `cms-migration` to `main`, wait for Pages, hard-refresh |

---

## 14. Limitations and notes

- **No image uploads:** add images via git or use external URLs.
- **Single allowed account:** only the configured GitHub account can sign in;
  there are no per-section roles or multiple editors.
- **Stateless sessions:** logout clears the browser cookie; rotating
  `SESSION_SECRET` invalidates all outstanding sessions.
- **Direct commits to `cms-migration`:** saves commit there and trigger the
  normal GitHub workflow. They do not publish to GitHub Pages until merged to
  `main`.
- **No rollback UI:** use GitHub history or `git revert` to undo a commit; every
  saved state is a git commit.
- **GitHub API rate limits:** fine-grained token requests are subject to GitHub
  limits; normal manual editing is far below them.
- **External services:** Formspree, maps, fonts, analytics, Font Awesome,
  Ionicons and the Dante AI chatbot still load from their existing providers and
  must remain reachable.
- **Original typos preserved:** content strings such as `Bachalor of Computer
  Science (BSCS)` and `What i'm learning` were kept as they appeared on the
  original site; edit them in the dashboard if desired.

---

## 15. Commit and push commands

The migration work is on branch `cms-migration` and is intentionally not
committed yet. After reviewing `git diff` and running the tests:

```bash
cd /home/inam/Study/projects/inamcodes.github.io

git status --short
git diff

# Stage all migration files
git add .gitignore index.html assets/css/style.css assets/js/script.js data admin worker docs

# Review what will be committed
git diff --cached --stat

git commit -m "Migrate portfolio to JSON content with admin dashboard and GitHub OAuth Worker"

# Push the migration branch (does not touch main)
git push -u origin cms-migration
```

Do **not** push to `main` until you have deployed the Worker, configured the
GitHub OAuth App and secrets, and tested the admin end to end. To publish the
public site later, merge `cms-migration` into `main` through a pull request (or
fast-forward after review) so GitHub Pages updates from `main`.
