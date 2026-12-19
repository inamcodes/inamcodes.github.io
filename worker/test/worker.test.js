import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  clearSessionCookie,
  createSessionCookie
} from '../src/auth.js';
import { DEFAULT_ALLOWED_FILES } from '../src/validation.js';

const ORIGIN = 'https://cms.example.com';
const CALLBACK_URL = `${ORIGIN}/auth/github/callback`;
const CLIENT_ID = 'test-client-id';
const CLIENT_SECRET = 'test-client-secret';
const SESSION_SECRET = 'test-session-secret-that-is-at-least-32-characters-long';
const ALLOWED_USER_ID = '157798866';
const ALLOWED_LOGIN = 'inamcodes';

function readData(file) {
  const url = new URL(`../../data/${file}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function getSetCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  return (response.headers.get('set-cookie') || '').split(/,\s*(?=__Host-)/).filter(Boolean);
}

function extractCookiePair(setCookies, name) {
  const found = setCookies.find((cookie) => cookie.startsWith(`${name}=`));
  return found ? found.split(';')[0] : '';
}

let store;
let commits;
let shaCounter;
let originalFetch;
let oauthRequests;
let oauthUserRequests;
let mockGitHubUser;
let mockTokenResponse;

async function mockFetch(url, init = {}) {
  const parsed = new URL(url);

  if (parsed.hostname === 'github.com') {
    assert.equal(parsed.pathname, '/login/oauth/access_token');
    assert.equal(init.method, 'POST');

    const body = new URLSearchParams(init.body);
    oauthRequests.push({
      clientId: body.get('client_id'),
      clientSecret: body.get('client_secret'),
      code: body.get('code'),
      redirectUri: body.get('redirect_uri')
    });

    if (mockTokenResponse) return jsonResponse(mockTokenResponse, 200);

    if (body.get('code') === 'good-code') {
      return jsonResponse({ access_token: 'oauth-access-token', token_type: 'bearer' });
    }

    return jsonResponse({ error: 'bad_verification_code' });
  }

  if (parsed.hostname === 'api.github.com' && parsed.pathname === '/user') {
    assert.equal(init.headers.Authorization, 'Bearer oauth-access-token');
    oauthUserRequests.push(true);
    return jsonResponse(mockGitHubUser);
  }

  if (parsed.hostname === 'api.github.com') {
    assert.equal(init.headers.Authorization, 'Bearer test-token', 'content API must use the repository PAT');
    const prefix = '/repos/inamcodes/inamcodes.github.io/contents/';
    assert.ok(parsed.pathname.startsWith(prefix), `unexpected GitHub path: ${parsed.pathname}`);
    const file = decodeURIComponent(parsed.pathname.slice(prefix.length));
    const method = String(init.method || 'GET').toUpperCase();

    if (method === 'GET') {
      assert.equal(parsed.searchParams.get('ref'), 'cms-migration');
      const entry = store.get(file);
      if (!entry) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse({
        type: 'file',
        path: `data/${file}`,
        sha: entry.sha,
        content: Buffer.from(`${JSON.stringify(entry.content, null, 2)}\n`, 'utf8').toString('base64')
      });
    }

    if (method === 'PUT') {
      const body = JSON.parse(init.body);
      const existing = store.get(file);

      if ((existing && body.sha !== existing.sha) || (!existing && body.sha)) {
        return jsonResponse({ message: 'sha does not match' }, 409);
      }

      const content = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
      shaCounter += 1;
      const sha = shaCounter.toString(16).padStart(40, '0');
      store.set(file, { content, sha });
      commits.push({ file, message: body.message, content, branch: body.branch });

      return jsonResponse({
        content: { sha },
        commit: {
          sha: 'commit-sha',
          html_url: 'https://github.com/inamcodes/inamcodes.github.io/commit/commit-sha'
        }
      });
    }
  }

  throw new Error(`Unexpected fetch: ${url}`);
}

function makeEnv(overrides = {}) {
  return {
    GITHUB_OWNER: 'inamcodes',
    GITHUB_REPO: 'inamcodes.github.io',
    GITHUB_BRANCH: 'cms-migration',
    GITHUB_TOKEN: 'test-token',
    GITHUB_CLIENT_ID: CLIENT_ID,
    GITHUB_CLIENT_SECRET: CLIENT_SECRET,
    SESSION_SECRET,
    GITHUB_ALLOWED_USER_ID: ALLOWED_USER_ID,
    GITHUB_ALLOWED_LOGIN: ALLOWED_LOGIN,
    SESSION_TTL_SECONDS: '3600',
    OAUTH_CALLBACK_URL: CALLBACK_URL,
    ALLOWED_FILES: DEFAULT_ALLOWED_FILES.join(','),
    ALLOWED_ORIGIN: 'https://inamcodes.github.io',
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/index.html') {
          return new Response('<!doctype html><title>Admin</title>', {
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        }
        if (path === '/app.js') {
          return new Response('console.log("admin");', {
            headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
          });
        }
        if (path === '/style.css') {
          return new Response('body{}', {
            headers: { 'Content-Type': 'text/css; charset=utf-8' }
          });
        }
        return new Response('Not found', { status: 404 });
      }
    },
    ...overrides
  };
}

async function sessionFor(env, user = { id: Number(ALLOWED_USER_ID), login: ALLOWED_LOGIN }) {
  const session = await createSessionCookie(user, env);
  return {
    ...session,
    header: `${SESSION_COOKIE}=${encodeURIComponent(session.token)}`
  };
}

async function request(
  env,
  path,
  { method = 'GET', body, headers = {}, cookie, anonymous = false } = {}
) {
  const requestHeaders = new Headers(headers);

  if (cookie !== undefined) {
    if (cookie) requestHeaders.set('Cookie', cookie);
  } else if (!anonymous) {
    const session = await sessionFor(env);
    requestHeaders.set('Cookie', session.header);
  }

  return worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    }),
    env
  );
}

async function beginOAuth(env) {
  const start = await request(env, '/auth/github/start', { anonymous: true });
  const location = new URL(start.headers.get('Location'));
  const state = location.searchParams.get('state');
  const stateCookie = extractCookiePair(getSetCookies(start), STATE_COOKIE);
  return { start, location, state, stateCookie };
}

async function oauthCallback(env, { code, state, stateCookie, error } = {}) {
  const url = new URL(CALLBACK_URL);

  if (code) url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  if (error) url.searchParams.set('error', error);

  const headers = new Headers();
  if (stateCookie) headers.set('Cookie', stateCookie);

  return worker.fetch(new Request(url.toString(), { headers }), env);
}

async function putFile(env, file, content, baseSha, headers = {}) {
  return request(env, `/api/content/${file}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: { content, baseSha: baseSha ?? null }
  });
}

