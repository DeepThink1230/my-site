import type { BookRecord, Operation, Request, Response } from './worker';
import { fetchSharedBooks, isBookRecord, saveSharedBooks } from './sync';
import type { SharedBooks } from './sync';

const controls = document.querySelector<HTMLFieldSetElement>('#course-controls')!;
const queryForm = document.querySelector<HTMLFormElement>('#course-query')!;
const addForm = document.querySelector<HTMLFormElement>('#course-add')!;
const exportButton = document.querySelector<HTMLButtonElement>('#course-export')!;
const bookList = document.querySelector<HTMLTableSectionElement>('#course-book-list')!;
const total = document.querySelector<HTMLElement>('#course-total')!;
const available = document.querySelector<HTMLElement>('#course-available')!;
const borrowed = document.querySelector<HTMLElement>('#course-borrowed')!;
const status = document.querySelector<HTMLElement>('#course-status')!;
const syncStatus = document.querySelector<HTMLElement>('#course-sync-status')!;
const syncMode = document.querySelector<HTMLSelectElement>('#course-sync-mode')!;
const syncRefresh = document.querySelector<HTMLButtonElement>('#course-sync-refresh')!;
const syncNote = document.querySelector<HTMLElement>('#course-sync-note')!;
const retry = document.querySelector<HTMLButtonElement>('#course-retry')!;
const traceLink = document.querySelector<HTMLAnchorElement>('#course-trace-link')!;
const source = document.querySelector<HTMLElement>('#course-source')!;
const sourceLines = [...source.querySelectorAll<HTMLElement>('[data-line]')];
const output = document.querySelector<HTMLElement>('#course-output')!;
const outputState = document.querySelector<HTMLElement>('#course-output-state')!;
const play = document.querySelector<HTMLButtonElement>('#course-play')!;
const next = document.querySelector<HTMLButtonElement>('#course-next')!;
const progress = document.querySelector<HTMLElement>('#course-progress')!;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const storageKey = 'my-life-site.course.books.v1';
const modeKey = 'my-life-site.course.mode.v1';
const csvFilename = 'books.csv';
const actionLabels: Record<Operation['action'], string> = {
  list: '显示书单',
  query: '查找',
  add: '新增',
  borrow: '借出',
  return: '归还',
  delete: '删除',
  stats: '统计',
};
let worker: Worker | undefined;
let shared: SharedBooks | undefined;
let refreshing = false;
let trace: number[] = [];
let position = -1;
let timer: number | undefined;
let highlighted: HTMLElement | undefined;

function setStatus(message: string, kind: 'info' | 'success' | 'error' = 'info') {
  status.textContent = message;
  status.dataset.kind = kind;
}

function setSyncStatus(message: string, kind: 'info' | 'success' | 'error' = 'info') {
  if (syncStatus.textContent !== message) syncStatus.textContent = message;
  syncStatus.dataset.kind = kind;
}

function showMode(snapshot: SharedBooks | undefined) {
  shared = snapshot;
  syncMode.value = shared ? 'shared' : 'local';
  syncRefresh.hidden = !shared;
  syncNote.hidden = !shared;
  if (shared) setSyncStatus('共享书单已同步', 'success');
  else setSyncStatus('当前书单保存在此浏览器');
}

function setBusy(busy: boolean) {
  controls.disabled = busy;
  syncMode.disabled = busy;
  syncRefresh.disabled = busy;
}

function prefersShared() {
  try {
    return localStorage.getItem(modeKey) !== 'local';
  } catch {
    return true;
  }
}

function rememberMode(mode: string) {
  try {
    localStorage.setItem(modeKey, mode);
  } catch {
    // Switching still works when the browser has disallowed storage.
  }
}

function setOutputState(message: string, kind: 'info' | 'success' | 'error' = 'info') {
  outputState.textContent = message;
  outputState.dataset.kind = kind;
}

function appendOutput(command: string, message: string, kind: 'info' | 'success' | 'error') {
  const entry = document.createElement('div');
  entry.className = 'output-entry';
  entry.dataset.kind = kind;
  const prompt = document.createElement('p');
  prompt.className = 'output-command';
  prompt.textContent = `> ${command}`;
  const result = document.createElement('p');
  result.className = 'output-message';
  result.textContent = message;
  entry.append(prompt, result);

  if (output.firstElementChild?.tagName === 'P' || output.childElementCount >= 30) {
    output.firstElementChild?.remove();
  }
  output.append(entry);
  output.scrollTop = output.scrollHeight;
}

function readRecords(): BookRecord[] | null {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (!Array.isArray(records)) return null;
    return records.every(isBookRecord) ? records : null;
  } catch {
    return null;
  }
}

