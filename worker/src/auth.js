'use strict';

/*
 * GitHub OAuth and signed-session authentication.
 *
 * Flow:
 *   1. GET /auth/github/start creates a random OAuth state value, stores it in
 *      an HttpOnly cookie and redirects to GitHub.
 *   2. GET /auth/github/callback verifies the state, exchanges the code for a
 *      short-lived OAuth token, reads GET /user from GitHub and checks the
 *      immutable numeric user ID (and optionally the login).
 *   3. On success the Worker sets a signed, HttpOnly session cookie. The
 *      session payload only contains the GitHub identity and timestamps; the
 *      OAuth token is discarded and is never stored in the cookie.
 *
 * The repository PAT (GITHUB_TOKEN) is unrelated to this module and is only
 * used server-side by the GitHub Contents API client in index.js.
 */

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';

export const SESSION_COOKIE = '__Host-cms_session';
export const STATE_COOKIE = '__Host-cms_oauth_state';
export const RETURN_COOKIE = '__Host-cms_oauth_return';

const DEFAULT_SESSION_TTL_SECONDS = 12 * 60 * 60;
const OAUTH_STATE_TTL_SECONDS = 10 * 60;
const MIN_SESSION_SECRET_LENGTH = 32;
const CLOCK_SKEW_SECONDS = 60;
const USER_AGENT = 'inamcodes-portfolio-cms';

export class AuthError extends Error {
  constructor(message, code = 'unauthorized', status = 401) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = status;
  }
}

/* -------------------------------------------------------------------------- */
/*  Configuration                                                              */
/* -------------------------------------------------------------------------- */

function envString(env, key) {
  return String((env && env[key]) || '').trim();
}

function parsePositiveInt(value, fallback) {
  const raw = String(value || '').trim();
  if (!raw) return fallback;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function sessionConfig(env) {
  const secret = envString(env, 'SESSION_SECRET');
  const allowedUserId = envString(env, 'GITHUB_ALLOWED_USER_ID');
  const allowedLogin = envString(env, 'GITHUB_ALLOWED_LOGIN');

  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new AuthError(
      `SESSION_SECRET is not configured on the Worker (minimum ${MIN_SESSION_SECRET_LENGTH} characters).`,
      'server_misconfigured',
      500
    );
  }

  if (!/^\d+$/.test(allowedUserId)) {
    throw new AuthError(
      'GITHUB_ALLOWED_USER_ID is not configured on the Worker.',
      'server_misconfigured',
      500
    );
  }

  return {
    secret,
    allowedUserId,
    allowedLogin,
    ttlSeconds: parsePositiveInt(env && env.SESSION_TTL_SECONDS, DEFAULT_SESSION_TTL_SECONDS)
  };
}

export function oauthConfig(env) {
  const clientId = envString(env, 'GITHUB_CLIENT_ID');
  const clientSecret = envString(env, 'GITHUB_CLIENT_SECRET');

  if (!clientId || !clientSecret) {
    throw new AuthError(
      'GitHub OAuth is not configured on the Worker.',
      'server_misconfigured',
      500
    );
  }

  return { clientId, clientSecret, ...sessionConfig(env) };
}

export function isAllowedGitHubUser(user, env) {
  const allowedUserId = envString(env, 'GITHUB_ALLOWED_USER_ID');
  const allowedLogin = envString(env, 'GITHUB_ALLOWED_LOGIN').toLowerCase();

  if (!user || !/^\d+$/.test(allowedUserId)) return false;
  if (String(user.id) !== allowedUserId) return false;
  if (allowedLogin && String(user.login || '').toLowerCase() !== allowedLogin) return false;

  return true;
}

/* -------------------------------------------------------------------------- */
/*  Encoding / random helpers                                                  */
/* -------------------------------------------------------------------------- */

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

export function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function createOAuthState() {
  return randomToken(32);
}

