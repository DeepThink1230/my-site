import {
  editorIsConfigured, editorResponse, isJson, isSiteEditor, readSmallJson, sameOrigin, signIn, signOut,
} from '../_site-editor.js';

export async function onRequestGet({ request, env }) {
  try {
    return editorResponse({ canEdit: await isSiteEditor(request, env), available: editorIsConfigured(request, env) });
  } catch {
    return editorResponse({ message: '暂时无法检查登录状态。' }, 503);
  }
}

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return editorResponse({ message: '请从小站的管理页登录。' }, 403);
  if (!editorIsConfigured(request, env)) return editorResponse({ message: '当前预览尚未配置管理员密码。' }, 503);
  if (!isJson(request)) return editorResponse({ message: '请求格式不正确。' }, 415);
  const body = await readSmallJson(request);
  if (typeof body?.password !== 'string' || !body.password || body.password.length > 512) {
    return editorResponse({ message: '请输入管理员密码。' }, 400);
  }
  try {
    return await signIn(request, env, body.password);
  } catch {
    return editorResponse({ message: '暂时无法登录，请稍后重试。' }, 503);
  }
}

export async function onRequestDelete({ request, env }) {
  if (!sameOrigin(request)) return editorResponse({ message: '请从小站退出登录。' }, 403);
  try {
    return await signOut(request, env);
  } catch {
    return editorResponse({ message: '暂时无法退出，请重试。' }, 503);
  }
}
