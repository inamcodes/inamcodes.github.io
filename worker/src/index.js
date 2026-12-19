'use strict';

import {
  AuthError,
  buildAuthorizeUrl,
  clearReturnCookie,
  clearSessionCookie,
  clearStateCookie,
  createOAuthState,
  createSessionCookie,
  exchangeCodeForToken,
  fetchGitHubUser,
  isAllowedGitHubUser,
  oauthConfig,
  parseCookies,
  readSession,
  requireSession,
  resolveCallbackUrl,
  returnCookie,
  stateCookie,
  timingSafeEqual,
  RETURN_COOKIE,
  STATE_COOKIE
} from './auth.js';
import {
  MAX_CONTENT_BYTES,
  ValidationError,
  isPlainObject,
  parseAllowedFiles,
  validateContent
} from './validation.js';

const GITHUB_API = 'https://api.github.com';
const CONTENT_ROUTE = '/api/content';
const CONTENT_ROUTE_PREFIX = '/api/content/';
const SESSION_ROUTE = '/api/session';
const PROTECTED_BRANCHES = new Set();

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

class ConflictError extends Error {
  constructor(message, current) {
    super(message);
    this.name = 'ConflictError';
    this.status = 409;
    this.code = 'conflict';
    this.current = current || null;
  }
}

/* -------------------------------------------------------------------------- */
/*  Responses                                                                  */
/* -------------------------------------------------------------------------- */

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });

  return new Response(JSON.stringify(payload), { status, headers });
}

function errorResponse(error, extraHeaders = {}) {
  const status = error && Number.isInteger(error.status) ? error.status : 500;
  const code = error && error.code ? error.code : 'internal_error';
  const message = error && error.message ? error.message : 'Something went wrong.';

  const payload = {
    ok: false,
    error: { code, message }
  };

  if (error && error.current) {
    payload.current = error.current;
  }

  return jsonResponse(payload, status, extraHeaders);
}

function methodNotAllowed(methods, extraHeaders = {}) {
  return jsonResponse(
    {
      ok: false,
      error: {
        code: 'method_not_allowed',
        message: `Use ${methods.join(' or ')} for this endpoint.`
      }
    },
    405,
    { ...extraHeaders, Allow: methods.join(', ') }
  );
}

/* -------------------------------------------------------------------------- */
/*  CORS                                                                       */
/* -------------------------------------------------------------------------- */

function configuredOrigins(env) {
  return String((env && env.ALLOWED_ORIGIN) || '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function originIsAllowed(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;

  const requestOrigin = new URL(request.url).origin;
  const normalized = origin.replace(/\/+$/, '');
  return normalized === requestOrigin || configuredOrigins(env).includes(normalized);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin || !originIsAllowed(request, env)) return {};

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin'
  };
}

function resolveReturnUrl(value, request, env) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let target;
  try {
    target = new URL(raw);
  } catch (_) {
    return '';
  }
  const requestOrigin = new URL(request.url).origin;
  const allowedOrigins = [requestOrigin, ...configuredOrigins(env)];
  if (target.protocol !== 'https:' && target.origin !== requestOrigin) return '';
  if (!allowedOrigins.includes(target.origin)) return '';
  if (target.pathname !== '/admin/') return '';
  return `${target.origin}/admin/`;
}

/* -------------------------------------------------------------------------- */
/*  GitHub Contents API                                                        */
/* -------------------------------------------------------------------------- */

function githubConfig(env) {
  const owner = String((env && env.GITHUB_OWNER) || '').trim();
  const repo = String((env && env.GITHUB_REPO) || '').trim();
  const branch = String((env && env.GITHUB_BRANCH) || 'cms-migration').trim() || 'cms-migration';

  if (!owner || !repo) {
    throw new HttpError(500, 'server_misconfigured', 'The GitHub repository is not configured on the Worker.');
  }

  return { owner, repo, branch };
}

function githubToken(env) {
  const token = String((env && env.GITHUB_TOKEN) || '').trim();
  if (!token) {
    throw new HttpError(500, 'server_misconfigured', 'The GitHub token is not configured on the Worker.');
  }
  return token;
}

async function githubFetch(env, path, init = {}) {
  const token = githubToken(env);
  const url = `${GITHUB_API}/repos/${encodeURIComponent(githubConfig(env).owner)}/${encodeURIComponent(githubConfig(env).repo)}${path}`;

  let response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'inamcodes-portfolio-cms',
        ...(init.headers || {})
      }
    });
  } catch (_) {
    throw new HttpError(502, 'github_unreachable', 'Could not reach GitHub. Try again in a moment.');
  }

  return response;
}

