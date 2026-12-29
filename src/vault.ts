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
import { secretSpans } from './secret-patterns.ts'
import { keep } from './last-good.ts'
import { writeWhole } from './whole-file.ts'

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
export const SECRET_NAME_RULE = /^[A-Z][A-Z0-9_]{0,63}$/

export type SecretInfo = {
  name: string
  machines: string[]
  created_at: number
  updated_at: number
  last_used: { at: number; machine: string; thread: string } | null
}

export class Vault {
  private key: Buffer | null = null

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
    try { if (this.kept()) return } catch (error) { return console.error('[vault] its key cannot be read:', (error as Error).message) }
    if (!(await this.db.execute('SELECT 1 FROM vault_secrets LIMIT 1')).rows.length) return
    // Lost for good, with its copy (last-good.ts). Once: from here on there is a new one.
    this.vaultKey()
    console.error('[vault] its key is gone: the secrets that were saved cannot be read any more')
    await this.hub.notifications.tellOwner({ title: 'Your secrets are lost', body: 'The file with their key was damaged. Enter them again.', tag: 'vault', url: '/#/settings/secrets' }, () => true)
  }

  private kept(): Buffer | null {
    let text: string
    try {
      text = fs.readFileSync(this.hub.options.paths.vaultKey, 'utf8')
    } catch (error) {
      // There, and not to be read at this moment: another one in its place would end every secret.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return null
    }
    const key = Buffer.from(text.trim(), 'hex')
    return key.length === 32 ? key : null
  }

  // Made on first use, 0600, never in the database.
  private vaultKey() {
    if (this.key) return this.key
    const { paths } = this.hub.options
    if (!this.kept()) {
      writeWhole(paths.vaultKey, crypto.randomBytes(32).toString('hex'))
      keep(paths)
    }
    return (this.key = this.kept()!)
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
    try {
      return Buffer.concat([decipher.update(Buffer.from(row['data'] as Uint8Array)), decipher.final()]).toString('utf8')
    } catch {
      throw new HttpError(409, `${name} cannot be read any more: its key is lost. Enter it again.`)
    }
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

  // `had`: what the secret allows already. A machine that is gone may stay in its list or leave it, never come in.
  private async machinesOf(v: Viewer, raw: unknown, had: string[] = []): Promise<string[]> {
    if (raw === undefined) return []
    if (!Array.isArray(raw) || raw.some((m) => typeof m !== 'string')) throw new HttpError(400, 'machines must be a list of machine names')
    const visible = await this.hub.visibleMachines(v.userId)
    const machines = [...new Set((raw as string[]).map((m) => m.toLowerCase()))]
    const unknown = machines.filter((m) => !visible.has(m) && !had.includes(m))
    if (unknown.length) throw new HttpError(400, `Unknown machine: ${unknown.join(', ')}`)
    return machines.sort()
  }

  async add(v: Viewer, body: Record<string, unknown>) {
    const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
    const value = typeof body['value'] === 'string' ? body['value'] : ''
    if ((await this.addAll(v, [{ name, value }], body['machines'])).length) throw new HttpError(409, `You already have a secret named ${name}`)
    return (await this.list(v.userId)).find((s) => s.name === name)!
  }

  // All of them, with what else belongs to the same moment, or nothing: the names that are taken when there are any.
  async addAll(v: Viewer, rows: Array<{ name: string; value: string }>, machines: unknown, also: Array<{ sql: string; args: Array<string | number | null> }> = []): Promise<string[]> {
    for (const { name, value } of rows) {
      if (!SECRET_NAME_RULE.test(name)) throw new HttpError(400, 'A secret name is capital letters, digits and _, starting with a letter (like GITHUB_TOKEN)')
      if (!value) throw new HttpError(400, 'value is required')
    }
    const open = JSON.stringify(await this.machinesOf(v, machines)), now = Date.now()
    const taken = async () => {
      const own = new Set((await this.db.execute({ sql: 'SELECT name FROM vault_secrets WHERE owner = ?', args: [v.userId] })).rows.map((r) => String(r['name'])))
      return rows.flatMap((r) => (own.has(r.name) ? [r.name] : []))
    }
    const already = await taken()
    if (already.length) return already
    try {
      await this.db.batch([...rows.map(({ name, value }) => {
        const { iv, tag, data } = this.seal(v.userId, name, value)
        return { sql: 'INSERT INTO vault_secrets (owner, name, iv, tag, data, machines, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', args: [v.userId, name, iv, tag, data, open, now, now] }
      }), ...also], 'write')
    } catch (error) {
      // Saved from elsewhere in between.
      const late = await taken()
      if (late.length) return late
      throw error
    }
    return []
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

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer, origin: string | null): Promise<unknown | undefined> {
    if (!pathname.startsWith('/client/secrets')) return undefined
    const method = req.method ?? 'GET'
    let params: Record<string, string> | null
    if (pathname === '/client/secrets' && method === 'GET') return { secrets: await this.list(v.userId) }
    if (pathname === '/client/secrets' && method === 'POST') {
      const added = await this.add(v, await readJson(req))
      await this.hub.secretAsks.given(v.userId)
      return added
    }
    if ((params = match('/client/secrets/:name/confirm', pathname)) && method === 'POST') {
      const body = await readJson(req)
      const action = body['action'] === 'change' ? 'change' : 'reveal'
      await this.row(v.userId, params['name']!)
      return this.hub.stepUp.options(v, `vault-${action}:${params['name']}`, origin)
    }
    if ((params = match('/client/secrets/:name/reveal', pathname)) && method === 'POST') {
      const name = params['name']!
      await this.hub.stepUp.confirmed(v, `vault-reveal:${name}`, await readJson(req), origin)
      return { name, value: this.open(v.userId, name, await this.row(v.userId, name)) }
    }
    if ((params = match('/client/secrets/:name', pathname)) && method === 'PUT') {
      const name = params['name']!
      const body = await readJson(req)
      await this.hub.stepUp.confirmed(v, `vault-change:${name}`, body, origin)
      const row = await this.row(v.userId, name)
      const had = JSON.parse(String(row['machines'])) as string[]
      const machines = body['machines'] === undefined ? had : await this.machinesOf(v, body['machines'], had)
      const value = typeof body['value'] === 'string' && body['value'] ? body['value'] : null
      const sealed = value === null ? null : this.seal(v.userId, name, value)
      // `updated_at` is its value's: one opened to another machine is not a new one (secret-asks.ts, `fresh`).
      await this.db.execute({
        sql: 'UPDATE vault_secrets SET iv = ?, tag = ?, data = ?, machines = ?, updated_at = ? WHERE owner = ? AND name = ?',
        args: [sealed?.iv ?? row['iv'], sealed?.tag ?? row['tag'], sealed?.data ?? row['data'], JSON.stringify(machines), sealed ? Date.now() : row['updated_at'], v.userId, name] as never[],
      })
      await this.hub.secretAsks.given(v.userId)
      return (await this.list(v.userId)).find((s) => s.name === name)!
    }
    if ((params = match('/client/secrets/:name', pathname)) && method === 'DELETE') return this.remove(v, params['name']!)
    if ((params = match('/client/secrets/:name/uses', pathname)) && method === 'GET') return this.uses(v.userId, params['name']!)
    throw new HttpError(404, 'Not found')
  }

  // --- agents, with their machine's bot token

  // The secrets a thread's agent on this machine may use: names only.
  private async usable(machine: string, thread: string, since = 0) {
    const rows = (await this.db.execute({ sql: 'SELECT owner, name, machines FROM vault_secrets WHERE updated_at >= ?', args: [since] })).rows
    const out: Array<{ owner: string; name: string }> = []
    for (const r of rows) {
      if (!(JSON.parse(String(r['machines'])) as string[]).includes(machine.toLowerCase())) continue
      const owner = String(r['owner'])
      if (!this.hub.access.isHubOwner(owner) && !(await this.hub.access.visibleChannels(owner)).has(thread)) continue
      out.push({ owner, name: String(r['name']) })
    }
    return out
  }

  /** The names an agent in this thread on this machine may use; `since`: of those, the ones put in or changed from then on. */
  async names(machine: string, thread: string, since = 0) {
    return [...new Set((await this.usable(machine, thread, since)).map((s) => s.name))].sort()
  }

  async handleBot(req: http.IncomingMessage, pathname: string, machine: string): Promise<unknown> {
    const method = req.method ?? 'GET'
    if (pathname === '/hub/secrets' && method === 'GET') {
      const thread = new URL(req.url ?? '/', 'http://x').searchParams.get('thread') ?? ''
      if (!thread) throw new HttpError(400, 'thread is required')
      return { names: await this.names(machine, thread) }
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
