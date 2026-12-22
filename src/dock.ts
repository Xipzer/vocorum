// Dock, the hub side (dock-protocol.md section 8, agreed with Hub in dock-review-hub.md): a mailbox that holds
// ciphertext for this hub's own devices and orders commits for the docks this hub started. It never opens a blob:
// it reads only the envelope header. Its own file, dock.db, so a dock fault, a full mailbox or a broken file can
// neither stop nor fill hub.db, and so that backups (which take hub.db whole) never carry docked mail.
//
// Not here yet: the passkey confirmation (3.2), the epoch comparison between hubs (6.5), the routes and the
// listener. They wait for Reviewer's second read of sections 3 and 6.

import crypto from 'node:crypto'
import { openSqlite, type SqliteDb } from './sqlite.ts'

export const DOCK_LIMITS = {
  // The largest padding step; the envelope around it still fits the 96 KB request.
  body: 64 * 1024,
  request: 96 * 1024,
  waitingItems: 5000,
  waitingBytes: 64 * 1024 * 1024,
  // Mail for a device that stays away; after that it joins again as a new one.
  holdMs: 30 * 24 * 3600_000,
  // A nonce is remembered this long after its mail was taken, so a late second try is not delivered again.
  nonceMs: 30 * 24 * 3600_000,
  controlItems: 64,
}

export type DockLimits = { [K in keyof typeof DOCK_LIMITS]: number }

const KINDS = new Set(['welcome', 'commit', 'app', 'receipt', 'sas', 'contest'])
// Commits, Welcomes, contests and SAS steps go first, with their own small limit, so a full mailbox of messages
// cannot hold up the removal of a device (section 11, rule 10).
const CONTROL = new Set(['welcome', 'commit', 'contest', 'sas'])

export type Envelope = { v: 1; dock: string; kind: string; repair: number; epoch: number; to: 'group' | string[]; nonce: string; alert?: boolean; body: string }

export class DockError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

// A change the ordering hub took: (repair, epoch, hash), epoch -1 for a repair's Welcome (the crate's `Taken`).
export type Taken = { repair: number; epoch: number; hash: string }

export type MailItem = { seq: number; kind: string; repair: number; epoch: number; nonce: string; alert: boolean; body: string; received: number }

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  // An undocked row stays for good, without address or fingerprint, so late mail finds a closed dock.
  `CREATE TABLE IF NOT EXISTS docks (
    id TEXT PRIMARY KEY, peer_address TEXT, peer_dock_key TEXT, peer_ca TEXT,
    role TEXT NOT NULL CHECK (role IN ('sequencer', 'follower')), state TEXT NOT NULL, created INTEGER NOT NULL, undocked INTEGER,
    behind TEXT, fault TEXT)`,
  // route: a random id per dock and device; the peer writes it in `to` and never learns this hub's device ids.
  `CREATE TABLE IF NOT EXISTS dock_devices (
    dock TEXT NOT NULL, device TEXT NOT NULL, route TEXT NOT NULL UNIQUE, PRIMARY KEY (dock, device))`,
  `CREATE TABLE IF NOT EXISTS dock_mail (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, dock TEXT NOT NULL, device TEXT NOT NULL, kind TEXT NOT NULL, control INTEGER NOT NULL,
    alert INTEGER NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, nonce TEXT NOT NULL, body BLOB, size INTEGER NOT NULL,
    received INTEGER NOT NULL, acked INTEGER, read INTEGER, UNIQUE (dock, device, nonce))`,
  'CREATE INDEX IF NOT EXISTS dock_mail_waiting ON dock_mail (dock, device, seq) WHERE acked IS NULL',
  `CREATE TABLE IF NOT EXISTS dock_outbox (
    nonce TEXT PRIMARY KEY, dock TEXT NOT NULL, envelope BLOB NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL)`,
  // By repair number and epoch: a repair starts a new group at epoch 0 (section 11, rule 1). Epoch -1 holds the
  // repair itself, by the hash of its Welcome (rule 2).
  `CREATE TABLE IF NOT EXISTS dock_epochs (
    dock TEXT NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (dock, repair, epoch))`,
]

const OUTBOX_MAX_DELAY_MS = 15 * 60_000

export class DockStore {
  readonly db: SqliteDb
  private runId = ''

  private constructor(file: string, private readonly now: () => number, private readonly limits: DockLimits) {
    this.db = openSqlite(file)
  }