test.beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  commits = [];
  oauthRequests = [];
  oauthUserRequests = [];
  mockGitHubUser = { id: Number(ALLOWED_USER_ID), login: ALLOWED_LOGIN };
  mockTokenResponse = null;
  shaCounter = 0;
  store = new Map();

  for (const file of ['profile.json', 'socials.json', 'projects.json']) {
    shaCounter += 1;
    store.set(file, {
      content: readData(file),
      sha: shaCounter.toString(16).padStart(40, '0')
    });
  }
});

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

/* -------------------------------------------------------------------------- */
/*  OAuth                                                                      */
/* -------------------------------------------------------------------------- */

test('GET /auth/github/start redirects to GitHub with a state cookie', async () => {
  const env = makeEnv();
  const response = await request(env, '/auth/github/start', { anonymous: true });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');

  const location = new URL(response.headers.get('Location'));
  assert.equal(location.origin, 'https://github.com');
  assert.equal(location.pathname, '/login/oauth/authorize');
  assert.equal(location.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(location.searchParams.get('redirect_uri'), CALLBACK_URL);
  assert.equal(location.searchParams.get('allow_signup'), 'false');
  assert.ok(location.searchParams.get('state'));

  const cookies = getSetCookies(response);
  assert.equal(cookies.length, 1);
  assert.match(cookies[0], /^__Host-cms_oauth_state=[A-Za-z0-9_-]+;/);
  assert.match(cookies[0], /HttpOnly/);
  assert.match(cookies[0], /Secure/);
  assert.match(cookies[0], /SameSite=Lax/);
  assert.match(cookies[0], /Path=\//);
  assert.match(cookies[0], /Max-Age=600/);
  assert.equal(cookies[0].includes('__Host-cms_session='), false);
});

test('GET /auth/github/start skips GitHub when already signed in', async () => {
  const env = makeEnv();
  const response = await request(env, '/auth/github/start');

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), `${ORIGIN}/admin/`);
});