async function replaceBooks(runtime: Worker, records: BookRecord[] | null) {
  const response = await exchange(runtime, { type: 'replace', records }, 10_000);
  if (response.type !== 'ready') throw new Error('Unexpected book list response');
  return response;
}

function exchange(runtime: Worker, request: Request, timeout: number) {
  return new Promise<Exclude<Response, { type: 'error' }>>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Python runtime timed out'));
    }, timeout);

    function cleanup() {
      window.clearTimeout(timer);
      runtime.removeEventListener('message', onMessage);
      runtime.removeEventListener('error', onError);
    }

    function onMessage(event: MessageEvent<Response>) {
      cleanup();
      if (event.data.type === 'error') reject(new Error('Python runtime failed'));
      else resolve(event.data);
    }

    function onError(event: ErrorEvent) {
      cleanup();
      reject(event.error ?? new Error(event.message));
    }

    runtime.addEventListener('message', onMessage);
    runtime.addEventListener('error', onError);
    runtime.postMessage(request);
  });
}

function renderBooks(
  snapshot: Extract<Response, { type: 'ready' | 'result' }>,
  selected?: string,
) {
  total.textContent = String(snapshot.counts.total);
  available.textContent = String(snapshot.counts.available);
  borrowed.textContent = String(snapshot.counts.borrowed);
  bookList.replaceChildren();

  if (snapshot.records.length === 0) {
    const cell = bookList.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = '书单为空，可以先新增一本图书。';
    return;
  }

  for (const book of snapshot.records) {
    const row = bookList.insertRow();
    row.dataset.bookId = book.book_id;
    if (selected === book.book_id) row.dataset.selected = 'true';
    for (const text of [book.book_id, book.title, book.author]) {
      row.insertCell().textContent = text;
    }

    const chip = document.createElement('span');
    chip.dataset.borrowed = String(book.is_borrowed);
    chip.textContent = book.is_borrowed ? '已借出' : '可借';
    row.insertCell().append(chip);

    const actions = row.insertCell();
    for (const [action, label] of [['borrow', '借出'], ['return', '归还'], ['delete', '删除']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = action;
      button.textContent = label;
      button.setAttribute('aria-label', `${label}《${book.title}》`);
      actions.append(button);
    }
  }
}

function updatePlayback() {
  play.disabled = trace.length === 0;
  next.disabled = position >= trace.length - 1;
  play.textContent = timer !== undefined ? '暂停' : next.disabled && trace.length ? '重播' : '播放';
}

function pause() {
  window.clearInterval(timer);
  timer = undefined;
  updatePlayback();
}

function keepHighlightedInView() {
  if (!highlighted) return;
  if (highlighted.offsetTop < source.scrollTop ||
      highlighted.offsetTop + highlighted.offsetHeight > source.scrollTop + source.clientHeight) {
    source.scrollTop = highlighted.offsetTop - source.clientHeight / 2;
  }
}

function showStep(index: number) {
  position = index;
  highlighted?.removeAttribute('aria-current');
  highlighted = sourceLines[trace[index] - 1];
  highlighted.setAttribute('aria-current', 'step');
  keepHighlightedInView();
  progress.textContent = `${index + 1} / ${trace.length} 步 · 第 ${trace[index]} 行`;
  if (index === trace.length - 1) pause();
  else updatePlayback();
}

function startPlayback() {
  if (trace.length === 0) return;
  if (position >= trace.length - 1) showStep(0);
  if (trace.length < 2) return;
  timer = window.setInterval(() => showStep(position + 1), 220);
  updatePlayback();
}

function setTrace(lines: number[]) {
  pause();
  highlighted?.removeAttribute('aria-current');
  highlighted = undefined;
  trace = lines.filter(line => Number.isInteger(line) && line > 0 && line <= sourceLines.length);
  traceLink.hidden = trace.length === 0;
  position = -1;
  progress.textContent = '等待操作';
  if (trace.length) {
    showStep(0);
    if (!reducedMotion.matches) startPlayback();
  }
  updatePlayback();
}

play.addEventListener('click', () => {
  if (timer === undefined) startPlayback();
  else pause();
});
next.addEventListener('click', () => {
  pause();
  if (position < trace.length - 1) showStep(position + 1);
});
window.addEventListener('resize', keepHighlightedInView);
traceLink.addEventListener('click', keepHighlightedInView);

function fail(command: string, message: string) {
  worker?.terminate();
  worker = undefined;
  setBusy(true);
  retry.hidden = false;
  setStatus(message, 'error');
  setOutputState('运行报错', 'error');
  appendOutput(command, message, 'error');
}

async function initialize() {
  retry.hidden = true;
  setBusy(true);
  setStatus('正在加载 Python…');
  setOutputState('正在加载 Python…');
  const wantsShared = prefersShared();
  if (wantsShared) setSyncStatus('正在连接共享书单…');
  try {
    const startingSnapshot = wantsShared ? await fetchSharedBooks().catch(() => undefined) : undefined;
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const source = sourceLines.map(line => line.querySelector('code')!.textContent).join('\n');
    const records = startingSnapshot?.records ?? readRecords();
    const response = await exchange(worker, { type: 'initialize', source, records }, 45_000);
    if (response.type !== 'ready') throw new Error('Unexpected Python response');
    showMode(startingSnapshot);
    if (wantsShared && !startingSnapshot) {
      setSyncStatus('共享书单暂不可用，当前显示本机书单', 'error');
    }
    renderBooks(response);
    setStatus('输入编号查找图书，或从书单里选择一次操作。');
    setOutputState('Python 已就绪', 'success');
    setBusy(false);
  } catch {
    fail('启动 Python', 'Python 加载失败，请重试。');
  }
}

async function switchMode(nextMode: string) {
  if (!worker || controls.disabled) {
    syncMode.value = shared ? 'shared' : 'local';
    return;
  }

  const runtime = worker;
  setBusy(true);
  let snapshot: SharedBooks | undefined;
  if (nextMode === 'shared') {
    setSyncStatus('正在连接共享书单…');
    try {
      snapshot = await fetchSharedBooks();
    } catch {
      syncMode.value = 'local';
      setSyncStatus('共享书单暂不可用，当前显示本机书单', 'error');
      setBusy(false);
      return;
    }
  }

  try {
    const refreshed = await replaceBooks(runtime, snapshot?.records ?? readRecords());
    showMode(snapshot);
    rememberMode(nextMode);
    renderBooks(refreshed);
    setTrace([]);
    setStatus(snapshot ? '已打开共享书单。' : '已打开本机书单。');
    setBusy(false);
  } catch {
    fail('切换书单', '切换书单失败，请重试。');
  }
}

async function refreshSharedBooks() {
  if (!shared || !worker || controls.disabled || refreshing) return;
  const activeSnapshot = shared;
  const runtime = worker;
  refreshing = true;
  try {
    let latest: SharedBooks;
    try {
      latest = await fetchSharedBooks();
    } catch {
      if (shared === activeSnapshot && worker === runtime) {
        setSyncStatus('暂时无法同步，正在重试', 'error');
      }
      return;
    }
    if (shared !== activeSnapshot || worker !== runtime || controls.disabled) return;

    if (latest.revision > shared.revision) {
      const focused = document.activeElement;
      const selected = bookList.querySelector<HTMLElement>('tr[data-selected]')?.dataset.bookId;
      setBusy(true);
      const refreshed = await replaceBooks(runtime, latest.records);
      shared = latest;
      renderBooks(refreshed, selected);
      setBusy(false);
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
    }
    setSyncStatus('共享书单已同步', 'success');
  } catch {
    fail('同步书单', '同步后的书单加载失败，请重试。');
  } finally {
    refreshing = false;
  }
}

type OperationResult = Extract<Response, { type: 'result' }>;

async function syncChange(runtime: Worker, operation: Operation, result: OperationResult) {
  const previous = shared!;
  let update: Awaited<ReturnType<typeof saveSharedBooks>>;
  try {
    update = await saveSharedBooks(previous.revision, operation);
  } catch {
    const restored = await replaceBooks(runtime, previous.records);
    shared = { ...previous };
    setSyncStatus('未收到同步确认，正在重试读取', 'error');
    return {
      ...result,
      records: restored.records,
      counts: restored.counts,
      result: { ok: false, message: '未收到写入确认，请同步书单后再试。' },
      lines: [],
    };
  }

  const confirmed = await replaceBooks(runtime, update.snapshot.records);
  shared = update.snapshot;
  setSyncStatus('共享书单已同步', 'success');
  return {
    ...result,
    records: confirmed.records,
    counts: confirmed.counts,
    result: update.accepted ? result.result : { ok: false, message: update.message },
    lines: update.accepted ? result.lines : [],
  };
}

async function operate(operation: Operation, trigger?: HTMLButtonElement) {
  if (!worker || controls.disabled) return;
  const command = [actionLabels[operation.action], operation.book_id?.trim()].filter(Boolean).join(' ');
  setBusy(true);
  setOutputState('正在执行…');
  setTrace([]);
  try {
    let response = await exchange(worker, { type: 'operate', operation }, 10_000);
    if (response.type !== 'result') throw new Error('Unexpected Python response');
    const changesBooks = ['add', 'borrow', 'return', 'delete'].includes(operation.action);
    if (response.result.ok && changesBooks && shared) {
      response = await syncChange(worker, operation, response);
    }
    const { result, records } = response;
    renderBooks(response, result.book_id);
    let message = result.message;
    if (result.ok && operation.action === 'query') {
      message = `查找成功 · ${message}`;
    }
    if (result.ok && changesBooks && !shared) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(records));
      } catch {
        message += ' 浏览器未允许保存，本次刷新前仍可继续操作。';
      }
    }
    setStatus(message, result.ok ? 'success' : 'error');
    setOutputState('执行结束 · 无报错', 'success');
    appendOutput(command, result.ok ? message : `业务提示 · ${message}`, result.ok ? 'success' : 'info');
    setTrace(response.lines);
    if (result.ok && operation.action === 'add') addForm.reset();
    setBusy(false);
    if (trigger) {
      const row = [...bookList.rows].find(row => row.dataset.bookId === operation.book_id);
      row?.querySelector<HTMLButtonElement>(`[data-action="${operation.action}"]`)?.focus();
    }
  } catch {
    fail(command, '这次操作未能完成，请重试。');
  }
}

