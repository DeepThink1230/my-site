import { ipHash, json } from './_lib.js';

const SESSION_SECONDS = 8 * 60 * 60;
const ATTEMPT_WINDOW = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS site_copy (field TEXT PRIMARY KEY, value TEXT NOT NULL, revision INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS site_page_copy (scope TEXT NOT NULL, text_key TEXT NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (scope, text_key))',
  'CREATE TABLE IF NOT EXISTS site_editor_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS site_editor_attempts (ip_hash TEXT PRIMARY KEY, window_id INTEGER NOT NULL, count INTEGER NOT NULL)',
];
let schema;

export function ensureEditorSchema(db) {
  schema ??= db.batch(SCHEMA.map(sql => db.prepare(sql))).catch(error => {
    schema = undefined;
    throw error;
  });
  return schema;
}

export function editorResponse(data, status = 200) {
  const response = json(data, status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function editorIsConfigured(request, env) {
  const url = new URL(request.url);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return !!env.DB && typeof env.SITE_EDITOR_PASSWORD === 'string' &&
    env.SITE_EDITOR_PASSWORD.length >= 20 && (url.protocol === 'https:' || isLoopback);
}

export function sameOrigin(request) {
  return request.headers.get('origin') === new URL(request.url).origin;
}

export function isJson(request) {
  return request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

export async function readSmallJson(request, limit = 4096) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buffer = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > buffer.byteLength) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function cookieName(request) {
  return new URL(request.url).protocol === 'https:' ? '__Host-mysite-editor' : 'mysite-editor-local';
}

function sessionToken(request) {
  const key = cookieName(request) + '=';
  const cookie = (request.headers.get('cookie') || '').split(';')
    .map(pair => pair.trim()).find(pair => pair.startsWith(key));
  const token = cookie?.slice(key.length);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

function checksum(text) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
}

export async function isSiteEditor(request, env) {
  const token = sessionToken(request);
  if (!token || !editorIsConfigured(request, env)) return false;
  await ensureEditorSchema(env.DB);
  const row = await env.DB.prepare('SELECT 1 AS active FROM site_editor_sessions WHERE token_hash = ? AND expires_at > ?')
    .bind(hex(await checksum(token)), Date.now()).first();
  return !!row;
}

function setSessionCookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${cookieName(request)}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Strict${secure}`;
}

export async function signIn(request, env, submittedPassword) {
  const now = Date.now();
  const windowId = Math.floor(now / ATTEMPT_WINDOW);
  const ip = await ipHash(request);
  await ensureEditorSchema(env.DB);
  const attempt = await env.DB.prepare(`
    INSERT INTO site_editor_attempts (ip_hash, window_id, count) VALUES (?, ?, 1)
    ON CONFLICT(ip_hash) DO UPDATE SET
      count = CASE WHEN window_id = excluded.window_id THEN MIN(count + 1, 9) ELSE 1 END,
      window_id = excluded.window_id
    RETURNING count
  `).bind(ip, windowId).first();

  if (attempt.count > MAX_ATTEMPTS) {
    const limited = editorResponse({ message: '尝试次数太多，请过几分钟再试。' }, 429);
    limited.headers.set('Retry-After', String(Math.ceil(((windowId + 1) * ATTEMPT_WINDOW - now) / 1000)));
    return limited;
  }

  const [received, expected] = await Promise.all([checksum(submittedPassword), checksum(env.SITE_EDITOR_PASSWORD)]);
  if (!crypto.subtle.timingSafeEqual(received, expected)) {
    return editorResponse({ message: '密码不正确。' }, 401);
  }

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const previous = sessionToken(request);
  const statements = [
    env.DB.prepare('DELETE FROM site_editor_sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM site_editor_attempts WHERE window_id < ? OR ip_hash = ?').bind(windowId - 1, ip),
    env.DB.prepare('INSERT INTO site_editor_sessions (token_hash, expires_at) VALUES (?, ?)')
      .bind(hex(await checksum(token)), now + SESSION_SECONDS * 1000),
  ];
  if (previous) {
    statements.push(env.DB.prepare('DELETE FROM site_editor_sessions WHERE token_hash = ?').bind(hex(await checksum(previous))));
  }
  await env.DB.batch(statements);

  const response = editorResponse({ canEdit: true });
  response.headers.set('Set-Cookie', setSessionCookie(request, token, SESSION_SECONDS));
  return response;
}

export async function signOut(request, env) {
  const token = sessionToken(request);
  if (token && editorIsConfigured(request, env)) {
    await ensureEditorSchema(env.DB);
    await env.DB.prepare('DELETE FROM site_editor_sessions WHERE token_hash = ?')
      .bind(hex(await checksum(token))).run();
  }
  const response = editorResponse({ canEdit: false });
  response.headers.set('Set-Cookie', setSessionCookie(request, '', 0));
  return response;
}
