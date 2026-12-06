// The secrets vault: a person stores a password or key once, and their agents use it by name
// without the value ever appearing in a chat, a transcript, a log or Discord.
//
// Values are encrypted on the hub (AES-256-GCM, a key in vault-key beside the hub's other keys),
// so a copy of the database alone reveals nothing. Whoever controls the hub machine itself can
// still read them; that is what a later end-to-end level is for. Seeing or changing a value needs
// a fresh passkey (or the app's Face ID / Touch ID / Windows Hello key). Each secret lists the
// machines whose agents may use it, and every use is recorded, never the value.
//
// Agents: POST /hub/secrets/use {name, thread} with the machine's bot token returns the value to
// the machine's Kimaki, which puts it in a command's environment and masks it in what it prints.

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import { match, readJson } from './http.ts'
import { SECRET_PATTERNS } from './discord/local.ts'

// Where a message's text looks like it holds a key or password: the same high-confidence kinds the
// rotate list uses. Positions only; the sender has the text.
export function secretSpans(text: string): Array<{ kind: string; start: number; end: number }> {
  const found: Array<{ kind: string; start: number; end: number }> = []
  for (const [kind, re] of Object.entries(SECRET_PATTERNS)) for (const m of text.matchAll(re)) found.push({ kind, start: m.index, end: m.index + m[0].length })
  // KEY=ghp_... is one secret, not two: keep the widest.
  return found.filter((f) => !found.some((o) => o !== f && o.start <= f.start && o.end >= f.end && o.end - o.start > f.end - f.start)).sort((a, b) => a.start - b.start)
}

// A message from the app that looks like it holds a secret is held back before it reaches any agent
// or Discord: the app offers to move it into the vault, or to send it anyway (secret_ok).
export class SecretRefused extends HttpError {
  constructor(readonly spans: Array<{ kind: string; start: number; end: number }>) {
    super(409, 'This message looks like it holds a key or password. Move it to the vault in Settings, Secrets, and write its name instead, or send it anyway.')
  }
}

export function checkForSecrets(body: Record<string, unknown>) {
  if (body['secret_ok'] === true || typeof body['content'] !== 'string') return
  const spans = secretSpans(body['content'])
  if (spans.length) throw new SecretRefused(spans)
}

// An environment variable's name, as agents write it.
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const STEP_UP_MS = 5 * 60_000

export type SecretInfo = {
  name: string
  machines: string[]
  created_at: number
  updated_at: number
  last_used: { at: number; machine: string; thread: string } | null
}

type Confirming = { purpose: string; deviceId: string; at: number; challenge?: string }

export class Vault {
  private key: Buffer | null = null
  private challenges = new Map<string, Confirming>()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async start() {
    await this.db.execute(`CREATE TABLE IF NOT EXISTS vault_secrets (
      owner TEXT NOT NULL, name TEXT NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL,
      machines TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner, name)
    )`)
    await this.db.execute(`CREATE TABLE IF NOT EXISTS vault_uses (
      owner TEXT NOT NULL, name TEXT NOT NULL, machine TEXT NOT NULL, thread TEXT NOT NULL, at INTEGER NOT NULL
    )`)
    await this.db.execute('CREATE INDEX IF NOT EXISTS vault_uses_by_secret ON vault_uses (owner, name, at)')
  }

  // Made on first use, 0600, never in the database.
  private vaultKey() {
    if (this.key) return this.key
    const file = this.hub.options.paths.vaultKey
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
    const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex')
    if (key.length !== 32) throw new Error(`${file} is not a vault key`)
    return (this.key = key)
  }