async function chooseCsvFile() {
  const pickerWindow = window as Window & {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: Array<{ description: string; accept: Record<string, string[]> }>;
    }) => Promise<FileSystemFileHandle>;
  };
  if (!pickerWindow.showSaveFilePicker) return undefined;

  try {
    return await pickerWindow.showSaveFilePicker({
      suggestedName: csvFilename,
      types: [{ description: 'CSV 文件', accept: { 'text/csv': ['.csv'] } }],
    });
  } catch (error) {
    // An embedded browser may expose the API while disallowing its save dialog.
    if (error instanceof DOMException && error.name === 'SecurityError') return undefined;
    throw error;
  }
}

function downloadCsv(file: Blob) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = csvFilename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportBooks() {
  if (!worker || controls.disabled) return;
  const runtime = worker;
  const command = '导出 CSV';
  setBusy(true);
  setOutputState('正在导出 CSV…');

  try {
    // The save dialog must be requested before waiting for the Python worker.
    const destination = await chooseCsvFile();
    setTrace([]);
    const response = await exchange(runtime, { type: 'export' }, 10_000).catch(() => {
      fail(command, 'CSV 生成失败，请重试。');
    });
    if (!response) return;
    if (response.type !== 'exported') throw new Error('Unexpected CSV response');

    setTrace(response.lines);
    const csv = new Blob([response.contents], { type: 'text/csv;charset=utf-8' });
    let message: string;
    if (destination) {
      const writable = await destination.createWritable();
      try {
        await writable.write(csv);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
      message = `已将 ${destination.name} 保存到你选择的位置。`;
    } else {
      downloadCsv(csv);
      message = '已发起 CSV 下载，可在浏览器的下载记录中查看保存位置。';
    }

    setStatus(message, 'success');
    setOutputState('执行结束 · 无报错', 'success');
    appendOutput(command, message, 'success');
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      const message = '已取消导出。';
      setStatus(message);
      setOutputState('已取消');
      appendOutput(command, message, 'info');
    } else {
      const message = 'CSV 导出失败，请重试或选择其他保存位置。';
      setStatus(message, 'error');
      setOutputState('导出失败', 'error');
      appendOutput(command, message, 'error');
    }
  } finally {
    setBusy(!worker);
  }
}

queryForm.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(queryForm);
  void operate({ action: 'query', book_id: String(fields.get('book_id')) });
});

addForm.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(addForm);
  void operate({
    action: 'add',
    book_id: String(fields.get('book_id')),
    title: String(fields.get('title')),
    author: String(fields.get('author')),
  });
});

bookList.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-action]');
  const book_id = button?.closest('tr')?.dataset.bookId;
  const action = button?.dataset.action;
  if (book_id && (action === 'borrow' || action === 'return' || action === 'delete')) {
    void operate({ action, book_id }, button);
  }
});

retry.addEventListener('click', () => void initialize());
exportButton.addEventListener('click', () => void exportBooks());
syncMode.addEventListener('change', () => void switchMode(syncMode.value));
syncRefresh.addEventListener('click', () => void refreshSharedBooks());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshSharedBooks();
});
window.setInterval(() => {
  if (!document.hidden) void refreshSharedBooks();
}, 5000);
void initialize();