function decodeBase64Utf8(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    for (let offset = 0; offset < chunk.length; offset += 1) {
      binary += String.fromCharCode(chunk[offset]);
    }
  }

  return btoa(binary);
}

async function getGithubFile(env, file) {
  const branch = githubConfig(env).branch;
  const path = `/contents/${file
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')}?ref=${encodeURIComponent(branch)}`;

  const response = await githubFetch(env, path, { method: 'GET' });

  if (response.status === 404) return null;

  if (response.status === 401 || response.status === 403) {
    throw new HttpError(502, 'github_auth_failed', 'GitHub rejected the Worker token. Check the token permissions.');
  }

  if (!response.ok) {
    throw new HttpError(502, 'github_error', `GitHub returned HTTP ${response.status}.`);
  }

  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new HttpError(502, 'github_error', 'GitHub returned an unreadable response.');
  }

  if (!data || data.type !== 'file' || typeof data.content !== 'string') {
    throw new HttpError(502, 'github_error', `GitHub did not return a file for ${file}.`);
  }

  let content;
  try {
    content = JSON.parse(decodeBase64Utf8(data.content.replace(/\s+/g, '')));
  } catch (_) {
    throw new HttpError(502, 'invalid_remote_json', `${file} on GitHub is not valid JSON.`);
  }

  return {
    content,
    sha: data.sha,
    path: data.path
  };
}

function assertWritableBranch(branch) {
  if (PROTECTED_BRANCHES.has(String(branch || '').toLowerCase())) {
    throw new HttpError(
      500,
      'write_branch_forbidden',
      `Refusing to write to protected branch “${branch}”. Set GITHUB_BRANCH to cms-migration.`
    );
  }
}

async function putGithubFile(env, file, content, sha) {
  const { branch } = githubConfig(env);
  assertWritableBranch(branch);
  const path = `/contents/${file
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')}`;

  const body = {
    message: `Update ${file} via portfolio admin`,
    content: encodeBase64Utf8(`${JSON.stringify(content, null, 2)}\n`),
    branch
  };

  if (sha) body.sha = sha;

  const response = await githubFetch(env, path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (response.status === 409 || response.status === 422) {
    let latest = null;
    try {
      latest = await getGithubFile(env, file);
    } catch (_) {
      latest = null;
    }

    throw new ConflictError(
      'This file changed on GitHub while you were editing. Reload and try again.',
      latest ? { content: latest.content, sha: latest.sha } : null
    );
  }

  if (!response.ok) {
    throw new HttpError(502, 'github_error', `GitHub could not save ${file} (HTTP ${response.status}).`);
  }

  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new HttpError(502, 'github_error', 'GitHub saved the file but returned an unreadable response.');
  }

  return {
    sha: data && data.content && data.content.sha ? data.content.sha : '',
    commitSha: data && data.commit && data.commit.sha ? data.commit.sha : '',
    commitUrl: data && data.commit && data.commit.html_url ? data.commit.html_url : ''
  };
}

/* -------------------------------------------------------------------------- */
/*  API handlers                                                               */
/* -------------------------------------------------------------------------- */

async function listContent(env, user, headers) {
  const files = parseAllowedFiles(env && env.ALLOWED_FILES);

  const entries = await Promise.all(
    files.map(async (file) => {
      const entry = await getGithubFile(env, file);
      return [file, entry];
    })
  );

  const payload = {};
  for (const [file, entry] of entries) {
    if (!entry) continue;
    payload[file] = {
      content: entry.content,
      sha: entry.sha
    };
  }

  return jsonResponse(
    {
      ok: true,
      files: payload,
      user: { login: user && user.login ? user.login : '', id: user && user.id ? user.id : null }
    },
    200,
    headers
  );
}

async function readJsonBody(request) {
  const lengthHeader = request.headers.get('Content-Length');
  if (lengthHeader) {
    const declaredLength = Number(lengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_CONTENT_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'The request body is too large.');
    }
  }

  let raw;
  try {
    raw = await request.text();
  } catch (_) {
    throw new HttpError(400, 'invalid_body', 'Could not read the request body.');
  }

  if (new TextEncoder().encode(raw).byteLength > MAX_CONTENT_BYTES) {
    throw new HttpError(413, 'payload_too_large', 'The request body is too large.');
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    throw new HttpError(400, 'invalid_json', 'The request body must be valid JSON.');
  }

  if (!isPlainObject(parsed)) {
    throw new HttpError(400, 'invalid_body', 'The request body must be a JSON object.');
  }

  return parsed;
}