export function timingSafeEqual(left, right) {
  const a = new TextEncoder().encode(String(left || ''));
  const b = new TextEncoder().encode(String(right || ''));
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);

  for (let index = 0; index < length; index += 1) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }

  return difference === 0;
}

/* -------------------------------------------------------------------------- */
/*  Cookies                                                                    */
/* -------------------------------------------------------------------------- */

export function parseCookies(header) {
  const cookies = {};
  const raw = String(header || '');
  if (!raw) return cookies;

  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;

    const name = part.slice(0, separator).trim();
    if (!name || Object.prototype.hasOwnProperty.call(cookies, name)) continue;

    let value = part.slice(separator + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }

    try {
      cookies[name] = decodeURIComponent(value);
    } catch (_) {
      cookies[name] = value;
    }
  }

  return cookies;
}

export function serializeCookie(name, value, maxAgeSeconds) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearCookie(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export function stateCookie(state) {
  return serializeCookie(STATE_COOKIE, state, OAUTH_STATE_TTL_SECONDS);
}

export function clearStateCookie() {
  return clearCookie(STATE_COOKIE);
}

export function returnCookie(url) {
  return serializeCookie(RETURN_COOKIE, url, OAUTH_STATE_TTL_SECONDS);
}

export function clearReturnCookie() {
  return clearCookie(RETURN_COOKIE);
}

export function clearSessionCookie() {
  return clearCookie(SESSION_COOKIE);
}

/* -------------------------------------------------------------------------- */
/*  OAuth                                                                      */
/* -------------------------------------------------------------------------- */

export function resolveCallbackUrl(request, env) {
  const configured = envString(env, 'OAUTH_CALLBACK_URL');
  if (configured) return configured;
  return new URL('/auth/github/callback', request.url).toString();
}

export function buildAuthorizeUrl({ clientId, callbackUrl, state }) {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', callbackUrl);
  url.searchParams.set('state', state);
  url.searchParams.set('allow_signup', 'false');
  return url.toString();
}

export async function exchangeCodeForToken({
  code,
  clientId,
  clientSecret,
  callbackUrl,
  fetchImpl = fetch
}) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: callbackUrl
  });

  let response;
  try {
    response = await fetchImpl(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT
      },
      body: body.toString()
    });
  } catch (_) {
    throw new AuthError('Could not reach GitHub to complete sign-in. Try again.', 'oauth_unreachable', 502);
  }

  if (!response || !response.ok) {
    throw new AuthError('GitHub rejected the sign-in request.', 'oauth_exchange_failed', 502);
  }

  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new AuthError('GitHub returned an unreadable sign-in response.', 'oauth_exchange_failed', 502);
  }

  if (data && data.error) {
    throw new AuthError('GitHub sign-in was not completed. Please try again.', 'oauth_exchange_failed', 401);
  }

  const token = data && typeof data.access_token === 'string' ? data.access_token.trim() : '';
  if (!token) {
    throw new AuthError('GitHub did not return an access token.', 'oauth_exchange_failed', 502);
  }

  return token;
}

export async function fetchGitHubUser(accessToken, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(GITHUB_USER_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': USER_AGENT
      }
    });
  } catch (_) {
    throw new AuthError('Could not reach GitHub to verify your account.', 'github_unreachable', 502);
  }

  if (response && (response.status === 401 || response.status === 403)) {
    throw new AuthError('GitHub rejected the OAuth token.', 'github_auth_failed', 502);
  }

  if (!response || !response.ok) {
    throw new AuthError('GitHub could not verify your account.', 'github_user_failed', 502);
  }

  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new AuthError('GitHub returned an unreadable account response.', 'github_user_failed', 502);
  }

  const rawId = data && (typeof data.id === 'number' || typeof data.id === 'string')
    ? String(data.id).trim()
    : '';
  const login = data && typeof data.login === 'string' ? data.login.trim() : '';

  if (!/^\d+$/.test(rawId) || !login) {
    throw new AuthError('GitHub did not return a valid account.', 'github_user_failed', 502);
  }

  return { id: Number(rawId), login };
}