test('OAuth callback completes login and sets a secure session cookie', async () => {
  const env = makeEnv();
  const { state, stateCookie } = await beginOAuth(env);

  const response = await oauthCallback(env, { code: 'good-code', state, stateCookie });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), `${ORIGIN}/admin/`);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');

  const cookies = getSetCookies(response);
  const sessionSetCookie = cookies.find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
  assert.ok(sessionSetCookie, 'session cookie should be set');
  assert.match(sessionSetCookie, /HttpOnly/);
  assert.match(sessionSetCookie, /Secure/);
  assert.match(sessionSetCookie, /SameSite=Lax/);
  assert.match(sessionSetCookie, /Path=\//);
  assert.match(sessionSetCookie, /Max-Age=3600/);
  assert.ok(cookies.some((cookie) => cookie.startsWith(`${STATE_COOKIE}=;`)), 'state cookie should be cleared');

  assert.equal(oauthRequests.length, 1);
  assert.deepEqual(oauthRequests[0], {
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    code: 'good-code',
    redirectUri: CALLBACK_URL
  });
  assert.equal(oauthUserRequests.length, 1);

  const sessionPair = sessionSetCookie.split(';')[0];
  const sessionResponse = await request(env, '/api/session', { cookie: sessionPair });
  assert.equal(sessionResponse.status, 200);
  const sessionPayload = await sessionResponse.json();
  assert.equal(sessionPayload.ok, true);
  assert.deepEqual(sessionPayload.user, { id: Number(ALLOWED_USER_ID), login: ALLOWED_LOGIN });
  assert.ok(sessionPayload.expiresAt);

  const contentResponse = await request(env, '/api/content', { cookie: sessionPair });
  assert.equal(contentResponse.status, 200);

  const sessionText = JSON.stringify(sessionPair);
  assert.equal(sessionText.includes('oauth-access-token'), false);
  assert.equal(sessionText.includes(CLIENT_SECRET), false);
});

test('OAuth callback rejects missing, mismatched and cancelled state before token exchange', async () => {
  const env = makeEnv();
  const { state, stateCookie } = await beginOAuth(env);

  const missingCookie = await oauthCallback(env, { code: 'good-code', state });
  assert.equal(missingCookie.status, 400);
  assert.match(await missingCookie.text(), /could not be verified/i);
  assert.equal(oauthRequests.length, 0);
  assert.ok(getSetCookies(missingCookie).some((cookie) => cookie.startsWith(`${STATE_COOKIE}=;`)));

  const mismatched = await oauthCallback(env, {
    code: 'good-code',
    state: `${state}-tampered`,
    stateCookie
  });
  assert.equal(mismatched.status, 400);
  assert.equal(oauthRequests.length, 0);

  const missingState = await oauthCallback(env, { code: 'good-code', stateCookie });
  assert.equal(missingState.status, 400);
  assert.equal(oauthRequests.length, 0);

  const cancelled = await oauthCallback(env, { error: 'access_denied', stateCookie });
  assert.equal(cancelled.status, 403);
  assert.match(await cancelled.text(), /cancelled/i);
  assert.equal(oauthRequests.length, 0);
});

test('OAuth callback rejects unauthorized GitHub accounts', async () => {
  const env = makeEnv();

  mockGitHubUser = { id: 999999, login: ALLOWED_LOGIN };
  let flow = await beginOAuth(env);
  let response = await oauthCallback(env, { code: 'good-code', state: flow.state, stateCookie: flow.stateCookie });
  assert.equal(response.status, 403);
  assert.match(await response.text(), /not allowed/i);
  assert.equal(
    getSetCookies(response).some((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`)),
    false
  );

  mockGitHubUser = { id: Number(ALLOWED_USER_ID), login: 'someone-else' };
  flow = await beginOAuth(env);
  response = await oauthCallback(env, { code: 'good-code', state: flow.state, stateCookie: flow.stateCookie });
  assert.equal(response.status, 403);
  assert.equal(
    getSetCookies(response).some((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`)),
    false
  );
});