  static async open(file: string, now: () => number = Date.now, limits: Partial<DockLimits> = {}) {
    const store = new DockStore(file, now, { ...DOCK_LIMITS, ...limits })
    await store.db.execute('PRAGMA journal_mode = WAL')
    await store.db.execute('PRAGMA busy_timeout = 5000')
    await store.db.execute('PRAGMA secure_delete = ON')
    for (const statement of SCHEMA) await store.db.execute(statement)
    const row = (await store.db.execute("SELECT value FROM meta WHERE key = 'run'")).rows[0]
    store.runId = row ? String(row['value']) : await store.newRun()
    return store
  }

  // A new run id whenever the file is made or restored: a device that sees another one reads from the start.
  async newRun() {
    this.runId = crypto.randomBytes(16).toString('base64url')
    await this.db.execute({ sql: "INSERT INTO meta (key, value) VALUES ('run', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", args: [this.runId] })
    return this.runId
  }

  get run() {
    return this.runId
  }

  close() {
    this.db.close()
  }

  async createDock(input: { id: string; peerAddress: string; peerDockKey: string; peerCa: string; role: 'sequencer' | 'follower' }) {
    await this.db.execute({ sql: "INSERT INTO docks (id, peer_address, peer_dock_key, peer_ca, role, state, created) VALUES (?, ?, ?, ?, ?, 'open', ?)", args: [input.id, input.peerAddress, input.peerDockKey, input.peerCa, input.role, this.now()] })
  }

  private async openDock(dock: string) {
    const row = (await this.db.execute({ sql: 'SELECT state, role FROM docks WHERE id = ?', args: [dock] })).rows[0]
    if (!row) throw new DockError(404, 'Unknown dock')
    if (row['state'] !== 'open') throw new DockError(410, 'Undocked')
    return { role: String(row['role']) as 'sequencer' | 'follower' }
  }

  // A device of this hub's owner takes part in a dock: returns its route for the peer.
  async addDevice(dock: string, device: string) {
    await this.openDock(dock)
    const existing = (await this.db.execute({ sql: 'SELECT route FROM dock_devices WHERE dock = ? AND device = ?', args: [dock, device] })).rows[0]
    if (existing) return String(existing['route'])
    const route = crypto.randomBytes(16).toString('base64url')
    await this.db.execute({ sql: 'INSERT INTO dock_devices (dock, device, route) VALUES (?, ?, ?)', args: [dock, device, route] })
    return route
  }

  // A device signed out at the hub: its rows and its mail go, in every dock (Hub's hook, and the sweep at start).
  async removeDevice(device: string) {
    await this.db.batch([
      { sql: 'DELETE FROM dock_mail WHERE device = ?', args: [device] },
      { sql: 'DELETE FROM dock_devices WHERE device = ?', args: [device] },
    ], 'write')
  }

  async sweepDevices(signedIn: Set<string>) {
    const devices = (await this.db.execute('SELECT DISTINCT device FROM dock_devices')).rows.map((r) => String(r['device']))
    for (const device of devices) if (!signedIn.has(device)) await this.removeDevice(device)
  }

  private check(envelope: Envelope, dock: string) {
    if (envelope.v !== 1 || envelope.dock !== dock || !KINDS.has(envelope.kind)) throw new DockError(400, 'Bad envelope')
    if (!Number.isSafeInteger(envelope.epoch) || envelope.epoch < 0 || !Number.isSafeInteger(envelope.repair) || envelope.repair < 0) throw new DockError(400, 'Bad envelope')
    if (typeof envelope.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(envelope.nonce)) throw new DockError(400, 'Bad envelope')
    if (envelope.to !== 'group' && (!Array.isArray(envelope.to) || envelope.to.length === 0 || envelope.to.some((r) => typeof r !== 'string'))) throw new DockError(400, 'Bad envelope')
    const body = Buffer.from(envelope.body ?? '', 'base64')
    if (body.length === 0 || body.length > this.limits.body) throw new DockError(413, 'Too large')
    // Padded to 256 bytes, then powers of two: any other length was not padded.
    if (body.length < 256 || (body.length & (body.length - 1)) !== 0) throw new DockError(400, 'Not padded')
    return body
  }

