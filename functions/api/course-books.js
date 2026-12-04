import { json } from './_lib.js';

const readBooklist = 'SELECT revision, records FROM course_booklist WHERE id = 1';
const createBooklist = `
  CREATE TABLE IF NOT EXISTS course_booklist (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    records TEXT NOT NULL
  )
`;
const examples = [
  { book_id: '001', title: '窗边的植物笔记', author: '林遥', is_borrowed: false },
  { book_id: '002', title: '沿着河堤散步', author: '沈屿', is_borrowed: false },
  { book_id: '003', title: '山间气象观察', author: '周望', is_borrowed: false },
  { book_id: '004', title: '城市里的小书店', author: '许宁', is_borrowed: false },
  { book_id: '005', title: '周末的星图', author: '程夏', is_borrowed: true },
];
const actions = new Set(['add', 'borrow', 'return', 'delete']);

function respond(data, status) {
  const response = json(data, status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

async function getBooklist(db) {
  let row;
  try {
    row = await db.prepare(readBooklist).first();
  } catch (error) {
    if (!/no such table: (?:main\.)?course_booklist\b/i.test(String(error))) throw error;
  }

  // Concurrent first requests may both initialize; the existing copy wins.
  if (!row) {
    await db.batch([
      db.prepare(createBooklist),
      db.prepare('INSERT OR IGNORE INTO course_booklist (id, revision, records) VALUES (1, 0, ?)')
        .bind(JSON.stringify(examples)),
    ]);
    row = await db.prepare(readBooklist).first();
  }

  return { revision: row.revision, records: JSON.parse(row.records) };
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function applyChange(records, action, bookId, body) {
  const existing = records.find(book => book.book_id === bookId);
  if (action === 'add') {
    if (existing) return { message: '这个编号已存在。' };
    const title = text(body.title);
    const author = text(body.author);
    if (!title || !author) return { message: '书名和作者都需要填写。' };
    return { records: [...records, { book_id: bookId, title, author, is_borrowed: false }] };
  }

  if (!existing) return { message: `找不到编号为 ${bookId} 的图书。` };
  if (action === 'delete') {
    if (existing.is_borrowed) return { message: '借出的图书须先归还。' };
    return { records: records.filter(book => book !== existing) };
  }

  const isBorrowed = action === 'borrow';
  if (existing.is_borrowed === isBorrowed) {
    return {
      message: isBorrowed
        ? `《${existing.title}》已借出，不能重复借阅。`
        : `《${existing.title}》目前可借，无需归还。`,
    };
  }
  return {
    records: records.map(book => book === existing ? { ...book, is_borrowed: isBorrowed } : book),
  };
}

function conflict(state) {
  return respond({ ...state, message: '其他设备刚刚更新了书单，已返回最新记录。' }, 409);
}

export async function onRequestGet({ env }) {
  if (!env.DB) return respond({ message: '网站尚未配置共享书单数据库。' }, 503);
  try {
    return respond(await getBooklist(env.DB));
  } catch (error) {
    console.error('读取共享书单失败', error);
    return respond({ message: '共享书单暂时无法读取，请稍后重试。' }, 503);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return respond({ message: '网站尚未配置共享书单数据库。' }, 503);
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return respond({ message: '请求必须使用 JSON 格式。' }, 415);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return respond({ message: '请求格式不对。' }, 400);
  }
  const revision = body?.revision;
  const action = body?.action;
  const bookId = text(body?.book_id);
  if (!Number.isSafeInteger(revision) || revision < 0 || !actions.has(action) || !bookId) {
    return respond({ message: '请提供有效的书单版本、操作和图书编号。' }, 400);
  }

  try {
    const current = await getBooklist(env.DB);
    if (current.revision !== revision) return conflict(current);

    const change = applyChange(current.records, action, bookId, body);
    if (change.message) return respond({ ...current, message: change.message }, 422);

    // Two browsers can read the same version, but only one can replace it.
    const result = await env.DB
      .prepare('UPDATE course_booklist SET revision = revision + 1, records = ? WHERE id = 1 AND revision = ?')
      .bind(JSON.stringify(change.records), revision)
      .run();
    if (result.meta.changes !== 1) return conflict(await getBooklist(env.DB));

    return respond({ revision: revision + 1, records: change.records });
  } catch (error) {
    console.error('更新共享书单失败', error);
    return respond({ message: '共享书单暂时无法保存，请稍后重试。' }, 503);
  }
}