test('OAuth callback rejects a failed token exchange', async () => {
  const env = makeEnv();
  const { state, stateCookie } = await beginOAuth(env);

  const response = await oauthCallback(env, { code: 'bad-code', state, stateCookie });
  assert.equal(response.status, 401);
  assert.match(await response.text(), /not completed/i);
  assert.equal(oauthUserRequests.length, 0);
  assert.equal(
    getSetCookies(response).some((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`)),
    false
  );
});

/* -------------------------------------------------------------------------- */
/*  Sessions and logout                                                        */
/* -------------------------------------------------------------------------- */

test('protected API routes reject missing, invalid, expired and wrong-account sessions', async () => {
  const env = makeEnv();

  for (const path of ['/api/content', '/api/session']) {
    const anonymous = await request(env, path, { anonymous: true });
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, 'missing_session');
  }

  const putAnonymous = await request(env, '/api/content/profile.json', {
    method: 'PUT',
    anonymous: true,
    headers: { 'Content-Type': 'application/json' },
    body: { content: readData('profile.json'), baseSha: store.get('profile.json').sha }
  });
  assert.equal(putAnonymous.status, 401);
  assert.equal(commits.length, 0);

  const tampered = await request(env, '/api/content', {
    cookie: `${SESSION_COOKIE}=not-a-valid-token`
  });
  assert.equal(tampered.status, 401);
  assert.equal((await tampered.json()).error.code, 'session_invalid');

  const expiredSession = await createSessionCookie(
    { id: Number(ALLOWED_USER_ID), login: ALLOWED_LOGIN },
    env,
    { now: Date.now() - 7200 * 1000 }
  );
  const expired = await request(env, '/api/content', {
    cookie: `${SESSION_COOKIE}=${encodeURIComponent(expiredSession.token)}`
  });
  assert.equal(expired.status, 401);
  assert.equal((await expired.json()).error.code, 'session_expired');

  const wrongAccount = await createSessionCookie({ id: 999999, login: 'intruder' }, env);
  const forbidden = await request(env, '/api/content', {
    cookie: `${SESSION_COOKIE}=${encodeURIComponent(wrongAccount.token)}`
  });
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json()).error.code, 'forbidden');

  const wrongSecretSession = await createSessionCookie(
    { id: Number(ALLOWED_USER_ID), login: ALLOWED_LOGIN },
    makeEnv({ SESSION_SECRET: 'a-different-session-secret-with-at-least-32-chars' })
  );
  const invalid = await request(env, '/api/content', {
    cookie: `${SESSION_COOKIE}=${encodeURIComponent(wrongSecretSession.token)}`
  });
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).error.code, 'session_invalid');
});

test('POST /auth/logout clears the session cookie and API rejects subsequent anonymous calls', async () => {
  const env = makeEnv();
  const session = await sessionFor(env);

  const response = await request(env, '/auth/logout', {
    method: 'POST',
    cookie: session.header,
    headers: { Origin: ORIGIN }
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');

  const cookies = getSetCookies(response);
  assert.equal(cookies.length, 1);
  assert.match(cookies[0], /^__Host-cms_session=;/);
  assert.match(cookies[0], /HttpOnly/);
  assert.match(cookies[0], /Secure/);
  assert.match(cookies[0], /SameSite=Lax/);
  assert.match(cookies[0], /Max-Age=0/);
  assert.equal(cookies[0], clearSessionCookie());

  const afterLogout = await request(env, '/api/content', { anonymous: true });
  assert.equal(afterLogout.status, 401);
});

test('auth routes reject wrong methods', async () => {
  const env = makeEnv();

  const logoutGet = await request(env, '/auth/logout', { anonymous: true });
  assert.equal(logoutGet.status, 405);
  assert.equal(logoutGet.headers.get('Allow'), 'POST, OPTIONS');

  const startPost = await request(env, '/auth/github/start', {
    method: 'POST',
    anonymous: true
  });
  assert.equal(startPost.status, 405);

  const logoutOptions = await request(env, '/auth/logout', {
    method: 'OPTIONS',
    anonymous: true,
    headers: { Origin: ORIGIN }
  });
  assert.equal(logoutOptions.status, 204);
  assert.equal(logoutOptions.headers.get('Access-Control-Allow-Credentials'), 'true');
});

/* -------------------------------------------------------------------------- */
/*  Content API                                                                */
/* -------------------------------------------------------------------------- */

test('GET /api/content returns allowed files and never exposes tokens', async () => {
  const response = await request(makeEnv(), '/api/content');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');

  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.user, { login: ALLOWED_LOGIN, id: Number(ALLOWED_USER_ID) });
  assert.equal(payload.files['profile.json'].content.name, 'INAMULLAH M.');
  assert.equal(payload.files['socials.json'].content.items.length, 6);
  assert.equal(payload.files['projects.json'].content.items.length, 2);
  assert.equal(payload.files['education.json'], undefined);

  const text = JSON.stringify(payload);
  assert.equal(text.includes('test-token'), false);
  assert.equal(text.includes('GITHUB_TOKEN'), false);
  assert.equal(text.includes(CLIENT_SECRET), false);
});

test('GET /api/health is available without a session', async () => {
  const response = await request(makeEnv(), '/api/health', { anonymous: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('CORS preflight allows configured origins and blocks unknown origins', async () => {
  const allowed = await worker.fetch(
    new Request(`${ORIGIN}/api/content`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://inamcodes.github.io' }
    }),
    makeEnv()
  );

  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://inamcodes.github.io');
  assert.equal(allowed.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.match(allowed.headers.get('Access-Control-Allow-Methods'), /POST/);
  assert.equal(allowed.headers.get('Access-Control-Allow-Headers').includes('Cf-Access'), false);

  const blocked = await worker.fetch(
    new Request(`${ORIGIN}/api/content`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' }
    }),
    makeEnv()
  );

  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'), null);
});

test('GET /api/content allows the same origin', async () => {
  const response = await request(makeEnv(), '/api/content', { headers: { Origin: ORIGIN } });
  assert.equal(response.status, 200);
});

test('PUT /api/content/:file updates an existing file on cms-migration with the correct baseSha', async () => {
  const env = makeEnv();
  const profile = clone(readData('profile.json'));
  profile.name = 'Inamullah Mahar';
  profile.contact.email = 'new@example.com';
  const baseSha = store.get('profile.json').sha;

  const response = await putFile(env, 'profile.json', profile, baseSha);
  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.file, 'profile.json');
  assert.equal(payload.sha, store.get('profile.json').sha);
  assert.ok(payload.commit.sha);
  assert.deepEqual(payload.user, { login: ALLOWED_LOGIN, id: Number(ALLOWED_USER_ID) });

  const stored = store.get('profile.json');
  assert.equal(stored.content.name, 'Inamullah Mahar');
  assert.equal(stored.content.contact.email, 'new@example.com');
  assert.ok(!Number.isNaN(new Date(stored.content.updatedAt).getTime()));

  assert.equal(commits.length, 1);
  assert.equal(commits[0].file, 'profile.json');
  assert.equal(commits[0].branch, 'cms-migration');
  assert.match(commits[0].message, /Update profile\.json via portfolio admin/);
});

test('PUT refuses to write to main or master', async () => {
  for (const branch of ['main', 'master', 'MAIN']) {
    const env = makeEnv({ GITHUB_BRANCH: branch });
    const profile = clone(readData('profile.json'));
    profile.name = 'Should not commit';

    const response = await putFile(env, 'profile.json', profile, store.get('profile.json').sha);
    assert.equal(response.status, 500);

    const payload = await response.json();
    assert.equal(payload.ok, false);
    assert.equal(payload.error.code, 'write_branch_forbidden');
    assert.equal(commits.length, 0);
  }
});

test('PUT rejects an existing file without baseSha and returns current content', async () => {
  const env = makeEnv();
  const profile = clone(readData('profile.json'));
  profile.name = 'No base sha';

  const response = await putFile(env, 'profile.json', profile, null);
  assert.equal(response.status, 409);

  const payload = await response.json();
  assert.equal(payload.error.code, 'conflict');
  assert.equal(payload.current.content.name, 'INAMULLAH M.');
  assert.equal(payload.current.sha, store.get('profile.json').sha);
  assert.equal(commits.length, 0);
});

test('PUT rejects a stale baseSha with the latest content', async () => {
  const env = makeEnv();
  const profile = clone(readData('profile.json'));
  profile.name = 'Stale edit';

  const response = await putFile(env, 'profile.json', profile, 'f'.repeat(40));
  assert.equal(response.status, 409);

  const payload = await response.json();
  assert.equal(payload.error.code, 'conflict');
  assert.equal(payload.current.content.name, 'INAMULLAH M.');
  assert.equal(commits.length, 0);
});

test('PUT creates a missing approved file without a baseSha', async () => {
  const env = makeEnv();
  const achievements = {
    items: [
      {
        id: 'dean-list',
        title: 'Dean’s List',
        date: '2025',
        description: 'Academic recognition.'
      }
    ]
  };

  const response = await putFile(env, 'achievements.json', achievements, null);
  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(store.has('achievements.json'), true);
  assert.equal(store.get('achievements.json').content.items[0].id, 'dean-list');
  assert.equal(commits[0].branch, 'cms-migration');
});

test('PUT rejects unapproved files and path traversal', async () => {
  const env = makeEnv();
  const content = { items: [] };

  const disallowed = await putFile(env, 'secrets.json', content, null);
  assert.equal(disallowed.status, 403);
  assert.equal((await disallowed.json()).error.code, 'file_not_allowed');

  const traversal = await putFile(env, '..%2Fpackage.json', content, null);
  assert.equal(traversal.status, 403);
  assert.equal((await traversal.json()).error.code, 'file_not_allowed');
});

test('PUT rejects invalid content before calling GitHub', async () => {
  const env = makeEnv();
  const projects = clone(readData('projects.json'));
  projects.items.push(clone(projects.items[0]));

  const response = await putFile(env, 'projects.json', projects, store.get('projects.json').sha);
  assert.equal(response.status, 400);

  const payload = await response.json();
  assert.equal(payload.error.code, 'invalid_content');
  assert.match(payload.error.message, /duplicate id/i);
  assert.equal(commits.length, 0);
});

test('PUT rejects oversized bodies', async () => {
  const env = makeEnv();
  const huge = 'x'.repeat(600 * 1024);

  const response = await request(env, '/api/content/profile.json', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: huge
  });

  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, 'payload_too_large');
});

test('PUT rejects invalid JSON', async () => {
  const env = makeEnv();
  const response = await request(env, '/api/content/profile.json', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json'
  });

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'invalid_json');
});

test('API returns structured 405 responses', async () => {
  const response = await request(makeEnv(), '/api/content', { method: 'POST', body: {} });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'GET, OPTIONS');
  assert.equal((await response.json()).error.code, 'method_not_allowed');
});

/* -------------------------------------------------------------------------- */
/*  Admin assets and configuration                                             */
/* -------------------------------------------------------------------------- */

test('serves a sign-in page at /admin/ without a session', async () => {
  const response = await request(makeEnv(), '/admin/', { anonymous: true });
  assert.equal(response.status, 200);

  const html = await response.text();
  assert.match(html, /Sign in to Portfolio CMS/);
  assert.match(html, /\/auth\/github\/start/);
  assert.match(html, /Sign in with GitHub/);
  assert.equal(html.includes('<title>Admin</title>'), false);
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'/);
});

test('serves the admin dashboard at /admin/ with a valid session and security headers', async () => {
  const response = await request(makeEnv(), '/admin/');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Admin/);
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');

  const style = await request(makeEnv(), '/admin/style.css', { anonymous: true });
  assert.equal(style.status, 200);
});

test('redirects / and /admin to /admin/', async () => {
  for (const path of ['/', '/admin']) {
    const response = await request(makeEnv(), path, { anonymous: true });
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('Location'), `${ORIGIN}/admin/`);
  }
});

test('blocks unconfigured OAuth and session settings with structured errors', async () => {
  const oauthMissing = await request(
    makeEnv({ GITHUB_CLIENT_ID: '' }),
    '/auth/github/start',
    { anonymous: true }
  );
  assert.equal(oauthMissing.status, 500);
  assert.match(await oauthMissing.text(), /GitHub OAuth is not configured/);

  const sessionMissing = await request(
    makeEnv({ SESSION_SECRET: '' }),
    '/api/content',
    { anonymous: true }
  );
  assert.equal(sessionMissing.status, 500);
  const payload = await sessionMissing.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'server_misconfigured');
});