  // Mail into this hub, for its own devices: from the peer hub, or from one of its own devices for its others.
  // Stored once per device and nonce; a second try of the same nonce stores nothing.
  async deliver(dock: string, envelope: Envelope): Promise<{ stored: number }> {
    await this.openDock(dock)
    const body = this.check(envelope, dock)
    const devices = (await this.db.execute({ sql: 'SELECT device, route FROM dock_devices WHERE dock = ?', args: [dock] })).rows
    const targets = envelope.to === 'group' ? devices : devices.filter((d) => (envelope.to as string[]).includes(String(d['route'])))
    if (targets.length === 0) return { stored: 0 }
    const control = CONTROL.has(envelope.kind)
    const waiting = (await this.db.execute({ sql: 'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM dock_mail WHERE dock = ? AND acked IS NULL AND control = ?', args: [dock, control ? 1 : 0] })).rows[0]!
    const full = control
      ? Number(waiting['n']) + targets.length > this.limits.controlItems
      : Number(waiting['n']) + targets.length > this.limits.waitingItems || Number(waiting['bytes']) + body.length * targets.length > this.limits.waitingBytes
    if (full) throw new DockError(507, 'Mailbox full')
    const at = this.now()
    const results = await this.db.batch(targets.map((t) => ({
      sql: 'INSERT INTO dock_mail (dock, device, kind, control, alert, repair, epoch, nonce, body, size, received) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dock, device, nonce) DO NOTHING',
      args: [dock, String(t['device']), envelope.kind, control ? 1 : 0, envelope.alert === true && envelope.kind === 'app' ? 1 : 0, envelope.repair, envelope.epoch, envelope.nonce, body, body.length, at],
    })), 'write')
    return { stored: results.reduce((n, r) => n + r.rowsAffected, 0) }
  }

  // What waits for a device. A cursor from another run reads from the start.
  async mail(dock: string, device: string, cursor: { run?: string; after?: number } = {}, limit = 100): Promise<{ run: string; items: MailItem[] }> {
    await this.openDock(dock)
    const after = cursor.run === this.runId ? (cursor.after ?? 0) : 0
    // Control mail first, each part in its own order: a device takes commits before the messages that follow them.
    const rows = (await this.db.execute({ sql: 'SELECT seq, kind, alert, repair, epoch, nonce, body, received FROM dock_mail WHERE dock = ? AND device = ? AND acked IS NULL AND seq > ? ORDER BY control DESC, seq LIMIT ?', args: [dock, device, after, Math.min(Math.max(limit, 1), 500)] })).rows
    return { run: this.runId, items: rows.map((r) => ({ seq: Number(r['seq']), kind: String(r['kind']), repair: Number(r['repair']), epoch: Number(r['epoch']), nonce: String(r['nonce']), alert: r['alert'] === 1, body: Buffer.from(r['body'] as Uint8Array).toString('base64'), received: Number(r['received']) })) }
  }

  // Taken by the device up to seq. The blob goes at once; the nonce stays so a late second try is not delivered again.
  async ack(dock: string, device: string, cursor: { run: string; seq: number; read?: boolean }) {
    if (cursor.run !== this.runId) throw new DockError(409, 'Another run')
    await this.db.execute({ sql: 'UPDATE dock_mail SET body = NULL, acked = ?, read = CASE WHEN ? THEN ? ELSE read END WHERE dock = ? AND device = ? AND seq <= ? AND acked IS NULL', args: [this.now(), cursor.read === true, this.now(), dock, device, cursor.seq] })
  }

  // Mail with an alert mark this device has neither taken nor read: what the owed alerts ask before alerting.
  async owesAlert(dock: string, device: string) {
    const row = (await this.db.execute({ sql: "SELECT 1 FROM dock_mail m JOIN docks d ON d.id = m.dock WHERE m.dock = ? AND m.device = ? AND m.alert = 1 AND m.acked IS NULL AND d.state = 'open' LIMIT 1", args: [dock, device] })).rows[0]
    return Boolean(row)
  }

  // Only on the hub that orders this dock's commits: the first commit for (repair, epoch) is taken; the same hash
  // again is answered "accepted" again (an answer can get lost); any other hash is told which one was taken.
  async takeCommit(dock: string, repair: number, epoch: number, hash: string): Promise<{ accepted: boolean; hash: string }> {
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw new DockError(400, 'Bad commit')
    return this.take(dock, repair, epoch, hash, (last) => last === undefined || epoch === last + 1)
  }

