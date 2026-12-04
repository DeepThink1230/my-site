import type { PyodideInterface } from 'pyodide';
import sample from './books.csv?raw';

export type Action = 'list' | 'query' | 'add' | 'borrow' | 'return' | 'delete' | 'stats';

export interface BookRecord {
  book_id: string;
  title: string;
  author: string;
  is_borrowed: boolean;
}

export interface Operation {
  action: Action;
  book_id?: string;
  title?: string;
  author?: string;
}

export type Request =
  | { type: 'initialize'; source: string; records: BookRecord[] | null }
  | { type: 'replace'; records: BookRecord[] | null }
  | { type: 'operate'; operation: Operation }
  | { type: 'export' };

interface Snapshot {
  records: BookRecord[];
  counts: { total: number; available: number; borrowed: number };
}

export type Response =
  | ({ type: 'ready' } & Snapshot)
  | ({
      type: 'result';
      result: { ok: boolean; message: string; book_id?: string };
      lines: number[];
    } & Snapshot)
  | { type: 'exported'; contents: string; lines: number[] }
  | { type: 'error' };

const exportPath = '/course/export.csv';

// The adapter lives outside the displayed file so only coursework lines are traced.
const pythonAdapter = `
import json
import sys
from importlib import import_module

sys.path.insert(0, "/course")
library = import_module("library")
books = []

def course_snapshot():
    return {
        "records": library.book_records(books),
        "counts": library.statistics(books),
    }

def course_replace(records_json):
    global books
    records = json.loads(records_json)
    books = (
        library.load_books("/course/books.csv")
        if records is None
        else library.books_from_records(records)
    )
    return json.dumps(dict(course_snapshot(), type="ready"))

def trace_course_call(function, *args, **kwargs):
    lines = []

    def trace_course(frame, event, arg):
        if frame.f_code.co_filename != library.__file__:
            return None
        if event == "line":
            lines.append(frame.f_lineno)
        return trace_course

    previous_trace = sys.gettrace()
    sys.settrace(trace_course)
    try:
        result = function(*args, **kwargs)
    finally:
        sys.settrace(previous_trace)
    return result, lines

def course_operate(operation_json):
    operation = json.loads(operation_json)
    result, lines = trace_course_call(library.apply_action, books, **operation)
    return json.dumps({
        "type": "result",
        "result": result,
        "lines": lines,
        **course_snapshot(),
    })

def course_export():
    _, lines = trace_course_call(library.save_books, "${exportPath}", books)
    return json.dumps(lines)
`;

const runtimeURL = new URL(`${import.meta.env.BASE_URL}pyodide/`, self.location.href);
let python: PyodideInterface | undefined;

function replaceBooks(runtime: PyodideInterface, records: BookRecord[] | null) {
  runtime.globals.set('course_saved_books', JSON.stringify(records));
  try {
    return JSON.parse(runtime.runPython('course_replace(course_saved_books)'));
  } finally {
    runtime.globals.delete('course_saved_books');
  }
}

async function initialize(source: string, records: BookRecord[] | null) {
  const loaderURL = new URL('pyodide.mjs', runtimeURL).href;
  const { loadPyodide }: typeof import('pyodide') = await import(/* @vite-ignore */ loaderURL);
  const runtime = await loadPyodide({ indexURL: runtimeURL.href });
  runtime.FS.mkdir('/course');
  runtime.FS.writeFile('/course/library.py', source);
  runtime.FS.writeFile('/course/books.csv', sample);
  runtime.runPython(pythonAdapter);
  const response = replaceBooks(runtime, records);
  python = runtime;
  return response;
}

self.addEventListener('message', async (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    let response: Response;
    if (request.type === 'initialize') {
      response = await initialize(request.source, request.records);
    } else {
      if (!python) throw new Error('Python runtime is not ready');
      if (request.type === 'replace') {
        response = replaceBooks(python, request.records);
      } else if (request.type === 'export') {
        const lines = JSON.parse(python.runPython('course_export()'));
        const contents = python.FS.readFile(exportPath, { encoding: 'utf8' });
        response = { type: 'exported', contents, lines };
      } else {
        python.globals.set('course_operation', JSON.stringify(request.operation));
        response = JSON.parse(python.runPython('course_operate(course_operation)'));
      }
    }
    self.postMessage(response);
  } catch (error) {
    console.error('Course Python runtime:', error);
    self.postMessage({ type: 'error' } satisfies Response);
  }
});