/* -------------------------------------------------------------------------- */
/*  Sessions                                                                   */
/* -------------------------------------------------------------------------- */

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

export async function signSession(claims, secret) {
  const payload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function createSessionCookie(user, env, options = {}) {
  const config = sessionConfig(env);
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const issuedAt = Math.floor(now / 1000);
  const expiresAt = issuedAt + config.ttlSeconds;

  if (!user || !/^\d+$/.test(String(user.id)) || !user.login) {
    throw new AuthError('Cannot create a session for an invalid GitHub account.', 'invalid_user', 500);
  }

  const claims = {
    v: 1,
    sub: String(user.id),
    login: String(user.login),
    iat: issuedAt,
    exp: expiresAt
  };

  const token = await signSession(claims, config.secret);

  return {
    cookie: serializeCookie(SESSION_COOKIE, token, config.ttlSeconds),
    token,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
    user: { id: Number(user.id), login: claims.login }
  };
}

export async function verifySessionToken(token, env, options = {}) {
  const config = sessionConfig(env);

  if (typeof token !== 'string' || !token) {
    throw new AuthError('Sign in with GitHub to continue.', 'missing_session', 401);
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AuthError('Your session is not valid. Sign in with GitHub again.', 'session_invalid', 401);
  }

  let valid = false;
  try {
    const key = await importHmacKey(config.secret, ['verify']);
    valid = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlToBytes(parts[1]),
      new TextEncoder().encode(parts[0])
    );
  } catch (_) {
    valid = false;
  }

  if (!valid) {
    throw new AuthError('Your session is not valid. Sign in with GitHub again.', 'session_invalid', 401);
  }

  let claims;
  try {
    claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
  } catch (_) {
    throw new AuthError('Your session is not valid. Sign in with GitHub again.', 'session_invalid', 401);
  }

  if (
    !claims ||
    claims.v !== 1 ||
    typeof claims.sub !== 'string' ||
    typeof claims.login !== 'string' ||
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number'
  ) {
    throw new AuthError('Your session is not valid. Sign in with GitHub again.', 'session_invalid', 401);
  }

  const nowSeconds = Math.floor((typeof options.now === 'number' ? options.now : Date.now()) / 1000);

  if (claims.exp <= nowSeconds) {
    throw new AuthError('Your session has expired. Sign in with GitHub again.', 'session_expired', 401);
  }

  if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    throw new AuthError('Your session is not valid. Sign in with GitHub again.', 'session_invalid', 401);
  }

  if (claims.sub !== config.allowedUserId) {
    throw new AuthError('This GitHub account is not allowed to manage the portfolio.', 'forbidden', 403);
  }

  if (config.allowedLogin && claims.login.toLowerCase() !== config.allowedLogin.toLowerCase()) {
    throw new AuthError('This GitHub account is not allowed to manage the portfolio.', 'forbidden', 403);
  }

  return {
    user: { id: Number(claims.sub), login: claims.login },
    issuedAt: new Date(claims.iat * 1000).toISOString(),
    expiresAt: new Date(claims.exp * 1000).toISOString()
  };
}

export function getSessionToken(request) {
  const authorization = String(request.headers.get('Authorization') || '');
  const bearer = /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(authorization);
  if (bearer) return bearer[1];

  const cookies = parseCookies(request.headers.get('Cookie'));
  return cookies[SESSION_COOKIE] || '';
}

export async function requireSession(request, env, options = {}) {
  sessionConfig(env);
  const token = getSessionToken(request);

  if (!token) {
    throw new AuthError('Sign in with GitHub to continue.', 'missing_session', 401);
  }

  return verifySessionToken(token, env, options);
}

export async function readSession(request, env, options = {}) {
  const token = getSessionToken(request);
  if (!token) return null;

  try {
    return await verifySessionToken(token, env, options);
  } catch (_) {
    return null;
  }
}
