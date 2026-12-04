import type { BookRecord, Operation } from './worker';

export interface SharedBooks {
  revision: number;
  records: BookRecord[];
}

const endpoint = `${import.meta.env.BASE_URL}api/course-books`;

export function isBookRecord(record: BookRecord) {
  return typeof record?.book_id === 'string' &&
    typeof record.title === 'string' &&
    typeof record.author === 'string' &&
    typeof record.is_borrowed === 'boolean';
}

async function request(options?: RequestInit) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(endpoint, {
      ...options,
      cache: 'no-store',
      signal: controller.signal,
    });
    const data = await response.json();
    return { response, data };
  } finally {
    window.clearTimeout(timer);
  }
}

function parseSnapshot(data: SharedBooks): SharedBooks {
  if (!Number.isSafeInteger(data?.revision) || data.revision < 0 ||
      !Array.isArray(data.records) || !data.records.every(isBookRecord)) {
    throw new Error('Invalid shared book list');
  }
  return { revision: data.revision, records: data.records };
}

export async function fetchSharedBooks() {
  const { response, data } = await request();
  if (!response.ok) throw new Error('Shared book list is unavailable');
  return parseSnapshot(data);
}

export async function saveSharedBooks(revision: number, operation: Operation) {
  const { response, data } = await request({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...operation, revision }),
  });

  if (!response.ok && response.status !== 409 && response.status !== 422) {
    throw new Error('Shared book list update failed');
  }
  return {
    accepted: response.ok,
    message: typeof data.message === 'string' ? data.message : '共享书单已更新，请重新操作。',
    snapshot: parseSnapshot(data),
  };
}
