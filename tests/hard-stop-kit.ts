// The hub ends without a word after any one of its writes, and starts again. What it had answered is there; what it had not is
// asked again as the app does, and then all is as if nothing had happened: the same rows in both databases as after the same
// thing done once in peace. So nothing is lost, nothing stands there twice, and nothing half made stays.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Hub } from '../src/hub.ts'
import { pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const DIST = process.env['HARD_DIST'] ?? path.resolve(import.meta.dirname, '../dist/hub.mjs'), HOOK = path.resolve(import.meta.dirname, 'hard-stop-hook.mjs')
export const built = fs.existsSync(DIST)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
type Json = Record<string, any>

export type World = { root: string; home: string; owner: TestDevice; bot: string; ids: Json; known: Set<string> }
export type Ask = (method: string, path: string, json?: unknown, headers?: Record<string, string>) => Promise<any>
/** `again`: what the app does after an answer that was lost. `same`: asks the same again. `once`: it says that it failed, and the
 *  person presses again only where it was not done. `run`: what one time through it keeps for itself.
 *  `stays`: rows nobody meets that may lie there of a time cut short. */
export type Deed = { name: string; do: (ask: Ask, w: World, run: Json) => Promise<unknown>; again: 'same' | 'once'; settle?: number; stays?: RegExp }

export async function world(fill: (ask: Ask, hub: Hub, w: World) => Promise<Json>): Promise<World> {
  const t = await startTestHub(), hub = t.hub
  const owner = await pairedDevice(hub), minted = await hub.store.addBot('laptop')
  await hub.reload()
  const w: World = { root: t.paths.root, home: t.config.guildId, owner, bot: `${minted.clientId}:${minted.secret}`, ids: {}, known: new Set() }
  w.ids = await fill(asker(() => owner), hub, w)
  await pause(1500)
  await hub.stop()
  fs.writeFileSync(path.join(w.root, 'config.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(w.root, 'config.json'), 'utf8')), port: 0 }))
  for (const row of Object.values(rows(w.root)).flat()) for (const [id] of row.matchAll(/\d{15,20}/g)) w.known.add(id)
  return w
}
const asker = (device: () => TestDevice): Ask => async (method, at, json, headers) => {
  // An agent, or the computer itself: not by way of a person's browser.
  const from = headers?.['authorization'] ? { fetch: (at: string, { json, ...init }: any) => fetch(`${device().origin}${at}`, { ...init, headers: { ...init.headers, ...(json !== undefined && { 'content-type': 'application/json' }) }, ...(json !== undefined && { body: JSON.stringify(json) }) }) } : device()
  const res = await from.fetch(at, { method, ...(json instanceof Uint8Array ? { body: Buffer.from(json) } : json !== undefined && { json }), ...(headers && { headers }) })
  const text = await res.text()
  if (!res.ok) throw Object.assign(new Error(`${method} ${at} -> ${res.status} ${text.slice(0, 200)}`), { status: res.status, body: text })
  return text ? JSON.parse(text) : undefined
}

type Running = { child: ChildProcess; ask: Ask; said: () => string; over: Promise<unknown>; device: TestDevice; run: Json }
export async function start(w: World, dir: string, env: Record<string, string> = {}): Promise<Running> {
  const child = spawn(process.execPath, ['--import', HOOK, DIST, 'start'], { cwd: dir, env: { ...process.env, NODE_PATH: undefined, VOCORUM_DIR: dir, VOCORUM_KIMAKI_DIRS: dir, VOCORUM_SYSTEMCTL: '/bin/false', VOCORUM_JOURNALCTL: '/bin/false', VOCORUM_PREVIEW_FETCH: 'off', ...env }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  const over = new Promise((resolve) => child.once('exit', resolve))
  let said = ''
  for (const out of [child.stdout!, child.stderr!]) out.setEncoding('utf8').on('data', (text) => (said += text))
  const url = await waitFor(() => {
    if (child.exitCode !== null || child.signalCode) throw new Error(`the hub ended at its start:\n${said}`)
    return /listening on (http:\S+)/.exec(said)?.[1]
  }, { timeout: 90_000 })
  // What the search had not written as it ended is written at its start.
  await waitFor(() => { const db = new DatabaseSync(path.join(dir, 'twin.db'), { readOnly: true }); try { return !db.prepare('SELECT 1 FROM hub_search_waits').get() } finally { db.close() } }, { timeout: 30_000 })
  const device = Object.assign(new TestDevice({ localUrl: url, port: Number(new URL(url).port) } as Hub), { cookie: w.owner.cookie, authenticator: w.owner.authenticator })
  const run = { origin: device.origin }
  return { child, over, said: () => said, device, run, ask: asker(() => device) }
}
export const tell = (child: ChildProcess, what: object) => new Promise<any>((resolve) => { child.once('message', resolve); child.send(what) })
export const end = async (r: Running) => { r.child.kill('SIGKILL'); await r.over }

// What a hub keeps for itself: who is signed in, the search's own files, and receipts it takes over from the other database anyway (message_nonces).
const IDLE = /^(sessions|telemetry.*|messages?_fts.*|.*_fts.*|sqlite_.*|_prisma.*|perf.*|receipts_taken|message_nonces|search_.*|file_index.*|fts_.*)$/i
export function rows(dir: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const name of ['twin.db', 'hub.db']) {
    const db = new DatabaseSync(path.join(dir, name), { readOnly: true })
    try {
      for (const { name: table } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as Array<{ name: string }>) {
        if (IDLE.test(table)) continue
        const all = db.prepare(`SELECT * FROM "${table}"`)
        all.setReadBigInts(true)
        out[`${name.slice(0, -3)}.${table}`] = (all.all() as Json[]).map((row) => JSON.stringify(row, (_, value) => (typeof value === 'bigint' ? String(value) : value instanceof Uint8Array ? '(bytes)' : value)))
      }
    } finally { db.close() }
  }
  return out
}
export function plain(w: World, dir: string) {
  const files = (fs.readdirSync(path.join(dir, 'attachments'), { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, 'attachments', f)).isFile()).map((f) => `file ${f}`)
  const all = rows(dir)
  all['files'] = files
  return Object.fromEntries(Object.entries(all).map(([table, list]) => [table, list.map((row) => row
    .replace(/(?<![0-9a-f])\d{15,20}(?![0-9a-f])/g, (id) => (w.known.has(id) ? id : 'ID'))
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+(Z|\+00:00)/g, 'T').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'U').replace(/[0-9a-f]{16,}/g, 'H').replace(/(?<![\d.])1[789]\d{11}(\.\d+)?(?!\d)/g, 'T').replace(/(?<![\d.])1[789]\d{8}(?!\d)/g, 'T')
    .replace(/("counter":)"\d+"/g, '$1C').replace(/127\.0\.0\.1:\d+/g, 'HERE').replace(/[A-Za-z0-9_-]{20,}(?=")/g, 'R')).sort()]))
}
export type Rows = ReturnType<typeof plain>
/** The rows that only one of them has. */
export function differ(a: Rows, b: Rows): string[] {
  const only = (x: string[], y: string[]) => { const left = [...y]; return x.filter((row) => { const i = left.indexOf(row); if (i >= 0) left.splice(i, 1); return i < 0 }) }
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((table) => [...only(a[table] ?? [], b[table] ?? []).map((row) => `- ${table} ${row}`), ...only(b[table] ?? [], a[table] ?? []).map((row) => `+ ${table} ${row}`)])
}

export async function copy(w: World) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-stop-'))
  fs.cpSync(w.root, dir, { recursive: true, preserveTimestamps: true })
  return dir
}

/** In peace: its writes in their order, and the rows before and after. */
export async function peace(w: World, deed: Deed) {
  const dir = await copy(w), hub = await start(w, dir), run: Json = { dir }
  try {
    await pause(700)
    const before = plain(w, dir)
    await tell(hub.child, { arm: 0 })
    const answer = await deed.do(hub.ask, w, Object.assign(run, hub.run))
    await pause(deed.settle ?? 700)
    const { steps } = await tell(hub.child, { report: true }) as { steps: string[] }
    await end(hub)
    // Started again too: a start of its own changes a row here and there.
    const next = await start(w, dir)
    await pause(deed.settle ?? 700)
    await end(next)
    return { steps, before, after: plain(w, dir), answer }
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
}
export type Peace = Awaited<ReturnType<typeof peace>>

/** The hub ends after the `at`th write. What is wrong afterwards, or nothing. */
export async function stopped(w: World, deed: Deed, was: Peace, at: number): Promise<string[]> {
  const dir = await copy(w), run: Json = { dir }
  let hub = await start(w, dir)
  const faults: string[] = []
  try {
    await pause(700)
    await tell(hub.child, { arm: at })
    const answered = await deed.do(hub.ask, w, Object.assign(run, hub.run)).then(() => true, (error: Error & { status?: number }) => { if (error.status) faults.push(`refused as it ended: ${error.message}`); return false })
    if (answered) await Promise.race([hub.over, pause(deed.settle ?? 700)])
    await end(hub)
    hub = await start(w, dir)
    if (!answered) {
      await pause(300)
      const without = (rows: string[]) => rows.filter((row) => !deed.stays?.test(row))
      const left = deed.again === 'once' ? without(differ(was.before, plain(w, dir))) : []
      const done = deed.again === 'once' && !without(differ(was.after, plain(w, dir))).length
      if (left.length && !done) faults.push(...left.map((row) => `half: ${row}`))
      if (!done) await deed.do(hub.ask, w, Object.assign(run, hub.run)).catch((error: Error) => faults.push(`asked again: ${error.message}`))
    }
    await pause(deed.settle ?? 700)
    await end(hub)
    hub = await start(w, dir)
    await pause(300)
    faults.push(...differ(was.after, plain(w, dir)).filter((row) => !deed.stays?.test(row)).map((row) => `${answered ? 'answered, then' : 'asked again, then'} ${row}`))
  } catch (error) { faults.push((error as Error).message) } finally {
    await end(hub)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
  return faults
}
