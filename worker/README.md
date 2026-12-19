# Portfolio CMS Worker

A dependency-free Cloudflare Worker that serves the admin dashboard at `/admin/`,
handles GitHub OAuth sign-in and provides a small content API backed by the
GitHub Contents API.

- **Public site:** remains on GitHub Pages (`main` branch, repository root).
- **Admin dashboard:** served by this Worker from `../admin` at `/admin/`
  (requires a signed-in session).
- **API:** `/api/session`, `/api/content` and `/api/content/:file`.
- **Auth:** GitHub OAuth (`/auth/github/start` and `/auth/github/callback`)
  verified server-side, with signed HttpOnly session cookies.
- **Writes:** restricted to `data/<file>` for files listed in `ALLOWED_FILES`,
  on the configured `GITHUB_BRANCH` (currently `cms-migration`). Writes to
  `main` or `master` are refused in code.

See [`../docs/CMS.md`](../docs/CMS.md) for the complete setup and deployment
guide.

## Layout

```
worker/
├── src/
│   ├── index.js       # Worker entry point, routes, GitHub commits, admin assets
│   ├── auth.js        # GitHub OAuth, state checks and signed session cookies
│   └── validation.js  # Content schema and safety validation
├── test/
│   ├── auth.test.js
│   ├── validation.test.js
│   └── worker.test.js
├── wrangler.toml
├── .dev.vars.example
└── package.json
```

## Authentication flow

1. `GET /admin/` without a session serves a small sign-in page linking to
   `/auth/github/start`.
2. `/auth/github/start` creates a random OAuth `state`, stores it in an
   HttpOnly, Secure, `SameSite=Lax` cookie, and redirects to GitHub.
3. `/auth/github/callback` verifies the `state` cookie, exchanges the code for a
   short-lived OAuth token, reads `GET https://api.github.com/user`, and checks
   the returned numeric ID against `GITHUB_ALLOWED_USER_ID` (plus
   `GITHUB_ALLOWED_LOGIN` when configured).
4. Only the allowed account receives an HMAC-signed session cookie
   (`__Host-cms_session`, HttpOnly, Secure, `SameSite=Lax`, `Path=/`). The OAuth
   token is discarded and never stored in the cookie.
5. Every `/api/*` route except `/api/health` verifies the session cookie
   server-side. `POST /auth/logout` clears it.

`GITHUB_TOKEN` (the repository PAT) is independent from OAuth and is used only
by the Worker's GitHub Contents API client. Neither it nor the OAuth token is
ever sent to the browser.

## API

All API responses are JSON with `ok`, and either data or an `error` object. API
responses include `Cache-Control: no-store`.

### `GET /api/session`

Requires a valid session. Returns:

```json
{
  "ok": true,
  "user": { "id": 157798866, "login": "inamcodes" },
  "expiresAt": "2026-12-19T12:00:00.000Z"
}
```

### `GET /api/content`

Requires a valid session. Returns every allowed file that exists on the
configured branch.

```json
{
  "ok": true,
  "files": {
    "profile.json": {
      "content": { "...": "..." },
      "sha": "github-blob-sha"
    }
  },
  "user": { "login": "inamcodes", "id": 157798866 }
}
```

### `PUT /api/content/:file`

Requires a valid session. Request body:

```json
{
  "content": { "...": "..." },
  "baseSha": "github-blob-sha-or-null"
}
```

- Existing files require the current GitHub `sha` as `baseSha`.
- New files must send `baseSha: null` (or omit it).
- The Worker always stamps `content.updatedAt` before committing.
- Returns `{ ok, file, sha, updatedAt, user, commit }`.

Conflict response (`409`):

```json
{
  "ok": false,
  "error": { "code": "conflict", "message": "..." },
  "current": { "content": { "...": "..." }, "sha": "latest-sha" }
}
```

### Auth and status codes

| Status | Meaning |
| --- | --- |
| `302` | OAuth redirect, successful callback redirect to `/admin/`, or already signed in |
| `400` | Invalid JSON/content, bad `baseSha`, or invalid OAuth state |
| `401` | Missing/invalid/expired session, failed OAuth exchange, or unsafe strings |
| `403` | GitHub account not allowed, file not in `ALLOWED_FILES`, or origin not allowed |
| `405` | Wrong HTTP method |
| `409` | GitHub file changed since it was loaded |
| `413` | Request body over 512 KB |
| `500` | Worker configuration missing (OAuth, session or GitHub settings) |
| `502` | GitHub rejected the request or returned unreadable data |

`OPTIONS` requests are answered for CORS preflight when the `Origin` is allowed.

## Configuration

Non-secret values live in `wrangler.toml` under `[vars]`.

| Name | Purpose |
| --- | --- |
| `GITHUB_OWNER` | Repository owner, currently `inamcodes` |
| `GITHUB_REPO` | Repository name, currently `inamcodes.github.io` |
| `GITHUB_BRANCH` | Branch to read and commit to, currently `cms-migration` |
| `GITHUB_CLIENT_ID` | GitHub OAuth App Client ID (not a secret) |
| `GITHUB_ALLOWED_USER_ID` | Immutable numeric GitHub user ID allowed to sign in (`157798866`) |
| `GITHUB_ALLOWED_LOGIN` | GitHub username checked in addition to the ID (`inamcodes`) |
| `OAUTH_CALLBACK_URL` | Exact callback URL registered in the OAuth App |
| `SESSION_TTL_SECONDS` | Session lifetime in seconds (default `43200`) |
| `ALLOWED_FILES` | Comma-separated filenames under `data/` that may be accessed |
| `ALLOWED_ORIGIN` | Comma-separated extra browser origins allowed to call the API |

Required **secrets** (set with `npx wrangler secret put <NAME>`):

| Name | Purpose |
| --- | --- |
| `GITHUB_TOKEN` | Fine-grained PAT with `Contents: Read and write` on `inamcodes/inamcodes.github.io` |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App Client Secret |
| `SESSION_SECRET` | Random value of at least 32 characters used to sign session cookies |

The Worker's own origin is always allowed for same-origin API calls, so
`ALLOWED_ORIGIN` only needs the GitHub Pages origin if you host `admin/` there.
Cross-origin admin hosting is not recommended because `SameSite=Lax` session
cookies are only sent on same-site requests.

## Deploy

```bash
cd worker
npx wrangler login
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler deploy
```

Then open `https://<worker-hostname>/admin/` and sign in with the allowed
GitHub account. The callback URL registered in the GitHub OAuth App must exactly
match `OAUTH_CALLBACK_URL`:
`https://inamcodes-portfolio-cms.inamcodes.workers.dev/auth/github/callback`.

## Tests

The tests use Node's built-in test runner and Web Crypto; there are no npm
dependencies to install.

```bash
cd worker
npm test        # or: node --test
npm run check   # node --check on the source files
```

The tests mock GitHub (OAuth token exchange, `/user` and Contents API) and
cover:
- OAuth login, state cookie creation and CSRF state rejection
- Unauthorized GitHub account rejection by ID and login
- Session signing, validation, expiry, tampering and wrong-account rejection
- Logout cookie clearing and protected API routes
- OAuth and session misconfiguration
- Branch guard refusing writes to `main`/`master`
- Allowed-file enforcement and path traversal rejection
- `baseSha` conflict handling and GitHub commit payloads
- Content validation against the real `data/*.json` files
- Oversized and malformed request rejection
- CORS and `/admin/` gating/asset serving

Real end-to-end login and writes still need a deployed Worker with the OAuth
App, secrets and callback URL configured (see `docs/CMS.md`).