async function updateContent(request, env, user, rawFile, headers) {
  assertWritableBranch(githubConfig(env).branch);

  const allowed = parseAllowedFiles(env && env.ALLOWED_FILES);
  let file;

  try {
    file = decodeURIComponent(rawFile);
  } catch (_) {
    throw new HttpError(400, 'invalid_file', 'The filename is not valid.');
  }

  if (!/^[a-z0-9-]+\.json$/.test(file) || !allowed.includes(file)) {
    throw new HttpError(403, 'file_not_allowed', 'This file is not approved for editing.');
  }

  const body = await readJsonBody(request);
  const content = body.content;

  validateContent(file, content);

  const baseSha = body.baseSha === undefined || body.baseSha === null
    ? ''
    : String(body.baseSha).trim();

  if (baseSha && !/^[a-f0-9]{40,64}$/i.test(baseSha)) {
    throw new HttpError(400, 'invalid_base_sha', 'baseSha is not a valid GitHub file SHA.');
  }

  const latest = await getGithubFile(env, file);

  if (latest && !baseSha) {
    throw new ConflictError(
      'This file already exists on GitHub. Reload it before saving.',
      { content: latest.content, sha: latest.sha }
    );
  }

  if (latest && baseSha !== latest.sha) {
    throw new ConflictError(
      'This file changed on GitHub while you were editing. Reload and try again.',
      { content: latest.content, sha: latest.sha }
    );
  }

  if (!latest && baseSha) {
    throw new ConflictError(
      'This file no longer exists on GitHub. Reload before saving.',
      null
    );
  }

  content.updatedAt = new Date().toISOString();

  const result = await putGithubFile(env, file, content, latest ? latest.sha : '');

  return jsonResponse(
    {
      ok: true,
      file,
      sha: result.sha,
      updatedAt: content.updatedAt,
      user: { login: user && user.login ? user.login : '', id: user && user.id ? user.id : null },
      commit: {
        sha: result.commitSha,
        url: result.commitUrl
      }
    },
    200,
    headers
  );
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');

  if (origin && !originIsAllowed(request, env)) {
    return jsonResponse(
      {
        ok: false,
        error: { code: 'origin_not_allowed', message: 'This origin is not allowed to use the API.' }
      },
      403,
      { Vary: 'Origin' }
    );
  }

  const headers = corsHeaders(request, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  if (url.pathname === '/api/health') {
    if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], headers);
    return jsonResponse({ ok: true }, 200, headers);
  }

  let session;
  try {
    session = await requireSession(request, env);
  } catch (error) {
    return errorResponse(error, headers);
  }

  const user = session.user;

  try {
    if (url.pathname === SESSION_ROUTE) {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], headers);
      return jsonResponse(
        {
          ok: true,
          user,
          expiresAt: session.expiresAt
        },
        200,
        headers
      );
    }

    if (url.pathname === CONTENT_ROUTE) {
      if (request.method !== 'GET') return methodNotAllowed(['GET', 'OPTIONS'], headers);
      return await listContent(env, user, headers);
    }

    if (url.pathname.startsWith(CONTENT_ROUTE_PREFIX)) {
      if (request.method !== 'PUT') return methodNotAllowed(['PUT', 'OPTIONS'], headers);
      return await updateContent(request, env, user, url.pathname.slice(CONTENT_ROUTE_PREFIX.length), headers);
    }

    return jsonResponse(
      {
        ok: false,
        error: { code: 'not_found', message: 'API route not found.' }
      },
      404,
      headers
    );
  } catch (error) {
    if (error instanceof AuthError || error instanceof ValidationError || error instanceof ConflictError || error instanceof HttpError) {
      return errorResponse(error, headers);
    }

    console.error('API error:', error && error.message ? error.message : error);
    return errorResponse(new HttpError(500, 'internal_error', 'Something went wrong.'), headers);
  }
}

