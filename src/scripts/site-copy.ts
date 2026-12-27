import { editableFields, normalizeTextPage } from '../site-copy-fields.js';

export type CopyField = keyof typeof editableFields;
export type CopyValue = { value: string; revision: number };
export type CopyState = {
  values: Partial<Record<CopyField, CopyValue>>;
  texts: Record<string, CopyValue>;
  canEdit: boolean;
};

const page = normalizeTextPage(location.pathname) || '/';
const listeners = new Set<(state: CopyState) => void>();
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mysite-site-copy') : null;
let state: CopyState = { values: {}, texts: {}, canEdit: false };
let loading: Promise<CopyState> | undefined;
let polling = false;
let generation = 0;

function notify() {
  listeners.forEach(listener => listener(state));
}

function refresh(): Promise<CopyState> {
  if (loading) return loading;
  const requestVersion = generation;
  loading = fetch(`/api/site-copy?page=${encodeURIComponent(page)}`, {
    cache: 'no-store', credentials: 'same-origin',
  }).then(response => {
    if (!response.ok) throw Error('Site copy is unavailable');
    return response.json() as Promise<CopyState>;
  }).then(data => {
    if (requestVersion === generation) {
      state = { values: data.values || {}, texts: data.texts || {}, canEdit: data.canEdit === true };
      notify();
    }
    return state;
  }).catch(() => state).finally(() => { loading = undefined; });
  return loading;
}

function refreshWhenVisible() {
  if (!document.hidden) void refresh();
}

export function subscribeSiteCopy(listener: (current: CopyState) => void) {
  listeners.add(listener);
  listener(state);
  if (polling) return;
  polling = true;
  void refresh();
  window.setInterval(refreshWhenVisible, 4000);
  document.addEventListener('visibilitychange', refreshWhenVisible);
  window.addEventListener('pageshow', refreshWhenVisible);
}

export function announceCopyChange() {
  generation++;
  channel?.postMessage('updated');
}

channel?.addEventListener('message', () => {
  if (!polling) return;
  // If a request started before this broadcast, refresh again after it completes.
  generation++;
  if (loading) void loading.then(refresh);
  else void refresh();
});

type Selection = { field: CopyField } | { scope: string; key: string };

export async function saveSiteText(selection: Selection, value: string, revision: number) {
  const response = await fetch('/api/site-copy', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...selection, value, revision }),
  });
  const data = await response.json();
  if (response.ok || response.status === 409) {
    const saved: CopyValue | undefined = response.ok ? { value: data.value, revision: data.revision } : data.latest ?? undefined;
    generation++;
    if ('field' in selection) {
      state.values[selection.field] = saved;
    } else {
      const entry = `${selection.scope}:${selection.key}`;
      if (saved) state.texts[entry] = saved;
      else delete state.texts[entry];
    }
    notify();
    if (response.ok) announceCopyChange();
  }

  if (response.status === 401) {
    generation++;
    state.canEdit = false;
    notify();
  }
  if (!response.ok) throw Error(data.message || '保存失败，请重试。');
}
