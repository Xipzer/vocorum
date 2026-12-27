// What the Discord tools need on this machine: the Discord bot token (never
// printed or written), the running hub's admin routes, read-only access to the
// hub's databases for verification, and job state under ~/.vocorum.

import fs from 'node:fs'
import os from 'node:os'
import { Readable } from 'node:stream'
import path from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { openSqlite } from '../sqlite.ts'
import { HttpError } from '../auth.ts'
import { REHEARSAL_REFUSES, rehearsal } from '../rehearsal.ts'
import { outsideWriter } from '../switch-fence.ts'
import { readSecret, type HubConfig, type HubPaths } from '../config.ts'
import { writeWhole } from '../whole-file.ts'

export type TokenSource = { tokenFile?: string; kimaki?: boolean | string; stateDir?: string }

/** `api` and `servers`: only for Kimaki's shared bot, which its makers' proxy speaks for, in the servers this person put it into. */
export type DiscordLogin = { token: string; api?: string; servers?: string[] }

/** How the Kimaki of this folder talks to Discord. Null: it has no login for Discord (one for a hub is none). */
export async function kimakiLogin(dir = path.join(os.homedir(), '.kimaki')): Promise<DiscordLogin | null> {
  const file = path.join(dir, 'kimaki.db')
  if (!fs.existsSync(file)) return null
  const db = createClient({ url: `file:${file}` })
  try {
    const row = (await db.execute("SELECT * FROM bot_tokens ORDER BY (bot_mode = 'self_hosted') DESC, last_used_at DESC LIMIT 1")).rows[0]
    const text = (name: string) => (typeof row?.[name] === 'string' ? (row[name] as string) : '')
    if (text('bot_mode') !== 'gateway') return text('token') ? { token: text('token') } : null
    const proxy = text('proxy_url') || 'https://discord-gateway.kimaki.dev'
    if (!SHARED.test(proxy)) return null
    const servers = (await db.execute('SELECT DISTINCT guild_id FROM channel_directories WHERE guild_id IS NOT NULL')).rows.map((r) => String(r['guild_id']))
    return { token: text('client_id') ? `${text('client_id')}:${text('client_secret')}` : text('token'), api: `${proxy.replace(/^ws/, 'http').replace(/\/$/, '')}/api/v10`, servers }
  } finally {
    db.close()
  }
}
const SHARED = /^(https|wss):\/\/(([a-z0-9-]+\.)*kimaki\.dev|kimaki-gateway-production\.fly\.dev)\/?$/

// Order: --token-file, DISCORD_BOT_TOKEN, --kimaki (this machine's Kimaki bot).
export async function discordLogin(source: TokenSource): Promise<DiscordLogin> {
  if (source.tokenFile) {
    // The hub's own secrets (admin token, bot env files, keys) live there: never sent anywhere as a Discord token.
    if (source.stateDir) {
      const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p))
      const rel = path.relative(real(source.stateDir), real(source.tokenFile))
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error(`${source.tokenFile} is inside the hub's folder, where its own secrets are. Keep the Discord token somewhere else.`)
    }
    const mode = fs.statSync(source.tokenFile).mode & 0o077
    if (mode) console.error(`Warning: ${source.tokenFile} is readable by other users. Run: chmod 600 ${source.tokenFile}`)
    return { token: fs.readFileSync(source.tokenFile, 'utf8').trim() }
  }
  if (process.env['DISCORD_BOT_TOKEN']) return { token: process.env['DISCORD_BOT_TOKEN'].trim() }
  if (source.kimaki) {
    const dir = typeof source.kimaki === 'string' ? source.kimaki : path.join(os.homedir(), '.kimaki')
    if (!fs.existsSync(path.join(dir, 'kimaki.db'))) throw new Error(`No Kimaki database at ${path.join(dir, 'kimaki.db')}`)
    const login = await kimakiLogin(dir)
    if (!login) throw new Error('Kimaki has no saved login for Discord')
    return login
  }
  throw new Error('No Discord bot token. Pass --token-file <file> (mode 0600), set DISCORD_BOT_TOKEN, or --kimaki to use this machine\'s Kimaki bot.')
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The running hub's /admin routes (loopback, admin token). Retries while the hub restarts:
// everything the tools send is an upsert.
// The hub took the request and said no, with its status.
export class HubRefused extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

export class HubAdmin {
  private readonly token: string
  constructor(
    private readonly config: HubConfig,
    paths: HubPaths,
  ) {
    this.token = readSecret(paths.adminToken)
  }