/* -------------------------------------------------------------------------- */
/*  OAuth routes and admin sign-in page                                        */
/* -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlResponse(html, status = 200, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      ...extraHeaders
    }
  });
}

function authPageResponse(status, { title, message, signIn = true }) {
  const heading = escapeHtml(title);
  const body = escapeHtml(message);
  const actions = signIn
    ? `<a class="btn btn-primary" href="/auth/github/start">Sign in with GitHub</a>
       <a class="btn btn-secondary" href="/admin/">Back to admin</a>`
    : `<a class="btn btn-secondary" href="/admin/">Back to admin</a>`;

  return htmlResponse(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>${heading} · Portfolio Admin</title>
  <link rel="stylesheet" href="/admin/style.css">
</head>
<body class="signin-body">
  <main class="signin-page">
    <section class="signin-card">
      <div class="brand-mark" aria-hidden="true">IM</div>
      <p class="eyebrow">Portfolio CMS</p>
      <h1>${heading}</h1>
      <p class="item-sub">${body}</p>
      <div class="form-actions">
        ${actions}
      </div>
    </section>
  </main>
</body>
</html>`,
    status
  );
}

function authErrorResponse(error, extraCookie = '') {
  const status = error && Number.isInteger(error.status) ? error.status : 500;
  const message = error && error.message ? error.message : 'GitHub sign-in failed. Please try again.';
  const response = authPageResponse(status, {
    title: status >= 500 ? 'GitHub sign-in unavailable' : 'GitHub sign-in failed',
    message
  });

  if (extraCookie) response.headers.append('Set-Cookie', extraCookie);
  return response;
}

function serveSignInPage() {
  return authPageResponse(200, {
    title: 'Sign in to Portfolio CMS',
    message:
      'Sign in with the authorized GitHub account to manage portfolio content. Only that account can read or change CMS data.'
  });
}

async function handleOAuthCallback(request, env, url) {
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const oauthError = url.searchParams.get('error') || '';
  const cookies = parseCookies(request.headers.get('Cookie'));
  const expectedState = cookies[STATE_COOKIE] || '';

  const finishError = (status, message) => {
    const response = authPageResponse(status, {
      title: status >= 500 ? 'GitHub sign-in unavailable' : 'GitHub sign-in failed',
      message
    });
    response.headers.append('Set-Cookie', clearStateCookie());
    response.headers.append('Set-Cookie', clearReturnCookie());
    return response;
  };

  const returnUrl = resolveReturnUrl(cookies[RETURN_COOKIE], request, env);

  if (oauthError) {
    return finishError(
      403,
      oauthError === 'access_denied'
        ? 'GitHub sign-in was cancelled.'
        : 'GitHub sign-in was not completed. Please try again.'
    );
  }

  if (!code || !state) {
    return finishError(400, 'The GitHub sign-in response is incomplete. Please try again.');
  }

  if (!expectedState || !timingSafeEqual(state, expectedState)) {
    return finishError(400, 'The GitHub sign-in request could not be verified. Please try again.');
  }

  let config;
  try {
    config = oauthConfig(env);
  } catch (error) {
    return authErrorResponse(error, clearStateCookie());
  }

  try {
    const accessToken = await exchangeCodeForToken({
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      callbackUrl: resolveCallbackUrl(request, env)
    });

    const githubUser = await fetchGitHubUser(accessToken);

    if (!isAllowedGitHubUser(githubUser, env)) {
      return finishError(403, 'This GitHub account is not allowed to manage the portfolio.');
    }

    const session = await createSessionCookie(githubUser, env);

    if (returnUrl) {
      const redirectHeaders = new Headers({
        Location: `${returnUrl}#cms_token=${encodeURIComponent(session.token)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      });
      redirectHeaders.append('Set-Cookie', clearStateCookie());
      redirectHeaders.append('Set-Cookie', clearReturnCookie());
      return new Response(null, { status: 302, headers: redirectHeaders });
    }

    const headers = new Headers({
      Location: new URL('/admin/', request.url).toString(),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    headers.append('Set-Cookie', clearStateCookie());
    headers.append('Set-Cookie', session.cookie);

    return new Response(null, { status: 302, headers });
  } catch (error) {
    if (error instanceof AuthError) {
      return finishError(error.status, error.message);
    }

    console.error('OAuth callback error:', error && error.message ? error.message : error);
    return finishError(500, 'GitHub sign-in failed. Please try again.');
  }
}

async function handleAuth(request, env, url) {
  const origin = request.headers.get('Origin');

  if (origin && !originIsAllowed(request, env)) {
    return jsonResponse(
      {
        ok: false,
        error: { code: 'origin_not_allowed', message: 'This origin is not allowed to use the API.' }
      },
      403,
      { Vary: 'Origin' }
    );
  }

  if (url.pathname === '/auth/github/start') {
    if (request.method !== 'GET') return methodNotAllowed(['GET']);

    try {
      const config = oauthConfig(env);
      const requestedReturn = url.searchParams.get('return') || '';
      const returnUrl = resolveReturnUrl(requestedReturn, request, env);

      if (requestedReturn && !returnUrl) {
        return authErrorResponse(new AuthError('That return address is not allowed.', 'invalid_return', 400));
      }

      const existing = returnUrl ? null : await readSession(request, env);
      if (existing) {
        return new Response(null, {
          status: 302,
          headers: { Location: new URL('/admin/', request.url).toString(), 'Cache-Control': 'no-store' }
        });
      }

      const state = createOAuthState();
      const authorizeUrl = buildAuthorizeUrl({
        clientId: config.clientId,
        callbackUrl: resolveCallbackUrl(request, env),
        state
      });

      if (returnUrl) {
        const startHeaders = new Headers({ Location: authorizeUrl, 'Cache-Control': 'no-store' });
        startHeaders.append('Set-Cookie', stateCookie(state));
        startHeaders.append('Set-Cookie', returnCookie(returnUrl));
        return new Response(null, { status: 302, headers: startHeaders });
      }

      return new Response(null, {
        status: 302,
        headers: {
          Location: authorizeUrl,
          'Cache-Control': 'no-store',
          'Set-Cookie': stateCookie(state)
        }
      });
    } catch (error) {
      return authErrorResponse(error);
    }
  }

  if (url.pathname === '/auth/github/callback') {
    if (request.method !== 'GET') return methodNotAllowed(['GET']);
    return handleOAuthCallback(request, env, url);
  }

  if (url.pathname === '/auth/logout') {
    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== 'POST') {
      return methodNotAllowed(['POST', 'OPTIONS'], cors);
    }

    return jsonResponse(
      {
        ok: true
      },
      200,
      {
        ...cors,
        'Set-Cookie': clearSessionCookie()
      }
    );
  }

  return jsonResponse(
    {
      ok: false,
      error: { code: 'not_found', message: 'Auth route not found.' }
    },
    404
  );
}

/* -------------------------------------------------------------------------- */
/*  Admin static assets                                                        */
/* -------------------------------------------------------------------------- */

