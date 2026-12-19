import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthError,
  SESSION_COOKIE,
  STATE_COOKIE,
  buildAuthorizeUrl,
  clearSessionCookie,
  clearStateCookie,
  createOAuthState,
  createSessionCookie,
  exchangeCodeForToken,
  fetchGitHubUser,
  getSessionToken,
  isAllowedGitHubUser,
  oauthConfig,
  parseCookies,
  randomToken,
  readSession,
  requireSession,
  resolveCallbackUrl,
  serializeCookie,
  sessionConfig,
  signSession,
  stateCookie,
  timingSafeEqual,
  verifySessionToken
} from '../src/auth.js';

const SECRET = 'test-session-secret-that-is-at-least-32-characters-long';
const ALLOWED_ID = '157798866';
const ALLOWED_LOGIN = 'inamcodes';

function makeEnv(overrides = {}) {
  return {
    GITHUB_CLIENT_ID: 'client-id',
    GITHUB_CLIENT_SECRET: 'client-secret',
    SESSION_SECRET: SECRET,
    GITHUB_ALLOWED_USER_ID: ALLOWED_ID,
    GITHUB_ALLOWED_LOGIN: ALLOWED_LOGIN,
    SESSION_TTL_SECONDS: '3600',
    OAUTH_CALLBACK_URL: 'https://cms.example.com/auth/github/callback',
    ...overrides
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeRequest(cookie = '') {
  return {
    headers: {
      get(name) {
        if (String(name).toLowerCase() === 'cookie') return cookie;
        return null;
      }
    }
  };
}

test('random tokens are unique and URL-safe', () => {
  const first = randomToken(32);
  const second = randomToken(32);

  assert.notEqual(first, second);
  assert.match(first, /^[A-Za-z0-9_-]+$/);
  assert.ok(first.length >= 43);
  assert.notEqual(createOAuthState(), createOAuthState());
});

test('timingSafeEqual compares values without throwing', () => {
  assert.equal(timingSafeEqual('state-value', 'state-value'), true);
  assert.equal(timingSafeEqual('state-value', 'state-valuE'), false);
  assert.equal(timingSafeEqual('short', 'longer-value'), false);
  assert.equal(timingSafeEqual('', ''), true);
});

test('parseCookies reads encoded and quoted cookie values', () => {
  const cookies = parseCookies('a=1; b="hello world"; c=foo%2Ebar; a=ignored; malformed');
  assert.deepEqual(cookies, { a: '1', b: 'hello world', c: 'foo.bar' });
  assert.deepEqual(parseCookies(''), {});
});

test('cookies are HttpOnly, Secure, SameSite=Lax and path scoped', () => {
  const cookie = serializeCookie(SESSION_COOKIE, 'token', 3600);
  assert.match(cookie, /^__Host-cms_session=token;/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=3600/);
  assert.equal(cookie.includes('Domain='), false);

  assert.match(clearSessionCookie(), /^__Host-cms_session=;/);
  assert.match(clearSessionCookie(), /Max-Age=0/);
  assert.match(stateCookie('abc'), /^__Host-cms_oauth_state=abc;/);
  assert.match(stateCookie('abc'), /Max-Age=600/);
  assert.match(clearStateCookie(), /^__Host-cms_oauth_state=;/);
});

test('session configuration requires a strong secret and numeric allowed user id', () => {
  assert.equal(sessionConfig(makeEnv()).ttlSeconds, 3600);

  assert.throws(
    () => sessionConfig(makeEnv({ SESSION_SECRET: '' })),
    (error) => error instanceof AuthError && error.status === 500 && error.code === 'server_misconfigured'
  );
  assert.throws(
    () => sessionConfig(makeEnv({ SESSION_SECRET: 'too-short' })),
    (error) => error.status === 500 && error.code === 'server_misconfigured'
  );
  assert.throws(
    () => sessionConfig(makeEnv({ GITHUB_ALLOWED_USER_ID: 'inamcodes' })),
    (error) => error.status === 500 && error.code === 'server_misconfigured'
  );
  assert.equal(sessionConfig(makeEnv({ SESSION_TTL_SECONDS: 'nonsense' })).ttlSeconds, 43200);
});

test('OAuth configuration requires client id and client secret', () => {
  const config = oauthConfig(makeEnv());
  assert.equal(config.clientId, 'client-id');
  assert.equal(config.clientSecret, 'client-secret');

  assert.throws(
    () => oauthConfig(makeEnv({ GITHUB_CLIENT_ID: '' })),
    (error) => error.status === 500 && error.code === 'server_misconfigured'
  );
  assert.throws(
    () => oauthConfig(makeEnv({ GITHUB_CLIENT_SECRET: '' })),
    (error) => error.status === 500 && error.code === 'server_misconfigured'
  );
});

test('only the configured GitHub account is allowed', () => {
  const env = makeEnv();
  assert.equal(isAllowedGitHubUser({ id: 157798866, login: 'inamcodes' }, env), true);
  assert.equal(isAllowedGitHubUser({ id: '157798866', login: 'INAMCODES' }, env), true);
  assert.equal(isAllowedGitHubUser({ id: 157798867, login: 'inamcodes' }, env), false);
  assert.equal(isAllowedGitHubUser({ id: 157798866, login: 'someone-else' }, env), false);
  assert.equal(isAllowedGitHubUser({ id: 157798866, login: 'inamcodes' }, makeEnv({ GITHUB_ALLOWED_USER_ID: '' })), false);

  assert.equal(
    isAllowedGitHubUser({ id: 157798866, login: 'renamed-account' }, makeEnv({ GITHUB_ALLOWED_LOGIN: '' })),
    true
  );
});

test('callback URL uses configuration or the request origin', () => {
  const request = { url: 'https://worker.example.com/auth/github/start' };
  assert.equal(
    resolveCallbackUrl(request, makeEnv()),
    'https://cms.example.com/auth/github/callback'
  );
  assert.equal(
    resolveCallbackUrl(request, makeEnv({ OAUTH_CALLBACK_URL: '' })),
    'https://worker.example.com/auth/github/callback'
  );
});

test('authorize URL contains client id, callback, state and disables signup', () => {
  const url = new URL(buildAuthorizeUrl({
    clientId: 'client-id',
    callbackUrl: 'https://cms.example.com/auth/github/callback',
    state: 'random-state'
  }));

  assert.equal(url.origin, 'https://github.com');
  assert.equal(url.pathname, '/login/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'client-id');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://cms.example.com/auth/github/callback');
  assert.equal(url.searchParams.get('state'), 'random-state');
  assert.equal(url.searchParams.get('allow_signup'), 'false');
});

test('exchangeCodeForToken sends client credentials and returns the access token', async () => {
  let seenUrl = '';
  let seenInit = null;
  const fetchImpl = async (url, init) => {
    seenUrl = url;
    seenInit = init;
    return jsonResponse({ access_token: 'oauth-token', token_type: 'bearer' });
  };

  const token = await exchangeCodeForToken({
    code: 'oauth-code',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    callbackUrl: 'https://cms.example.com/auth/github/callback',
    fetchImpl
  });

  assert.equal(token, 'oauth-token');
  assert.equal(seenUrl, 'https://github.com/login/oauth/access_token');
  assert.equal(seenInit.method, 'POST');
  const body = new URLSearchParams(seenInit.body);
  assert.equal(body.get('client_id'), 'client-id');
  assert.equal(body.get('client_secret'), 'client-secret');
  assert.equal(body.get('code'), 'oauth-code');
  assert.equal(body.get('redirect_uri'), 'https://cms.example.com/auth/github/callback');
});

test('exchangeCodeForToken handles GitHub errors and network failures', async () => {
  const base = {
    code: 'code',
    clientId: 'id',
    clientSecret: 'secret',
    callbackUrl: 'https://cms.example.com/auth/github/callback'
  };

  await assert.rejects(
    () => exchangeCodeForToken({ ...base, fetchImpl: async () => jsonResponse({ error: 'bad_verification_code' }) }),
    (error) => error instanceof AuthError && error.code === 'oauth_exchange_failed'
  );

  await assert.rejects(
    () => exchangeCodeForToken({ ...base, fetchImpl: async () => jsonResponse({}, 500) }),
    (error) => error.code === 'oauth_exchange_failed' && error.status === 502
  );

  await assert.rejects(
    () => exchangeCodeForToken({ ...base, fetchImpl: async () => { throw new Error('offline'); } }),
    (error) => error.code === 'oauth_unreachable' && error.status === 502
  );

  await assert.rejects(
    () => exchangeCodeForToken({ ...base, fetchImpl: async () => jsonResponse({ token_type: 'bearer' }) }),
    (error) => error.code === 'oauth_exchange_failed'
  );
});

test('fetchGitHubUser returns the verified id and login', async () => {
  let seenInit = null;
  const user = await fetchGitHubUser('oauth-token', async (url, init) => {
    assert.equal(url, 'https://api.github.com/user');
    seenInit = init;
    return jsonResponse({ id: 157798866, login: 'inamcodes' });
  });

  assert.deepEqual(user, { id: 157798866, login: 'inamcodes' });
  assert.equal(seenInit.headers.Authorization, 'Bearer oauth-token');
});

test('fetchGitHubUser rejects invalid and unauthorized responses', async () => {
  await assert.rejects(
    () => fetchGitHubUser('token', async () => jsonResponse({ id: 'not-a-number', login: 'x' })),
    (error) => error.code === 'github_user_failed' && error.status === 502
  );
  await assert.rejects(
    () => fetchGitHubUser('token', async () => jsonResponse({ message: 'Bad credentials' }, 401)),
    (error) => error.code === 'github_auth_failed' && error.status === 502
  );
  await assert.rejects(
    () => fetchGitHubUser('token', async () => { throw new Error('offline'); }),
    (error) => error.code === 'github_unreachable' && error.status === 502
  );
});

test('signed session cookie round-trips and contains only identity claims', async () => {
  const env = makeEnv();
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const session = await createSessionCookie({ id: 157798866, login: 'inamcodes' }, env, { now });

  assert.match(session.cookie, /^__Host-cms_session=[A-Za-z0-9_.-]+;/);
  assert.match(session.cookie, /HttpOnly/);
  assert.match(session.cookie, /Secure/);
  assert.match(session.cookie, /SameSite=Lax/);
  assert.match(session.cookie, /Max-Age=3600/);
  assert.equal(session.cookie.includes('oauth-token'), false);

  const claims = JSON.parse(Buffer.from(session.token.split('.')[0], 'base64url').toString('utf8'));
  assert.deepEqual(Object.keys(claims).sort(), ['exp', 'iat', 'login', 'sub', 'v']);
  assert.equal(claims.sub, ALLOWED_ID);
  assert.equal(claims.login, ALLOWED_LOGIN);
  assert.equal(claims.exp - claims.iat, 3600);

  const verified = await verifySessionToken(session.token, env, { now });
  assert.deepEqual(verified.user, { id: 157798866, login: 'inamcodes' });
  assert.equal(verified.expiresAt, new Date((Math.floor(now / 1000) + 3600) * 1000).toISOString());
});

test('session verification rejects tampering, wrong secrets and expiry', async () => {
  const env = makeEnv();
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const session = await createSessionCookie({ id: 157798866, login: 'inamcodes' }, env, { now });

  const [payload, signature] = session.token.split('.');
  const tampered = `${payload}.${signature.slice(0, -2)}${signature.slice(-2) === 'AA' ? 'BB' : 'AA'}`;
  await assert.rejects(
    () => verifySessionToken(tampered, env, { now }),
    (error) => error instanceof AuthError && error.status === 401 && error.code === 'session_invalid'
  );

  await assert.rejects(
    () => verifySessionToken(session.token, makeEnv({ SESSION_SECRET: 'another-secret-that-is-also-at-least-32-chars' }), { now }),
    (error) => error.status === 401 && error.code === 'session_invalid'
  );

  await assert.rejects(
    () => verifySessionToken(session.token, env, { now: now + 3601 * 1000 }),
    (error) => error.status === 401 && error.code === 'session_expired'
  );

  await assert.rejects(
    () => verifySessionToken('not-a-token', env, { now }),
    (error) => error.status === 401 && error.code === 'session_invalid'
  );
});

test('session verification rejects a session for another GitHub account', async () => {
  const env = makeEnv();
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const token = await signSession(
    {
      v: 1,
      sub: '999999',
      login: 'intruder',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 600
    },
    SECRET
  );

  await assert.rejects(
    () => verifySessionToken(token, env, { now }),
    (error) => error.status === 403 && error.code === 'forbidden'
  );

  const wrongLogin = await signSession(
    {
      v: 1,
      sub: ALLOWED_ID,
      login: 'someone-else',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 600
    },
    SECRET
  );

  await assert.rejects(
    () => verifySessionToken(wrongLogin, env, { now }),
    (error) => error.status === 403 && error.code === 'forbidden'
  );
});

test('requireSession and readSession read the session cookie', async () => {
  const env = makeEnv();
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const session = await createSessionCookie({ id: 157798866, login: 'inamcodes' }, env, { now });
  const token = session.token;
  const request = makeRequest(`${SESSION_COOKIE}=${encodeURIComponent(token)}`);

  assert.equal(getSessionToken(request), token);
  const verified = await requireSession(request, env, { now });
  assert.equal(verified.user.login, 'inamcodes');

  assert.equal(await readSession(makeRequest(''), env, { now }), null);
  assert.equal(await readSession(makeRequest(`${SESSION_COOKIE}=broken`), env, { now }), null);

  await assert.rejects(
    () => requireSession(makeRequest(''), env, { now }),
    (error) => error.status === 401 && error.code === 'missing_session'
  );
});