  // The owner and name are bound to the ciphertext: a value cannot be moved to another row.
  private seal(owner: string, name: string, value: string) {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.vaultKey(), iv)
    cipher.setAAD(Buffer.from(`${owner}\0${name}`))
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return { iv, tag: cipher.getAuthTag(), data }
  }

  private open(owner: string, name: string, row: Record<string, unknown>) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.vaultKey(), Buffer.from(row['iv'] as Uint8Array))
    decipher.setAAD(Buffer.from(`${owner}\0${name}`))
    decipher.setAuthTag(Buffer.from(row['tag'] as Uint8Array))
    return Buffer.concat([decipher.update(Buffer.from(row['data'] as Uint8Array)), decipher.final()]).toString('utf8')
  }

  private async row(owner: string, name: string) {
    const [row] = (await this.db.execute({ sql: 'SELECT * FROM vault_secrets WHERE owner = ? AND name = ?', args: [owner, name] })).rows
    if (!row) throw new HttpError(404, `No secret named ${name}`)
    return row as unknown as Record<string, unknown>
  }

  async list(owner: string): Promise<SecretInfo[]> {
    const rows = (await this.db.execute({ sql: 'SELECT name, machines, created_at, updated_at FROM vault_secrets WHERE owner = ? ORDER BY name', args: [owner] })).rows
    const out: SecretInfo[] = []
    for (const r of rows) {
      const name = String(r['name'])
      const [last] = (await this.db.execute({ sql: 'SELECT machine, thread, at FROM vault_uses WHERE owner = ? AND name = ? ORDER BY at DESC LIMIT 1', args: [owner, name] })).rows
      out.push({
        name,
        machines: JSON.parse(String(r['machines'])) as string[],
        created_at: Number(r['created_at']),
        updated_at: Number(r['updated_at']),
        last_used: last ? { at: Number(last['at']), machine: String(last['machine']), thread: String(last['thread']) } : null,
      })
    }
    return out
  }

  // Every value of the hub's vault, longest first: what the hub masks wherever text passes through it.
  async values(): Promise<Array<{ name: string; value: string }>> {
    const rows = (await this.db.execute('SELECT * FROM vault_secrets')).rows as unknown as Array<Record<string, unknown>>
    return rows.map((r) => ({ name: String(r['name']), value: this.open(String(r['owner']), String(r['name']), r) })).sort((a, b) => b.value.length - a.value.length)
  }

  private async machinesOf(v: Viewer, raw: unknown): Promise<string[]> {
    if (raw === undefined) return []
    if (!Array.isArray(raw) || raw.some((m) => typeof m !== 'string')) throw new HttpError(400, 'machines must be a list of machine names')
    const visible = await this.hub.visibleMachines(v.userId)
    const machines = [...new Set((raw as string[]).map((m) => m.toLowerCase()))]
    const unknown = machines.filter((m) => !visible.has(m))
    if (unknown.length) throw new HttpError(400, `Unknown machine: ${unknown.join(', ')}`)
    return machines.sort()
  }

  async add(v: Viewer, body: Record<string, unknown>) {
    const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
    if (!NAME.test(name)) throw new HttpError(400, 'A secret name is capital letters, digits and _, starting with a letter (like GITHUB_TOKEN)')
    const value = typeof body['value'] === 'string' ? body['value'] : ''
    if (!value) throw new HttpError(400, 'value is required')
    const machines = await this.machinesOf(v, body['machines'])
    const { iv, tag, data } = this.seal(v.userId, name, value)
    const now = Date.now()
    const added = await this.db.execute({
      sql: 'INSERT OR IGNORE INTO vault_secrets (owner, name, iv, tag, data, machines, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      args: [v.userId, name, iv, tag, data, JSON.stringify(machines), now, now],
    })
    if (!added.rowsAffected) throw new HttpError(409, `You already have a secret named ${name}`)
    return (await this.list(v.userId)).find((s) => s.name === name)!
  }

  async remove(v: Viewer, name: string) {
    await this.row(v.userId, name)
    await this.db.execute({ sql: 'DELETE FROM vault_secrets WHERE owner = ? AND name = ?', args: [v.userId, name] })
    await this.db.execute({ sql: 'DELETE FROM vault_uses WHERE owner = ? AND name = ?', args: [v.userId, name] })
    return { removed: name }
  }

  async uses(owner: string, name: string) {
    await this.row(owner, name)
    const rows = (await this.db.execute({ sql: 'SELECT machine, thread, at FROM vault_uses WHERE owner = ? AND name = ? ORDER BY at DESC LIMIT 200', args: [owner, name] })).rows
    return { uses: rows.map((r) => ({ machine: String(r['machine']), thread: String(r['thread']), at: Number(r['at']) })) }
  }

  // --- a fresh passkey, for seeing or changing one secret

  private async confirmOptions(v: Viewer, purpose: string, origin: string | null) {
    if (v.device.kind === 'app') {
      const challenge = crypto.randomBytes(32).toString('base64url')
      const challengeId = crypto.randomBytes(16).toString('base64url')
      this.challenges.set(challengeId, { purpose, deviceId: v.device.id, at: Date.now(), challenge })
      return { challengeId, challenge, purpose }
    }
    if (!origin) throw new HttpError(400, 'Confirm from the app or a browser')
    const options = await this.hub.auth.loginOptions(origin)
    this.challenges.set(options.challengeId, { purpose, deviceId: v.device.id, at: Date.now() })
    return options
  }

  private async confirmed(v: Viewer, purpose: string, body: Record<string, unknown>, origin: string | null) {
    const id = typeof body['challengeId'] === 'string' ? body['challengeId'] : ''
    const confirming = this.challenges.get(id)
    this.challenges.delete(id)
    for (const [key, c] of this.challenges) if (Date.now() - c.at > STEP_UP_MS) this.challenges.delete(key)
    if (!confirming || confirming.purpose !== purpose || confirming.deviceId !== v.device.id || Date.now() - confirming.at > STEP_UP_MS) throw new HttpError(400, 'Confirm with your passkey again')
    if (v.device.kind === 'app') {
      if (!confirming.challenge) throw new HttpError(400, 'Confirm on this device again')
      return this.hub.auth.verifyAppApproval(v.device.id, confirming.challenge, purpose, body)
    }
    if (!origin) throw new HttpError(400, 'Confirm from the app or a browser')
    const { device } = await this.hub.auth.login(origin, body, { stepUp: true })
    if (device.id !== v.device.id) throw new HttpError(403, 'Use the passkey of this device')
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    if (!pathname.startsWith('/client/secrets')) return undefined
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    if (pathname === '/client/secrets' && method === 'GET') return { secrets: await this.list(v.userId) }
    if (pathname === '/client/secrets' && method === 'POST') return this.add(v, await readJson(req))
    if ((params = match('/client/secrets/:name/confirm', pathname)) && method === 'POST') {
      const body = await readJson(req)
      const action = body['action'] === 'change' ? 'change' : 'reveal'
      await this.row(v.userId, params['name']!)
      return this.confirmOptions(v, `vault-${action}:${params['name']}`, origin)
    }
    if ((params = match('/client/secrets/:name/reveal', pathname)) && method === 'POST') {
      const name = params['name']!
      await this.confirmed(v, `vault-reveal:${name}`, await readJson(req), origin)
      return { name, value: this.open(v.userId, name, await this.row(v.userId, name)) }
    }
    if ((params = match('/client/secrets/:name', pathname)) && method === 'PUT') {
      const name = params['name']!
      const body = await readJson(req)
      await this.confirmed(v, `vault-change:${name}`, body, origin)
      const row = await this.row(v.userId, name)
      const machines = body['machines'] === undefined ? (JSON.parse(String(row['machines'])) as string[]) : await this.machinesOf(v, body['machines'])
      const value = typeof body['value'] === 'string' && body['value'] ? body['value'] : null
      const sealed = value === null ? null : this.seal(v.userId, name, value)
      await this.db.execute({
        sql: 'UPDATE vault_secrets SET iv = ?, tag = ?, data = ?, machines = ?, updated_at = ? WHERE owner = ? AND name = ?',
        args: [sealed?.iv ?? row['iv'], sealed?.tag ?? row['tag'], sealed?.data ?? row['data'], JSON.stringify(machines), Date.now(), v.userId, name] as never[],
      })
      return (await this.list(v.userId)).find((s) => s.name === name)!
    }
    if ((params = match('/client/secrets/:name', pathname)) && method === 'DELETE') return this.remove(v, params['name']!)
    if ((params = match('/client/secrets/:name/uses', pathname)) && method === 'GET') return this.uses(v.userId, params['name']!)
    throw new HttpError(404, 'Not found')
  }

  // --- agents, with their machine's bot token

  // The secrets a thread's agent on this machine may use: names only.
  private async usable(machine: string, thread: string) {
    const rows = (await this.db.execute('SELECT owner, name, machines FROM vault_secrets')).rows
    const out: Array<{ owner: string; name: string }> = []
    for (const r of rows) {
      if (!(JSON.parse(String(r['machines'])) as string[]).includes(machine.toLowerCase())) continue
      const owner = String(r['owner'])
      if (!this.hub.access.isHubOwner(owner) && !(await this.hub.access.visibleChannels(owner)).has(thread)) continue
      out.push({ owner, name: String(r['name']) })
    }
    return out
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const method = req.method ?? 'GET'
    if (pathname === '/hub/secrets' && method === 'GET') {
      const thread = new URL(req.url ?? '/', 'http://x').searchParams.get('thread') ?? ''
      if (!thread) throw new HttpError(400, 'thread is required')
      return { names: [...new Set((await this.usable(machine, thread)).map((s) => s.name))].sort() }
    }
    if (pathname === '/hub/secrets/use' && method === 'POST') {
      const body = await readJson(req)
      const name = typeof body['name'] === 'string' ? body['name'] : ''
      const thread = typeof body['thread'] === 'string' ? body['thread'] : ''
      if (!thread) throw new HttpError(400, 'thread is required: the thread the agent works in')
      const found = (await this.usable(machine, thread)).filter((s) => s.name === name)
      if (found.length === 0) throw new HttpError(404, `No secret named ${name} for this machine in this thread. Ask the person to add it in Settings, Secrets, and allow this machine.`)
      if (found.length > 1) throw new HttpError(409, `More than one person here has a secret named ${name}`)
      const { owner } = found[0]!
      await this.db.execute({ sql: 'INSERT INTO vault_uses (owner, name, machine, thread, at) VALUES (?, ?, ?, ?, ?)', args: [owner, name, machine.toLowerCase(), thread, Date.now()] })
      return { name, value: this.open(owner, name, await this.row(owner, name)) }
    }
    throw new HttpError(404, 'Not found')
  }
}