async function serveAdmin(request, env, url) {
  if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    return new Response('Admin assets are not configured on this Worker.', {
      status: 500,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const assetUrl = new URL(request.url);
  const requestedPath = url.pathname.slice('/admin'.length);
  assetUrl.pathname = requestedPath && requestedPath !== '/' ? requestedPath : '/index.html';

  let response;
  try {
    response = await env.ASSETS.fetch(new Request(assetUrl.toString(), request));
  } catch (_) {
    return new Response('Could not load the admin dashboard.', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  // Never forward redirects from the assets layer to the browser: they point
  // outside /admin/ and can create redirect loops with the routes above.
  if (response.status >= 300 && response.status < 400) {
    return new Response('Admin asset could not be served (unexpected redirect).', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Cache-Control', 'no-store');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

/* -------------------------------------------------------------------------- */
/*  Entry point                                                                */
/* -------------------------------------------------------------------------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env);
      }

      if (url.pathname.startsWith('/auth/')) {
        return await handleAuth(request, env, url);
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed.', {
          status: 405,
          headers: {
            Allow: 'GET, HEAD',
            'Content-Type': 'text/plain; charset=utf-8'
          }
        });
      }

      if (url.pathname === '/' || url.pathname === '/admin') {
        return Response.redirect(new URL('/admin/', url).toString(), 308);
      }

      if (url.pathname.startsWith('/admin/')) {
        if (url.pathname === '/admin/' || url.pathname === '/admin/index.html') {
          const session = await readSession(request, env);
          if (!session) return serveSignInPage();
        }
        return await serveAdmin(request, env, url);
      }

      return new Response('Not found.', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    } catch (error) {
      console.error('Worker error:', error && error.message ? error.message : error);
      return jsonResponse(
        {
          ok: false,
          error: { code: 'internal_error', message: 'Something went wrong.' }
        },
        500
      );
    }
  }
};