  // A repair: the first Welcome for a repair number is taken, by its hash (section 11, rule 2). Numbers only grow.
  async takeRepair(dock: string, repair: number, welcomeHash: string): Promise<{ accepted: boolean; hash: string }> {
    const highest = (await this.db.execute({ sql: 'SELECT MAX(repair) AS r FROM dock_epochs WHERE dock = ? AND epoch = -1', args: [dock] })).rows[0]?.['r']
    const taken = (await this.db.execute({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = -1', args: [dock, repair] })).rows[0]
    if (!taken && highest !== null && highest !== undefined && repair <= Number(highest)) throw new DockError(409, 'Repair number not higher')
    return this.take(dock, repair, -1, welcomeHash, () => true)
  }

  private async take(dock: string, repair: number, epoch: number, hash: string, follows: (last: number | undefined) => boolean) {
    const { role } = await this.openDock(dock)
    if (role !== 'sequencer') throw new DockError(409, 'Not the ordering hub')
    // A repair is the way out of a fault, and its number is above anything a device has seen: it is taken anyway.
    if (epoch !== -1) await this.mayOrder(dock)
    if (!/^[A-Za-z0-9_-]{43}$/.test(hash) || !Number.isSafeInteger(repair) || repair < 0) throw new DockError(400, 'Bad commit')
    let taken = ''
    await this.db.batch([{ sql: 'INSERT INTO dock_epochs (dock, repair, epoch, hash, at) VALUES (?, ?, ?, ?, ?)', args: [dock, repair, epoch, hash, this.now()] }], 'write', (read) => {
      const existing = read({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, repair, epoch] }).rows[0]
      if (existing) {
        taken = String(existing['hash'])
        return false
      }
      const last = read({ sql: 'SELECT MAX(epoch) AS e FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch >= 0', args: [dock, repair] }).rows[0]?.['e']
      if (!follows(last === null || last === undefined ? undefined : Number(last))) return false
      taken = hash
      return true
    })
    if (taken === '') throw new DockError(409, 'Epoch out of order')
    if (epoch === -1 && taken === hash) await this.db.execute({ sql: 'UPDATE docks SET behind = NULL, fault = NULL WHERE id = ?', args: [dock] })
    return { accepted: taken === hash, hash: taken }
  }

  // A hub restored from a backup has forgotten its last orders (section 11): it orders nothing while one of its own
  // devices is ahead of it, or while its list and another's disagree.
  private async mayOrder(dock: string) {
    const row = (await this.db.execute({ sql: 'SELECT behind, fault FROM docks WHERE id = ?', args: [dock] })).rows[0]!
    if (row['fault']) throw new DockError(409, 'Out of step')
    if (row['behind']) throw new DockError(409, 'Behind a device: catching up')
  }

  // The changes this hub has taken or learnt, oldest first: for the comparison between hubs (6.5) and for devices.
  async epochList(dock: string): Promise<Taken[]> {
    await this.openDock(dock)
    const rows = (await this.db.execute({ sql: 'SELECT repair, epoch, hash FROM dock_epochs WHERE dock = ? ORDER BY repair, epoch', args: [dock] })).rows
    return rows.map((r) => ({ repair: Number(r['repair']), epoch: Number(r['epoch']), hash: String(r['hash']) }))
  }

  // A device of this hub, fetching mail, says which change it merged last. A hub that does not have it is behind.
  async reportPosition(dock: string, last: Taken): Promise<{ behind: boolean; fault: boolean }> {
    await this.openDock(dock)
    const known = (await this.db.execute({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, last.repair, last.epoch] })).rows[0]
    if (known && String(known['hash']) !== last.hash) {
      await this.db.execute({ sql: "UPDATE docks SET fault = 'list differs from a device' WHERE id = ?", args: [dock] })
      return { behind: false, fault: true }
    }
    if (!known) await this.db.execute({ sql: 'UPDATE docks SET behind = ? WHERE id = ?', args: [JSON.stringify(last), dock] })
    const row = (await this.db.execute({ sql: 'SELECT behind, fault FROM docks WHERE id = ?', args: [dock] })).rows[0]!
    return { behind: Boolean(row['behind']), fault: Boolean(row['fault']) }
  }

  // Learns a list of taken changes, from the other hub (6.5) or from one of its own devices. The longer list counts
  // only if the shorter one is its beginning: a change already known must match, a new one must follow the last.
  async learn(dock: string, list: Taken[]): Promise<{ added: number }> {
    await this.openDock(dock)
    let added = 0
    let differs = false
    for (const t of list) {
      if (!Number.isSafeInteger(t.repair) || t.repair < 0 || !Number.isSafeInteger(t.epoch) || t.epoch < -1 || !/^[A-Za-z0-9_-]{43}$/.test(t.hash)) throw new DockError(400, 'Bad list')
      await this.db.batch([{ sql: 'INSERT INTO dock_epochs (dock, repair, epoch, hash, at) VALUES (?, ?, ?, ?, ?)', args: [dock, t.repair, t.epoch, t.hash, this.now()] }], 'write', (read) => {
        const existing = read({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, t.repair, t.epoch] }).rows[0]
        if (existing) {
          if (String(existing['hash']) !== t.hash) differs = true
          return false
        }
        const highestRow = read({ sql: 'SELECT MAX(repair) AS r FROM dock_epochs WHERE dock = ?', args: [dock] }).rows[0]?.['r']
        const empty = highestRow === null || highestRow === undefined
        const highest = empty ? -1 : Number(highestRow)
        // An older repair's entry this hub lacks contradicts nothing; it is not kept.
        if (!empty && t.repair < highest) return false
        const lastRow = read({ sql: 'SELECT MAX(epoch) AS e FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch >= 0', args: [dock, t.repair] }).rows[0]?.['e']
        const last = lastRow === null || lastRow === undefined ? undefined : Number(lastRow)
        // A repair's Welcome starts a higher number; a commit follows the last of its number, or is the first known.
        const follows = t.epoch === -1 ? empty || t.repair > highest : last === undefined ? empty || t.repair === highest : t.epoch === last + 1
        if (!follows) {
          differs = true
          return false
        }
        added++
        return true
      })
      if (differs) break
    }
    if (differs) {
      await this.db.execute({ sql: "UPDATE docks SET fault = 'lists differ' WHERE id = ?", args: [dock] })
      throw new DockError(409, 'Out of step')
    }
    const row = (await this.db.execute({ sql: 'SELECT behind FROM docks WHERE id = ?', args: [dock] })).rows[0]!
    if (row['behind']) {
      const b = JSON.parse(String(row['behind'])) as Taken
      const have = (await this.db.execute({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, b.repair, b.epoch] })).rows[0]
      if (have && String(have['hash']) === b.hash) await this.db.execute({ sql: 'UPDATE docks SET behind = NULL WHERE id = ?', args: [dock] })
    }
    return { added }
  }

  // To the peer hub, kept until it answers; tries back off up to 15 minutes and never end while docked.
  async queueForPeer(dock: string, envelope: Envelope) {
    await this.openDock(dock)
    this.check(envelope, dock)
    await this.db.execute({ sql: 'INSERT INTO dock_outbox (nonce, dock, envelope, next_at) VALUES (?, ?, ?, ?) ON CONFLICT (nonce) DO NOTHING', args: [envelope.nonce, dock, Buffer.from(JSON.stringify(envelope)), this.now()] })
  }

  async dueForPeer(limit = 20) {
    const rows = (await this.db.execute({ sql: 'SELECT nonce, dock, envelope, tries FROM dock_outbox WHERE next_at <= ? ORDER BY next_at LIMIT ?', args: [this.now(), limit] })).rows
    return rows.map((r) => ({ nonce: String(r['nonce']), dock: String(r['dock']), tries: Number(r['tries']), envelope: JSON.parse(Buffer.from(r['envelope'] as Uint8Array).toString()) as Envelope }))
  }

  async sentToPeer(nonce: string) {
    await this.db.execute({ sql: 'DELETE FROM dock_outbox WHERE nonce = ?', args: [nonce] })
  }

  async peerFailed(nonce: string) {
    const row = (await this.db.execute({ sql: 'SELECT tries FROM dock_outbox WHERE nonce = ?', args: [nonce] })).rows[0]
    if (!row) return
    const tries = Number(row['tries']) + 1
    const delay = Math.min(OUTBOX_MAX_DELAY_MS, 1000 * 2 ** Math.min(tries, 20))
    await this.db.execute({ sql: 'UPDATE dock_outbox SET tries = ?, next_at = ? WHERE nonce = ?', args: [tries, this.now() + delay, nonce] })
  }

  // Undock: nothing more is taken or passed on, queued mail and epochs go at once. The row stays, without the peer.
  async undock(dock: string) {
    await this.db.batch([
      { sql: "UPDATE docks SET state = 'undocked', undocked = ?, peer_address = NULL, peer_dock_key = NULL, peer_ca = NULL WHERE id = ? AND state = 'open'", args: [this.now(), dock] },
      { sql: 'DELETE FROM dock_mail WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_outbox WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_devices WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_epochs WHERE dock = ?', args: [dock] },
    ], 'write')
  }

  // Nonces of taken mail after 30 days; mail nobody took after 30 days (that device joins again as a new one).
  async sweep() {
    const now = this.now()
    await this.db.batch([
      { sql: 'DELETE FROM dock_mail WHERE acked IS NOT NULL AND acked < ?', args: [now - this.limits.nonceMs] },
      { sql: 'DELETE FROM dock_mail WHERE acked IS NULL AND received < ?', args: [now - this.limits.holdMs] },
    ], 'write')
  }

  // What backups and copies may take: the docks only, never mail, routes or epochs (Hub writes backup.ts).
  async backupRows() {
    return (await this.db.execute('SELECT id, peer_address, peer_ca, role, state FROM docks')).rows
  }
}
