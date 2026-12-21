// A second thread for the databases, beside the one that serves every device and bot. It does two
// things that would hold everyone up there: reads that go through a large part of a file (a search),
// and SQLite's cleaning of its log, which waits for the disk several times.
//
// The thread has its own connection to each file, with a small cache: the system keeps the pages, and
// a thread is 10 MB by itself. In WAL mode it reads what is committed, whatever is being written
// meanwhile. It starts when it is first needed, and it is an aid, never a need:
// without it the caller does the work itself.

import { Worker } from 'node:worker_threads'

type Value = null | string | number | bigint | Uint8Array
type Row = Record<string, unknown>
type Job = { rows: (rows: Row[]) => void; failed: (error: Error) => void }

// Plain JavaScript in a string: the same in tests, under tsx and in the bundled hub, with no file of
// its own to build, ship or find.
const THREAD = `
const { parentPort } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const open = new Map()
function connection(file) {
  let db = open.get(file)
  if (!db) {
    db = new DatabaseSync(file)
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -2000')
    open.set(file, db)
  }
  return db
}
parentPort.on('message', ({ id, file, sql, args }) => {
  try {
    if (sql === null) {
      open.get(file)?.close()
      open.delete(file)
      return parentPort.postMessage({ id, rows: [] })
    }
    parentPort.postMessage({ id, rows: connection(file).prepare(sql).all(...args) })
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error.message, code: error.code, errcode: error.errcode } })
  }
})
`

// The thread is not there: the caller reads for itself.
export class NoThread extends Error {}

let thread: Worker | null = null
let next = 0
const jobs = new Map<number, Job>()
const used = new Set<string>()
// Files being closed: a clean-up asked for on the way out does not open one again.
const closed = new Set<string>()

function start(): Worker {
  // No loader of the main thread's (tsx): this one runs the string above and nothing else.
  const made = new Worker(THREAD, { eval: true, execArgv: [], name: 'databases' })
  made.unref()
  const gone = (error: unknown) => {
    if (thread !== made) return
    thread = null
    used.clear()
    for (const job of jobs.values()) job.failed(new NoThread('The database thread ended', { cause: error }))
    jobs.clear()
  }
  made.on('message', ({ id, rows, error }: { id: number; rows: Row[]; error?: { message: string } }) => {
    const job = jobs.get(id)
    jobs.delete(id)
    if (error) job?.failed(Object.assign(new Error(error.message), error))
    else job?.rows(rows)
  })
  made.on('error', (error) => {
    console.error('[sqlite] the database thread ended:', error)
    gone(error)
  })
  made.on('exit', gone)
  return made
}

function ask(file: string, sql: string | null, args: Value[]): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    const id = ++next
    jobs.set(id, { rows: resolve, failed: reject })
    try {
      ;(thread ??= start()).postMessage({ id, file, sql, args })
    } catch (error) {
      jobs.delete(id)
      reject(new NoThread('The database thread could not be asked', { cause: error }))
    }
  })
}

// Reads from a database file in WAL mode, on the second thread.
export function readAside(file: string, sql: string, args: Value[] = []): Promise<Row[]> {
  if (closed.has(file)) return Promise.reject(new NoThread('The database is closing'))
  used.add(file)
  return ask(file, sql, args)
}

export function openAside(file: string) {
  closed.delete(file)
}

// Before a file's own connection closes: the last one to close folds the log into the file.
export async function closeAside(file: string) {
  closed.add(file)
  if (used.delete(file)) await ask(file, null, []).catch(() => {})
}