  get base() {
    return `http://127.0.0.1:${this.config.port}`
  }

  // `file`: a file on disk sent as the raw body, read afresh on each try (any size, never whole in memory). `type`: what it came as.
  async call<T = Record<string, unknown>>(method: string, route: string, body?: unknown, { raw = false, tries = 60, file, type }: { raw?: boolean; tries?: number; file?: string; type?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}` }
    if (body !== undefined || file) headers['content-type'] = raw || file ? 'application/octet-stream' : 'application/json'
    if (type) headers['x-file-type'] = type
    for (let attempt = 0; attempt < tries; attempt++) {
      let response: Response
      try {
        const sent = file ? { body: Readable.toWeb(fs.createReadStream(file)) as unknown as RequestInit['body'], duplex: 'half' as const, headers: { ...headers, 'content-length': String((await fs.promises.stat(file)).size) } } : { body: body === undefined ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body), headers }
        response = await fetch(`${this.base}${route}`, { method, ...sent, signal: AbortSignal.timeout(300_000) })
      } catch {
        await sleep(5000)
        continue
      }
      const json = (await response.json().catch(() => ({}))) as T & { error?: string }
      if (!response.ok) throw new HubRefused(`hub ${method} ${route} answered ${response.status}: ${json.error ?? ''}`, response.status)
      return json
    }
    throw new Error('The hub is not answering. Start it (vocorum restart) and run this again; it resumes.')
  }

  // How long a cheap request takes, in ms (Infinity when it does not answer).
  async latency(): Promise<number> {
    const started = performance.now()
    try {
      await fetch(`${this.base}/admin/none`, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(10_000) })
      return performance.now() - started
    } catch {
      return Infinity
    }
  }

  // Back-pressure: never let a long job make the hub slow for people using it.
  async yieldToHub() {
    for (let i = 0; i < 60; i++) {
      const ms = await this.latency()
      if (ms < 250) return
      await sleep(Math.min(10_000, 500 * (i + 1)))
    }
  }
}

export function openTwin(paths: HubPaths) {
  return outsideDb(paths, paths.twinDb)
}

// A database of the hub for a vocorum command other than the hub (switch-fence.ts outsideWriter).
function outsideDb(paths: HubPaths, file: string) {
  const release = outsideWriter(paths)
  try {
    const db = openSqlite(file)
    const close = db.close.bind(db)
    db.close = () => {
      try {
        close()
      } finally {
        release()
      }
    }
    return db
  } catch (error) {
    release()
    throw error
  }
}

// hub.db and twin.db go through the same SQLite as the running hub
// (node:sqlite): two SQLite libraries on one file in one process can corrupt it.
export function openHubDb(paths: HubPaths) {
  return outsideDb(paths, paths.hubDb)
}

export function jobDir(paths: HubPaths, name: 'import' | 'purge') {
  const dir = path.join(paths.root, name)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function writeJson(file: string, value: unknown) {
  writeWhole(file, `${JSON.stringify(value, null, 1)}\n`)
}

import { secretsOf } from '../secret-patterns.ts'
export { NAMED_SECRET, SECRET_NAME, SECRET_PATTERNS } from '../secret-patterns.ts'

export const mask = (value: string) => (value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : '(short)')

type Text = { content?: string; embeds?: unknown[]; components?: unknown[] }
export function messageText(m: Text): string {
  const parts = [m.content ?? '']
  for (const e of (m.embeds ?? []) as Array<{ title?: string; description?: string; fields?: Array<{ name?: string; value?: string }> }>) {
    parts.push(e.title ?? '', e.description ?? '', ...(e.fields ?? []).map((f) => `${f.name ?? ''} ${f.value ?? ''}`))
  }
  const walk = (cs: unknown[] | undefined) => {
    for (const c of (cs ?? []) as Array<{ content?: string; label?: string; components?: unknown[] }>) {
      if (c.content) parts.push(c.content)
      if (c.label) parts.push(c.label)
      walk(c.components)
    }
  }
  walk(m.components)
  return parts.join('\n')
}

export function findSecrets(m: Text): Array<{ kind: string; value: string }> {
  const found = secretsOf(messageText(m)).map(({ kind, value }) => ({ kind, value }))
  // KEY=ghp_... is one secret, not two: keep the most specific match.
  return found.filter((f) => !found.some((o) => o !== f && o.value.length < f.value.length && f.value.includes(o.value)))
}

// What git, pnpm and an import may need of the shell they were asked in.
// By name alone: a proxy's address can hold a password, and a command line is for all to read.
const REACH = ['VOCORUM_DISCORD_API', 'SSH_AUTH_SOCK', 'GIT_SSH_COMMAND', ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((name) => [name, name.toLowerCase()])]

// Runs this same command again as its own service, so it survives the agent's
// shell and machine restarts. systemd-run where there is systemd, else a
// detached process with its output in a log file.
// unit: false keeps it a plain detached process. A job that starts the hub's own background
// process must be one: systemd ends everything a transient unit started when the job exits.
export async function detach(paths: HubPaths, name: string, argv: string[], { cli = path.resolve(import.meta.dirname, '../../bin/vocorum.js'), unit: ownUnit = true }: { cli?: string; unit?: boolean } = {}): Promise<string> {
  if (rehearsal()) throw new HttpError(409, REHEARSAL_REFUSES)
  const { spawn, spawnSync } = await import('node:child_process')
  const log = path.join(paths.root, `${name}.log`)
  const node = process.execPath
  const args = [cli, ...argv.filter((a) => a !== '--detach')]
  const unit = `vocorum-${name}-${Date.now().toString(36)}`
  const hasSystemd = ownUnit && process.platform === 'linux' && (spawnSync('systemctl', ['--user', 'is-system-running'], { encoding: 'utf8' }).stdout ?? '').trim() !== ''
  if (hasSystemd) {
    const result = spawnSync('systemd-run', ['--user', `--unit=${unit}`, '--collect', `--setenv=VOCORUM_DIR=${paths.root}`, `--setenv=PATH=${process.env['PATH'] ?? ''}`, ...REACH.filter((name) => process.env[name]).map((name) => `--setenv=${name}`), '-p', `StandardOutput=append:${log}`, '-p', `StandardError=append:${log}`, node, ...args], { encoding: 'utf8', env: process.env })
    if (result.status === 0) {
      recordJob(paths, { name, unit, pid: null, log, started: new Date().toISOString() })
      return `Running as ${unit}. Follow it with: vocorum discord status (log: ${log})`
    }
  }
  const env = { ...process.env, VOCORUM_DIR: paths.root }
  let pid: number | null
  if (process.platform === 'win32') pid = await startApart(node, args, log, env)
  else {
    const out = fs.openSync(log, 'a', 0o600)
    const child = spawn(node, args, { detached: true, stdio: ['ignore', out, out], env })
    child.unref()
    pid = child.pid ?? null
  }
  recordJob(paths, { name, unit: null, pid, log, started: new Date().toISOString() })
  return `Running in the background (pid ${pid}). Follow it with: vocorum discord status (log: ${log})`
}

// Windows ends the hub with everything it started, and a detached process still counts as its child: an update from the
// app ended together with the hub it was to start again. One whose parent has gone does not.
const APART = `const [log, file, ...args] = process.argv.slice(1), out = require('fs').openSync(log, 'a')
const child = require('child_process').spawn(file, args, { detached: true, windowsHide: true, stdio: ['ignore', out, out] })
child.on('error', (error) => { console.error(error.message); process.exit(1) })
child.on('spawn', () => { child.unref(); console.log(child.pid) })`
export async function startApart(file: string, args: string[], log: string, env: NodeJS.ProcessEnv = process.env, cwd?: string): Promise<number> {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  return Number((await promisify(execFile)(process.execPath, ['-e', APART, log, file, ...args], { env, cwd, windowsHide: true, timeout: 30_000 })).stdout)
}

export type Job = { name: string; unit: string | null; pid: number | null; log: string; started: string }

function recordJob(paths: HubPaths, job: Job) {
  const file = path.join(paths.root, 'jobs.json')
  writeJson(file, [...readJson<Job[]>(file, []).filter((j) => j.name !== job.name), job])
}

// Background jobs and whether they still run; a stopped one shows its last log line.
export async function jobs(paths: HubPaths): Promise<Array<Job & { running: boolean; last: string }>> {
  const { spawnSync } = await import('node:child_process')
  return readJson<Job[]>(path.join(paths.root, 'jobs.json'), []).map((job) => {
    let running = false
    if (job.unit) running = spawnSync('systemctl', ['--user', 'is-active', job.unit], { encoding: 'utf8' }).stdout.trim() === 'active'
    else if (job.pid) {
      try {
        process.kill(job.pid, 0)
        running = true
      } catch {}
    }
    const lines = fs.existsSync(job.log) ? fs.readFileSync(job.log, 'utf8').trim().split('\n') : []
    return { ...job, running, last: lines.at(-1) ?? '' }
  })
}
