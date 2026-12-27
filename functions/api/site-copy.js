import { editableFields, normalizeTextPage, pageTextLimit, sharedTextScope } from '../../src/site-copy-fields.js';
import { cleanText } from './_lib.js';
import { editorResponse, ensureEditorSchema, isJson, isSiteEditor, readSmallJson, sameOrigin } from './_site-editor.js';

export async function onRequestGet({ request, env }) {
  if (!env.DB) return editorResponse({ values: {}, texts: {}, canEdit: false });
  const page = normalizeTextPage(new URL(request.url).searchParams.get('page')) || '/';
  try {
    await ensureEditorSchema(env.DB);
    const [fixed, pageCopy, canEdit] = await Promise.all([
      env.DB.prepare('SELECT field, value, revision FROM site_copy').all(),
      env.DB.prepare('SELECT scope, text_key, value, revision FROM site_page_copy WHERE scope IN (?, ?)')
        .bind(sharedTextScope, page).all(),
      isSiteEditor(request, env),
    ]);
    return editorResponse({
      values: Object.fromEntries(fixed.results.filter(row => Object.hasOwn(editableFields, row.field))
        .map(({ field, value, revision }) => [field, { value, revision }])),
      texts: Object.fromEntries(pageCopy.results
        .map(({ scope, text_key, value, revision }) => [`${scope}:${text_key}`, { value, revision }])),
      canEdit,
    });
  } catch {
    return editorResponse({ message: '暂时无法读取站点文案。' }, 503);
  }
}

const revisionConflict = latest => editorResponse({
  message: '这段文字刚在别处被改过。点取消可查看最新版本。',
  latest,
}, 409);

async function saveField(db, body) {
  const { field, value, revision } = body;
  if (typeof field !== 'string' || !Object.hasOwn(editableFields, field) ||
      typeof value !== 'string' || value.length > editableFields[field].limit) {
    return editorResponse({ message: '文案格式不正确或超出长度。' }, 400);
  }
  const savedValue = cleanText(value, editableFields[field].limit);
  const result = revision === 0
    ? await db.prepare('INSERT OR IGNORE INTO site_copy (field, value, revision) VALUES (?, ?, 1)')
      .bind(field, savedValue).run()
    : await db.prepare('UPDATE site_copy SET value = ?, revision = revision + 1 WHERE field = ? AND revision = ?')
      .bind(savedValue, field, revision).run();
  if (result.meta.changes !== 1) {
    return revisionConflict(await db.prepare('SELECT value, revision FROM site_copy WHERE field = ?').bind(field).first());
  }
  return editorResponse({ field, value: savedValue, revision: revision + 1 });
}

async function savePageText(db, body) {
  const { scope, key, value, revision } = body;
  if (typeof scope !== 'string' || (scope !== sharedTextScope && normalizeTextPage(scope) !== scope) ||
      typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) ||
      typeof value !== 'string' || value.length > pageTextLimit) {
    return editorResponse({ message: '页面文案格式不正确或超出长度。' }, 400);
  }
  const savedValue = cleanText(value, pageTextLimit, true);
  const result = revision === 0
    ? await db.prepare('INSERT OR IGNORE INTO site_page_copy (scope, text_key, value, revision) VALUES (?, ?, ?, 1)')
      .bind(scope, key, savedValue).run()
    : await db.prepare('UPDATE site_page_copy SET value = ?, revision = revision + 1 WHERE scope = ? AND text_key = ? AND revision = ?')
      .bind(savedValue, scope, key, revision).run();
  if (result.meta.changes !== 1) {
    return revisionConflict(await db.prepare('SELECT value, revision FROM site_page_copy WHERE scope = ? AND text_key = ?')
      .bind(scope, key).first());
  }
  return editorResponse({ scope, key, value: savedValue, revision: revision + 1 });
}

export async function onRequestPut({ request, env }) {
  if (!sameOrigin(request)) return editorResponse({ message: '请从小站页面保存文案。' }, 403);
  if (!isJson(request)) return editorResponse({ message: '请求格式不正确。' }, 415);
  try {
    if (!await isSiteEditor(request, env)) return editorResponse({ message: '请重新登录管理入口后再保存。' }, 401);
    const body = await readSmallJson(request, 32768);
    if (!Number.isSafeInteger(body?.revision) || body.revision < 0) {
      return editorResponse({ message: '文案版本无效，请重新打开编辑。' }, 400);
    }
    return Object.hasOwn(body, 'key') ? await savePageText(env.DB, body) : await saveField(env.DB, body);
  } catch {
    return editorResponse({ message: '暂时无法保存，已保留你的输入。' }, 503);
  }
}
