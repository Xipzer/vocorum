// Dock, the hub side (dock-protocol.md section 8, agreed with Hub in dock-review-hub.md): a mailbox that holds
// ciphertext for this hub's own devices and orders commits for the docks this hub started. It never opens a blob:
// it reads only the envelope header, and the length prefix of a commit to hash it. Its own file, dock.db, so a dock
// fault, a full mailbox or a broken file can neither stop nor fill hub.db, and so that backups (which take hub.db
// whole) never carry docked mail.
//
// Not here yet: the passkey confirmation (3.2), the routes and the listener.

import crypto from 'node:crypto'
import { settled } from 'discord-digital-twin/src/log-sync'
import { openSqlite, type ResultSet, type InStatement, type SqliteDb } from './sqlite.ts'

export const DOCK_LIMITS = {
  // The largest padding step; the envelope around it still fits the 96 KB request.
  body: 64 * 1024,
  request: 96 * 1024,
  // Messages waiting for one device (and in the line to the other hub), and their bytes for the whole dock.
  waitingItems: 5000,
  waitingBytes: 64 * 1024 * 1024,
  // Commits, Welcomes, contests and safety-code steps for one device: a room of their own, beside the 5,000. Ten
  // devices that refresh every day stay under it for as long as mail is held.
  controlItems: 512,
  // Mail for a device that stays away; after that it joins again as a new one.
  holdMs: 30 * 24 * 3600_000,
  // One that took nothing for this long goes sooner, if its mail is what fills the room: a laptop in a drawer never
  // stops the dock for the others.
  awayMs: 7 * 24 * 3600_000,
  // How far a repair may skip ahead: nobody can use up the numbers, and a repair stays possible.
  repairAhead: 1000,
  // A nonce is remembered this long after its mail was taken, so a late second try is not delivered again,
  keptNonceMs: 30 * 24 * 3600_000,
  // and at most this many per dock, the oldest going first.
  keptNonces: 20_000,
  // Routes one envelope may name.
  routes: 64,
  // One answer of `mail`.
  answerBytes: 4 * 1024 * 1024,
  // The confirmation beside a commit (3.2).
  confirmation: 4096,
}

export type DockLimits = { [K in keyof typeof DOCK_LIMITS]: number }

const KINDS = new Set(['welcome', 'commit', 'app', 'receipt', 'sas', 'contest'])
// In a room of their own, here and in the line to the other hub, so that thousands of messages cannot hold up the
// removal of a device (section 11, rule 10).
const CONTROL = new Set(['welcome', 'commit', 'contest', 'sas'])

export type Envelope = {
  v: 1
  dock: string
  kind: string
  repair: number
  epoch: number
  to: 'group' | string[]
  nonce: string
  alert?: boolean
  // The committer's hub's signed confirmation (3.2), beside a commit or a repair's Welcome; not secret.
  confirm?: string
  body: string
}

export class DockError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const ADDED_COLUMNS: Array<[string, string, string]> = [
  ['docks', 'waiting', 'INTEGER NOT NULL DEFAULT 0'],
  ['dock_invites', 'wrong', 'INTEGER NOT NULL DEFAULT 0'],
  ['dock_devices', 'reported', 'INTEGER NOT NULL DEFAULT 0'],
  // The device whose word alone this change is (`learn`): it goes when that device is signed out, like `ahead`.
  ['dock_epochs', 'told_by', 'TEXT'],
  // The device that alone disagrees (`disagrees`): the fault goes when it is signed out.
  ['docks', 'fault_by', 'TEXT'],
]
// The self group of one person's devices (3.3): its dock id begins so; no other dock may.
const OWN_ID = /^self-[A-Za-z0-9_-]{16,64}$/
const INVITE_MS = 24 * 3600_000
const INVITES_OPEN = 5
const HELLOS_A_MINUTE = 5
const WRONG_TOKENS = 10
const WAITING_ITEMS = 64
class WrongToken extends DockError {
  constructor() {
    super(404, 'Used or run out')
  }
}
const tokenHash = (token: string) => crypto.createHash('sha256').update(String(token)).digest()

// A change the ordering hub took: (repair, epoch, hash), epoch -1 for a repair's Welcome (the crate's `Taken`).
export type Taken = { repair: number; epoch: number; hash: string }

export type MailItem = { seq: number; kind: string; repair: number; epoch: number; nonce: string; alert: boolean; confirm?: string; body: string; received: number }

type Run = (input: InStatement) => ResultSet

// joining: the accepting hub wrote its row (pinned fingerprint, no key yet) before it said hello; answered when the
// answer is in, finished by the same link after a crash. open: in use. restored: made again from a backup row; it delivers mail but orders nothing until its list was
// compared with the other hub's (6.5). undocked: closed for good.
type State = 'open' | 'restored' | 'undocked' | 'joining'

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  // An undocked row stays for good, without address or fingerprint, so late mail finds a closed dock. The outbox
  // waits per dock (out_tries, out_next), because its mail goes in strict order.
  `CREATE TABLE IF NOT EXISTS docks (
    id TEXT PRIMARY KEY, peer_address TEXT, peer_dock_key TEXT, peer_ca TEXT,
    role TEXT NOT NULL CHECK (role IN ('sequencer', 'follower', 'self')),
    state TEXT NOT NULL CHECK (state IN ('open', 'restored', 'undocked', 'joining')),
    first_epoch INTEGER NOT NULL, created INTEGER NOT NULL, undocked INTEGER,
    fault TEXT, fault_by TEXT, out_tries INTEGER NOT NULL DEFAULT 0, out_next INTEGER NOT NULL DEFAULT 0,
    waiting INTEGER NOT NULL DEFAULT 0)`,
  // An invite of one of this hub's devices (section 2): only the token's hash is kept. Used, it stays until its day is
  // over, so a hello whose answer was lost gets the same answer again. Hellos are counted per invite and minute.
  `CREATE TABLE IF NOT EXISTS dock_invites (
    dock TEXT PRIMARY KEY, token_hash BLOB NOT NULL, device TEXT NOT NULL, attempt TEXT NOT NULL, created INTEGER NOT NULL,
    expires INTEGER NOT NULL, used INTEGER, minute INTEGER NOT NULL DEFAULT 0, hellos INTEGER NOT NULL DEFAULT 0,
    wrong INTEGER NOT NULL DEFAULT 0,
    UNIQUE (device, attempt))`,
  // route: a random id per dock and device; the peer writes it in `to` and never learns this hub's device ids.
  // ahead: a change this device says it merged and this hub does not know. It goes with the device, so one that is
  // signed out cannot leave the dock waiting for a change that never was.
  // since_repair, since_epoch: the change that added it. That one and those before it are not for it: it cannot read
  // them. Null: there from the start.
  `CREATE TABLE IF NOT EXISTS dock_devices (
    dock TEXT NOT NULL, device TEXT NOT NULL, route TEXT NOT NULL UNIQUE, ahead TEXT, since_repair INTEGER, since_epoch INTEGER,
    PRIMARY KEY (dock, device))`,
  // The Welcome for a device of this hub's own person being added (3.3), kept aside under its commit's hash until
  // that hash is taken. It never travels in an envelope, so the other hub neither holds it nor learns the route.
  `CREATE TABLE IF NOT EXISTS dock_welcomes (
    dock TEXT NOT NULL, hash TEXT NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, device TEXT NOT NULL,
    nonce TEXT NOT NULL, at INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY (dock, hash, device))`,
  // The highest `turn` each device's store sent with a request (6.5, Reviewer 22 Dec). Per device, not per dock: one
  // store holds all of a device's docks. Given back as `seen`; only the device judges it.
  `CREATE TABLE IF NOT EXISTS dock_turns (device TEXT PRIMARY KEY, turn INTEGER NOT NULL)`,
  // What dock-confirm.ts keeps: the key of a Windows or Linux device's store, which devices may confirm for others, and
  // which device a device id of the crate is. In no backup the hub makes, and gone when the device is signed out.
  'CREATE TABLE IF NOT EXISTS dock_keys (device TEXT PRIMARY KEY, key BLOB NOT NULL, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS dock_confirmers (device TEXT PRIMARY KEY, by_device TEXT, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS dock_ids (device TEXT PRIMARY KEY, id TEXT NOT NULL)',
  // The blob last, so counting and the waiting index never read it.
  `CREATE TABLE IF NOT EXISTS dock_mail (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, dock TEXT NOT NULL, device TEXT NOT NULL, kind TEXT NOT NULL,
    control INTEGER NOT NULL, alert INTEGER NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL,
    nonce TEXT NOT NULL, size INTEGER NOT NULL, received INTEGER NOT NULL, acked INTEGER, read INTEGER,
    confirm TEXT, body BLOB, UNIQUE (dock, device, nonce))`,
  'CREATE INDEX IF NOT EXISTS dock_mail_fetch ON dock_mail (dock, device, seq) WHERE acked IS NULL',
  'CREATE INDEX IF NOT EXISTS dock_mail_waiting ON dock_mail (dock, control, device, size, received, acked) WHERE acked IS NULL',
  'CREATE INDEX IF NOT EXISTS dock_mail_kept ON dock_mail (dock, acked) WHERE acked IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS dock_mail_nonce ON dock_mail (dock, nonce)',
  `CREATE TABLE IF NOT EXISTS dock_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, dock TEXT NOT NULL, nonce TEXT NOT NULL, control INTEGER NOT NULL, size INTEGER NOT NULL,
    envelope BLOB NOT NULL, UNIQUE (dock, nonce))`,
  'CREATE INDEX IF NOT EXISTS dock_outbox_line ON dock_outbox (dock, seq)',
  // What the other hub refused for good (400, 413, 422): the sending device is told, and the line goes on.
  `CREATE TABLE IF NOT EXISTS dock_refused (
    dock TEXT NOT NULL, nonce TEXT NOT NULL, status INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (dock, nonce))`,
  // By repair number and epoch: a repair starts a new group (section 11, rule 1). Epoch -1 holds the repair itself,
  // by the hash of its Welcome (rule 2).
  `CREATE TABLE IF NOT EXISTS dock_epochs (
    dock TEXT NOT NULL, repair INTEGER NOT NULL, epoch INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (dock, repair, epoch))`,
]

const OUTBOX_MAX_DELAY_MS = 15 * 60_000

// The hash the devices use for a commit or a Welcome: SHA-256 of the MLS message inside the body's length prefix.
export function bodyHash(body: Buffer) {
  if (body.length < 4) throw new DockError(400, 'Bad body')
  const length = body.readUInt32BE(0)
  if (length === 0 || length > body.length - 4) throw new DockError(400, 'Bad body')
  return crypto.createHash('sha256').update(body.subarray(4, 4 + length)).digest('base64url')
}

export class DockStore {
  readonly db: SqliteDb
  private runId = ''
  // Something is here for one of this hub's devices: they are told to look, and no more than that (hub.ts).
  onNews = () => {}
  // A confirm asked for on another device begins or ends (dock-confirm.ts).
  onAsk = () => {}

  private constructor(file: string, private readonly now: () => number, private readonly limits: DockLimits) {
    this.db = openSqlite(file)
  }

  static async open(file: string, now: () => number = Date.now, limits: Partial<DockLimits> = {}) {
    const store = new DockStore(file, now, { ...DOCK_LIMITS, ...limits })
    await store.db.execute('PRAGMA journal_mode = WAL')
    // A write no longer holds the whole hub until the disk has it; an answer still waits for it (sendJson, settled).
    store.db.flushTogether()
    await store.db.execute('PRAGMA busy_timeout = 5000')
    await store.db.execute('PRAGMA secure_delete = ON')
    // A docks table of this hub from before the self role: made anew with the new CHECK, its rows copied (Reviewer,
    // 22 Dec). A table of another version is left as it is, and fails as it would have.
    const made = (await store.db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'docks'")).rows[0]
    if (made && String(made['sql']).includes("CHECK (role IN ('sequencer', 'follower'))")) {
      const columns = (await store.db.execute('PRAGMA table_info(docks)')).rows.map((r) => String(r['name']))
      await store.db.batch([
        'ALTER TABLE docks RENAME TO docks_before_self',
        SCHEMA.find((x) => x.includes('CREATE TABLE IF NOT EXISTS docks ('))!,
        `INSERT INTO docks (${columns.join(', ')}) SELECT ${columns.join(', ')} FROM docks_before_self`,
        'DROP TABLE docks_before_self',
      ], 'write')
    }
    for (const statement of SCHEMA) await store.db.execute(statement)
    // Columns that came after a file could exist: added to an older dock.db (a state added to a CHECK needs a new
    // table; none was needed before the first real dock).
    for (const [table, column, type] of ADDED_COLUMNS) {
      const has = (await store.db.execute(`PRAGMA table_info(${table})`)).rows.some((r) => r['name'] === column)
      if (!has) await store.db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    }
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

  // One transaction for all of `fn`; a throw inside leaves nothing written.
  private async tx<T>(fn: (run: Run) => T): Promise<T> {
    let out: T | undefined
    await this.db.batch([], 'write', (run) => {
      out = fn(run)
      return true
    })
    return out as T
  }

  private state(run: Run, dock: string, allow: State[] = ['open', 'restored']) {
    const row = run({ sql: 'SELECT state, role, first_epoch, fault FROM docks WHERE id = ?', args: [dock] }).rows[0]
    if (!row) throw new DockError(404, 'Unknown dock')
    const state = String(row['state']) as State
    if (state === 'undocked') throw new DockError(410, 'Undocked')
    if (!allow.includes(state)) throw new DockError(409, state === 'restored' ? 'Restored: comparing lists' : 'Not now')
    return { state, role: String(row['role']) as 'sequencer' | 'follower' | 'self', firstEpoch: Number(row['first_epoch']), fault: row['fault'] }
  }

  // A new invite of this device (section 2). The same attempt again takes back the invite it made and gives a new
  // token: only its hash is kept, so the old link cannot be given again. At most 5 open at a time.
  async invite(device: string, attempt: string): Promise<{ dock: string; token: string; expires: number }> {
    if (typeof attempt !== 'string' || attempt.length === 0 || attempt.length > 100) throw new DockError(400, 'Bad attempt')
    const token = crypto.randomBytes(32).toString('base64url')
    const now = this.now()
    return this.tx((run) => {
      // The same attempt on an unused invite: the same dock with a new token; the old hash goes (Reviewer, 22 Dec).
      const same = run({ sql: 'SELECT dock FROM dock_invites WHERE device = ? AND attempt = ? AND used IS NULL AND expires > ?', args: [device, attempt, now] }).rows[0]
      if (same) {
        const dock = String(same['dock'])
        run({ sql: 'UPDATE dock_invites SET token_hash = ?, created = ?, expires = ?, hellos = 0, wrong = 0 WHERE dock = ?', args: [tokenHash(token), now, now + INVITE_MS, dock] })
        return { dock, token, expires: now + INVITE_MS }
      }
      // Its link was used: the row stays to answer a lost hello the same, so this attempt is over.
      if (run({ sql: 'SELECT 1 FROM dock_invites WHERE device = ? AND attempt = ? AND used IS NOT NULL', args: [device, attempt] }).rows[0]) throw new DockError(409, 'This link was used')
      const open = Number(run({ sql: 'SELECT COUNT(*) AS n FROM dock_invites WHERE used IS NULL AND expires > ?', args: [now] }).rows[0]!['n'])
      if (open >= INVITES_OPEN) throw new DockError(429, 'Five invites are open; withdraw one first')
      const dock = crypto.randomBytes(16).toString('base64url')
      run({ sql: 'DELETE FROM dock_invites WHERE device = ? AND attempt = ?', args: [device, attempt] })
      run({ sql: 'INSERT INTO dock_invites (dock, token_hash, device, attempt, created, expires) VALUES (?, ?, ?, ?, ?, ?)', args: [dock, tokenHash(token), device, attempt, now, now + INVITE_MS] })
      return { dock, token, expires: now + INVITE_MS }
    })
  }

  async invites() {
    return (await this.db.execute({ sql: 'SELECT dock, created, expires FROM dock_invites WHERE used IS NULL AND expires > ? ORDER BY created', args: [this.now()] })).rows.map((r) => ({ dock: String(r['dock']), created: Number(r['created']), expires: Number(r['expires']) }))
  }

  async has(dock: string, device: string) {
    return (await this.db.execute({ sql: "SELECT 1 FROM dock_devices v JOIN docks d ON d.id = v.dock WHERE v.dock = ? AND v.device = ? AND d.state IN ('open', 'restored')", args: [dock, device] })).rows.length > 0
  }

  async hasInvite(dock: string) {
    return (await this.db.execute({ sql: 'SELECT 1 FROM dock_invites WHERE dock = ?', args: [dock] })).rows.length > 0
  }

  // The self group of the person this device belongs to (`samePerson`), if any: open or restored.
  async ownGroup(samePerson: (device: string) => Promise<boolean>): Promise<{ id: string; devices: string[] } | null> {
    const rows = (await this.db.execute("SELECT d.id, v.device FROM docks d JOIN dock_devices v ON v.dock = d.id WHERE d.role = 'self' AND d.state IN ('open', 'restored')")).rows
    const byDock = new Map<string, string[]>()
    for (const r of rows) byDock.set(String(r['id']), [...(byDock.get(String(r['id'])) ?? []), String(r['device'])])
    for (const [id, devices] of byDock) for (const d of devices) if (await samePerson(d)) return { id, devices }
    return null
  }

  // A new self group, made by its first device (3.3). One per person: a second only when none of the old one's
  // devices is signed in any more, and then the old one ends.
  async createOwn(id: string, device: string, samePerson: (device: string) => Promise<boolean>) {
    if (!OWN_ID.test(id)) throw new DockError(400, 'Not a group of your own devices')
    // One at a time: two devices at once would make two groups for one person (Hub, 22 Dec).
    const before = this.owning
    let done = () => {}
    this.owning = new Promise<void>((resolve) => (done = resolve))
    await before
    try {
      await this.createOwnNow(id, device, samePerson)
    } finally {
      done()
    }
  }

  private owning: Promise<void> = Promise.resolve()

  private async createOwnNow(id: string, device: string, samePerson: (device: string) => Promise<boolean>) {
    // A group with a signed-in device of mine is mine (sign-out takes a device out of every group).
    if (await this.ownGroup(samePerson)) throw new DockError(409, 'Your devices have their group: approve this one from one of them')
    // A self group whose devices were all signed out belongs to nobody any more: it ends.
    for (const r of (await this.db.execute("SELECT id FROM docks d WHERE role = 'self' AND state != 'undocked' AND NOT EXISTS (SELECT 1 FROM dock_devices v WHERE v.dock = d.id)")).rows) await this.undock(String(r['id']))
    await this.tx((run) => {
      if (run({ sql: 'SELECT 1 FROM docks WHERE id = ?', args: [id] }).rows[0]) throw new DockError(409, 'Taken')
      run({ sql: "INSERT INTO docks (id, role, state, first_epoch, created, waiting) VALUES (?, 'self', 'open', 0, ?, 0)", args: [id, this.now()] })
      run({ sql: 'INSERT INTO dock_devices (dock, device, route) VALUES (?, ?, ?)', args: [id, device, crypto.randomBytes(16).toString('base64url')] })
    })
  }

  // The devices of a restored group of my own devices that have not told their list yet.
  async untold(dock: string) {
    return (await this.db.execute({ sql: "SELECT v.device FROM dock_devices v JOIN docks d ON d.id = v.dock WHERE v.dock = ? AND d.role = 'self' AND d.state = 'restored' AND v.reported = 0 ORDER BY v.device", args: [dock] })).rows.map((r) => String(r['device']))
  }

  // Opened by a device that told its own list, for exactly the devices the passkey named (Reviewer, 22 Dec).
  async openOwn(dock: string, device: string, untold: string[]) {
    await this.tx((run) => {
      const row = run({ sql: 'SELECT role, state, fault FROM docks WHERE id = ?', args: [dock] }).rows[0]
      if (!row || row['role'] !== 'self' || row['state'] !== 'restored') throw new DockError(409, 'Not a restored group of your own devices')
      if (row['fault'] !== null) throw new DockError(409, 'The lists differ: a repair is needed')
      if (!run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ? AND device = ? AND reported = 1', args: [dock, device] }).rows[0]) throw new DockError(409, 'Tell your own list first')
      const now = run({ sql: 'SELECT device FROM dock_devices WHERE dock = ? AND reported = 0 ORDER BY device', args: [dock] }).rows.map((r) => String(r['device']))
      if (JSON.stringify(now) !== JSON.stringify([...untold].sort())) throw new DockError(409, 'Who has not told changed: press again')
      run({ sql: "UPDATE docks SET state = 'open' WHERE id = ?", args: [dock] })
    })
  }

  async isOwn(dock: string) {
    return Boolean((await this.db.execute({ sql: "SELECT 1 FROM docks WHERE id = ? AND role = 'self'", args: [dock] })).rows[0])
  }

  async withdraw(dock: string) {
    await this.db.execute({ sql: 'DELETE FROM dock_invites WHERE dock = ? AND used IS NULL', args: [dock] })
  }

  // The other hub's hello with the token of an invite. Used in one step: the dock is made (this hub orders it,
  // waiting for the code), the inviting device is in it, and the other hub's certificate is pinned. The same token
  // again from the same certificate gets the same answer (a lost answer); anything else is 404. At most 5 a minute
  // per invite: a stranger who knocks keeps nobody else out.
  async hello(dock: string, token: string, peer: { ca: string; address: string; dockKey: string }): Promise<void> {
    const now = this.now()
    const given = tokenHash(token)
    await this.tx((run) => {
      const row = run({ sql: 'SELECT token_hash, device, expires, used, minute, hellos FROM dock_invites WHERE dock = ?', args: [dock] }).rows[0]
      if (!row) throw new DockError(404, 'Used or run out')
      const minute = Math.floor(now / 60_000)
      const hellos = Number(row['minute']) === minute ? Number(row['hellos']) + 1 : 1
      run({ sql: 'UPDATE dock_invites SET minute = ?, hellos = ? WHERE dock = ?', args: [minute, hellos, dock] })
      if (hellos > HELLOS_A_MINUTE) throw new DockError(429, 'Too many tries')
      // Once used, the pinned certificate is the credential: the same hub again gets the same answer and may tell a new
      // address (a hub moves); another dock key is refused, as the safety code covers the first (Reviewer, 22 Dec).
      if (row['used'] !== null) {
        const made = run({ sql: "SELECT peer_ca, peer_dock_key FROM docks WHERE id = ? AND state != 'undocked'", args: [dock] }).rows[0]
        if (!made || made['peer_ca'] !== peer.ca) throw new DockError(404, 'Used or run out')
        if (made['peer_dock_key'] !== peer.dockKey) throw new DockError(409, 'Another dock key')
        run({ sql: 'UPDATE docks SET peer_address = ? WHERE id = ?', args: [peer.address, dock] })
        return
      }
      const kept = Buffer.from(row['token_hash'] as Uint8Array)
      if (kept.length !== given.length || !crypto.timingSafeEqual(kept, given) || Number(row['expires']) <= now) throw new WrongToken()
      run({ sql: 'UPDATE dock_invites SET used = ? WHERE dock = ?', args: [now, dock] })
      run({ sql: "INSERT INTO docks (id, peer_address, peer_dock_key, peer_ca, role, state, first_epoch, created, waiting) VALUES (?, ?, ?, ?, 'sequencer', 'open', 1, ?, 1)", args: [dock, peer.address, peer.dockKey, peer.ca, now] })
      run({ sql: 'INSERT INTO dock_devices (dock, device, route) VALUES (?, ?, ?)', args: [dock, String(row['device']), crypto.randomBytes(16).toString('base64url')] })
      this.onNews()
    }).catch(async (error: unknown) => {
      // The count of tries stays even when the try is refused; ten wrong tokens end the invite.
      if (!(error instanceof DockError)) throw error
      await this.countHello(dock, now, error instanceof WrongToken)
      throw error instanceof WrongToken ? new DockError(404, 'Used or run out') : error
    })
  }

  private async countHello(dock: string, now: number, wrong: boolean) {
    const minute = Math.floor(now / 60_000)
    await this.db.batch([
      { sql: 'UPDATE dock_invites SET hellos = CASE WHEN minute = ? THEN hellos + 1 ELSE 1 END, minute = ?, wrong = wrong + ? WHERE dock = ?', args: [minute, minute, wrong ? 1 : 0, dock] },
      { sql: 'DELETE FROM dock_invites WHERE dock = ? AND used IS NULL AND wrong >= ?', args: [dock, WRONG_TOKENS] },
    ], 'write')
  }

  // The accepting side, once the other hub answered hello: the dock is made here (the other hub orders it, waiting for
  // the code), with the accepting device in it. The same link again finds it made; an undocked one is never made anew.
  // Written before hello (Reviewer, 22 Dec): `joining`, the pinned fingerprint and no key yet. Returns false when the
  // dock is already made (the same link again after a lost answer). An undocked one is never made anew.
  async join(dock: string, device: string, peer: { ca: string; address: string }): Promise<boolean> {
    if (OWN_ID.test(dock) || dock.startsWith('self-')) throw new DockError(400, 'Not a dock link')
    return this.tx((run) => {
      const row = run({ sql: 'SELECT state, peer_ca FROM docks WHERE id = ?', args: [dock] }).rows[0]
      if (row?.['state'] === 'undocked') throw new DockError(410, 'This dock was undocked here')
      if (row && row['peer_ca'] !== peer.ca) throw new DockError(409, 'Another hub holds this dock')
      // The same link on a second device of his would put it in the dock with no key: it joins as an added device.
      // A joining row whose device was signed out meanwhile has nobody left: the new device takes it over (Reviewer).
      const orphan = row?.['state'] === 'joining' && !run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ?', args: [dock] }).rows[0]
      if (row && !orphan && !run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ? AND device = ?', args: [dock, device] }).rows[0]) throw new DockError(409, 'This link was taken on another of your devices')
      if (!row) run({ sql: "INSERT INTO docks (id, peer_address, peer_dock_key, peer_ca, role, state, first_epoch, created, waiting) VALUES (?, ?, NULL, ?, 'follower', 'joining', 1, ?, 1)", args: [dock, peer.address, peer.ca, this.now()] })
      run({ sql: 'INSERT INTO dock_devices (dock, device, route) VALUES (?, ?, ?) ON CONFLICT (dock, device) DO NOTHING', args: [dock, device, crypto.randomBytes(16).toString('base64url')] })
      return !row || row['state'] === 'joining'
    })
  }

  // The answer to hello is in: the dock opens, waiting for the code.
  async joined(dock: string, dockKey: string) {
    // Its day starts now: tried while the other hub was off and taken late, it would otherwise be swept mid-code.
    await this.db.execute({ sql: "UPDATE docks SET peer_dock_key = ?, state = 'open', created = ? WHERE id = ? AND state = 'joining'", args: [dockKey, this.now(), dock] })
  }

  // The link is truly used or run out: the row was never a dock here, so it goes rather than being undocked.
  async notJoined(dock: string) {
    await this.db.batch([
      { sql: "DELETE FROM dock_devices WHERE dock = ? AND EXISTS (SELECT 1 FROM docks WHERE id = ? AND state = 'joining')", args: [dock, dock] },
      { sql: "DELETE FROM docks WHERE id = ? AND state = 'joining'", args: [dock] },
    ], 'write')
  }

  // The port the listener first had: the link and the other hub's kept address name it, so it never moves.
  async listenPort(): Promise<number | null> {
    const v = (await this.db.execute("SELECT value FROM meta WHERE key = 'port'")).rows[0]?.['value']
    return v === undefined ? null : Number(v)
  }

  // overwrite: only when he agreed to a port (VOCORUM_DOCK_PORT); otherwise the first one stays.
  async keepPort(port: number, overwrite = false) {
    await this.db.execute({ sql: `INSERT INTO meta (key, value) VALUES ('port', ?) ON CONFLICT (key) DO ${overwrite ? 'UPDATE SET value = excluded.value' : 'NOTHING'}`, args: [String(port)] })
  }

  // firstEpoch: the epoch of the first commit this dock will order (the inviting device's group is at it once the
  // other person's first device is in).
  async createDock(input: { id: string; peerAddress: string; peerDockKey: string; peerCa: string; role: 'sequencer' | 'follower'; firstEpoch: number }) {
    if (!Number.isSafeInteger(input.firstEpoch) || input.firstEpoch < 0) throw new DockError(400, 'Bad first epoch')
    await this.db.execute({ sql: "INSERT INTO docks (id, peer_address, peer_dock_key, peer_ca, role, state, first_epoch, created) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)", args: [input.id, input.peerAddress, input.peerDockKey, input.peerCa, input.role, input.firstEpoch, this.now()] })
  }

  // The other hub is back (its mail was taken, or its hello): what waits for it is not held by an old back-off.
  async peerBack(dock: string) {
    return (await this.db.execute({ sql: 'UPDATE docks SET out_tries = 0, out_next = 0 WHERE id = ? AND out_tries > 0', args: [dock] })).rowsAffected > 0
  }

  // Where the other hub of a dock is and which certificate it must show; null for a dock that is unknown or closed.
  async peer(dock: string): Promise<{ address: string; ca: string } | null> {
    const row = (await this.db.execute({ sql: "SELECT peer_address, peer_ca FROM docks WHERE id = ? AND state != 'undocked'", args: [dock] })).rows[0]
    if (!row || typeof row['peer_address'] !== 'string' || typeof row['peer_ca'] !== 'string') return null
    return { address: row['peer_address'], ca: row['peer_ca'] }
  }

  async known(dock: string) {
    return (await this.db.execute({ sql: 'SELECT 1 FROM docks WHERE id = ?', args: [dock] })).rows.length > 0
  }

  async isUndocked(dock: string) {
    return (await this.db.execute({ sql: "SELECT 1 FROM docks WHERE id = ? AND state = 'undocked'", args: [dock] })).rows.length > 0
  }

  // After a restore (Hub's backup.ts): the rows come back as `restored`, a new run starts, and each dock orders
  // nothing until its list was compared with the other hub's.
  async restoreDocks(rows: Array<Record<string, unknown>>) {
    await this.tx((run) => {
      for (const r of rows) {
        const undocked = r['state'] === 'undocked'
        run({
          sql: 'INSERT INTO docks (id, peer_address, peer_dock_key, peer_ca, role, state, first_epoch, created, undocked, waiting) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
          args: [String(r['id']), undocked ? null : (r['peer_address'] as string), undocked ? null : (r['peer_dock_key'] as string), undocked ? null : (r['peer_ca'] as string), String(r['role']), undocked ? 'undocked' : 'restored', Number(r['first_epoch'] ?? 0), Number(r['created']), (r['undocked'] as number | null) ?? null, r['waiting'] === 1 ? 1 : 0],
        })
        // A backup from before devices were listed has none: they join again as today.
        const devices = !undocked && Array.isArray(r['devices']) ? (r['devices'] as Array<Record<string, unknown>>) : []
        for (const v of devices) {
          const since = (x: unknown) => (typeof x === 'number' && Number.isSafeInteger(x) ? x : null)
          if (typeof v['device'] !== 'string' || typeof v['route'] !== 'string') continue
          run({ sql: 'INSERT INTO dock_devices (dock, device, route, since_repair, since_epoch) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', args: [String(r['id']), v['device'], v['route'], since(v['since_repair']), since(v['since_epoch'])] })
        }
      }
    })
    await this.newRun()
  }

  // A device of this hub's owner takes part in a dock: returns its route for the peer.
  async addDevice(dock: string, device: string) {
    return this.tx((run) => {
      this.state(run, dock)
      run({ sql: 'INSERT INTO dock_devices (dock, device, route) VALUES (?, ?, ?) ON CONFLICT (dock, device) DO NOTHING', args: [dock, device, crypto.randomBytes(16).toString('base64url')] })
      return String(run({ sql: 'SELECT route FROM dock_devices WHERE dock = ? AND device = ?', args: [dock, device] }).rows[0]!['route'])
    })
  }

  // A device signed out at the hub: its rows and its mail go, in every dock (Hub's hook, and the sweep at start).
  async removeDevice(device: string) {
    const key = (await this.db.execute({ sql: 'SELECT 1 FROM dock_keys WHERE device = ?', args: [device] })).rows.length > 0
    await this.db.batch([
      ...['dock_keys', 'dock_confirmers', 'dock_ids'].map((table) => ({ sql: `DELETE FROM ${table} WHERE device = ?`, args: [device] })),
      { sql: 'DELETE FROM dock_mail WHERE device = ?', args: [device] },
      { sql: 'DELETE FROM dock_devices WHERE device = ?', args: [device] },
      { sql: 'DELETE FROM dock_turns WHERE device = ?', args: [device] },
      { sql: 'DELETE FROM dock_welcomes WHERE device = ?', args: [device] },
      { sql: 'DELETE FROM dock_invites WHERE device = ? AND used IS NULL', args: [device] },
      // What only it told of goes, with the fault that made: a stolen device leaves nothing behind.
      { sql: "UPDATE docks SET fault = NULL, fault_by = NULL WHERE fault_by = ? OR (fault = 'lists differ' AND id IN (SELECT dock FROM dock_epochs WHERE told_by = ?))", args: [device, device] },
      { sql: 'DELETE FROM dock_epochs WHERE told_by = ?', args: [device] },
      // A restored self group waiting only for the device just signed out opens now (Hub, 22 Dec).
      { sql: "UPDATE docks SET state = 'open' WHERE role = 'self' AND state = 'restored' AND EXISTS (SELECT 1 FROM dock_devices v WHERE v.dock = docks.id) AND NOT EXISTS (SELECT 1 FROM dock_devices v WHERE v.dock = docks.id AND v.reported = 0)", args: [] },
    ], 'write')
    if (key) await this.db.emptyLog()
  }

  async devicesOf(dock: string) {
    return (await this.db.execute({ sql: 'SELECT device FROM dock_devices WHERE dock = ?', args: [dock] })).rows.map((r) => String(r['device']))
  }

  // A request of this device carried its store's `turn` (send, submit, ack): the highest is kept.
  async noteTurn(device: string, turn: number) {
    if (!Number.isSafeInteger(turn) || turn < 0) throw new DockError(400, 'Bad turn')
    await this.db.execute({ sql: 'INSERT INTO dock_turns (device, turn) VALUES (?, ?) ON CONFLICT (device) DO UPDATE SET turn = MAX(turn, excluded.turn)', args: [device, turn] })
  }

  async sweepDevices(signedIn: Set<string>) {
    const devices = (await this.db.execute('SELECT device FROM dock_devices UNION SELECT device FROM dock_welcomes UNION SELECT device FROM dock_turns UNION SELECT device FROM dock_invites WHERE used IS NULL UNION SELECT device FROM dock_keys UNION SELECT device FROM dock_confirmers UNION SELECT device FROM dock_ids')).rows.map((r) => String(r['device']))
    for (const device of devices) if (!signedIn.has(device)) await this.removeDevice(device)
    // Mail whose device has no route in that dock any more.
    await this.db.execute('DELETE FROM dock_mail WHERE NOT EXISTS (SELECT 1 FROM dock_devices d WHERE d.dock = dock_mail.dock AND d.device = dock_mail.device)')
  }

  private check(envelope: Envelope, dock: string) {
    if (envelope.v !== 1 || envelope.dock !== dock || !KINDS.has(envelope.kind)) throw new DockError(400, 'Bad envelope')
    const minEpoch = envelope.kind === 'welcome' ? -1 : 0
    if (!Number.isSafeInteger(envelope.epoch) || envelope.epoch < minEpoch || !Number.isSafeInteger(envelope.repair) || envelope.repair < 0) throw new DockError(400, 'Bad envelope')
    if (typeof envelope.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(envelope.nonce)) throw new DockError(400, 'Bad envelope')
    if (envelope.to !== 'group' && (!Array.isArray(envelope.to) || envelope.to.length === 0 || envelope.to.length > this.limits.routes || envelope.to.some((r) => typeof r !== 'string'))) throw new DockError(400, 'Bad envelope')
    if (envelope.confirm !== undefined && (typeof envelope.confirm !== 'string' || envelope.confirm.length > this.limits.confirmation)) throw new DockError(400, 'Bad envelope')
    if (typeof envelope.body !== 'string') throw new DockError(400, 'Bad envelope')
    const body = Buffer.from(envelope.body, 'base64')
    if (body.length === 0 || body.length > this.limits.body) throw new DockError(413, 'Too large')
    // Padded to 256 bytes, then powers of two: any other length was not padded.
    if (body.length < 256 || (body.length & (body.length - 1)) !== 0) throw new DockError(400, 'Not padded')
    return body
  }

  // Stores one copy per own device in the dock (or the routes named); a nonce already there stores nothing.
  private store(run: Run, dock: string, envelope: Envelope, body: Buffer) {
    const devices = run({
      sql: `SELECT device, route FROM dock_devices WHERE dock = ?${envelope.kind === 'commit' ? ' AND (since_repair IS NULL OR (since_repair, since_epoch) < (?, ?))' : ''}`,
      args: [dock, ...(envelope.kind === 'commit' ? [envelope.repair, envelope.epoch] : [])],
    }).rows
    const targets = envelope.to === 'group' ? devices : devices.filter((d) => (envelope.to as string[]).includes(String(d['route'])))
    if (targets.length === 0) return 0
    const control = CONTROL.has(envelope.kind)
    let fresh = targets.filter((t) => !run({ sql: 'SELECT 1 FROM dock_mail WHERE dock = ? AND device = ? AND nonce = ?', args: [dock, String(t['device']), envelope.nonce] }).rows[0])
    if (fresh.length === 0) return 0
    this.onNews()
    const at = this.now()
    const waiting = new Map(run({ sql: 'SELECT device, COUNT(*) AS n, SUM(size) AS bytes, MIN(received) AS oldest FROM dock_mail INDEXED BY dock_mail_waiting WHERE dock = ? AND control = ? AND acked IS NULL GROUP BY device', args: [dock, control ? 1 : 0] }).rows
      .map((r) => [String(r['device']), { n: Number(r['n']), bytes: Number(r['bytes']), away: Number(r['oldest']) < at - this.limits.awayMs }]))
    // No room: a device long away loses its place, as it would after `holdMs`. If none is, nothing is taken.
    const giveUp = (device: string | undefined) => {
      if (device === undefined || !waiting.get(device)?.away) throw new DockError(507, 'Mailbox full')
      this.leave(run, dock, device)
      waiting.delete(device)
      fresh = fresh.filter((t) => String(t['device']) !== device)
    }
    const most = control ? this.limits.controlItems : this.limits.waitingItems
    for (const t of [...fresh]) if ((waiting.get(String(t['device']))?.n ?? 0) + 1 > most) giveUp(String(t['device']))
    const bytes = () => [...waiting.values()].reduce((sum, w) => sum + w.bytes, 0) + body.length * fresh.length
    while (bytes() > this.limits.waitingBytes) giveUp([...waiting].filter(([, w]) => w.away).sort((a, b) => b[1].bytes - a[1].bytes)[0]?.[0])
    for (const t of fresh) {
      run({
        sql: 'INSERT INTO dock_mail (dock, device, kind, control, alert, repair, epoch, nonce, size, received, confirm, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [dock, String(t['device']), envelope.kind, control ? 1 : 0, envelope.alert === true && envelope.kind === 'app' ? 1 : 0, envelope.repair, envelope.epoch, envelope.nonce, body.length, at, envelope.confirm ?? null, body],
      })
    }
    // Taken nonces kept: at most so many per dock, the oldest going first.
    const kept = Number(run({ sql: 'SELECT COUNT(*) AS n FROM dock_mail WHERE dock = ? AND acked IS NOT NULL', args: [dock] }).rows[0]!['n'])
    if (kept > this.limits.keptNonces) {
      run({ sql: 'DELETE FROM dock_mail WHERE seq IN (SELECT seq FROM dock_mail WHERE dock = ? AND acked IS NOT NULL ORDER BY acked, seq LIMIT ?)', args: [dock, kept - this.limits.keptNonces] })
    }
    return fresh.length
  }

  // The device's place in this dock goes, with its mail: it is told so when it asks (`mail`), and joins again.
  private leave(run: Run, dock: string, device: string) {
    run({ sql: 'DELETE FROM dock_mail WHERE dock = ? AND device = ?', args: [dock, device] })
    run({ sql: 'DELETE FROM dock_devices WHERE dock = ? AND device = ?', args: [dock, device] })
  }

  // A dock made by an invite waits for the code: until its first Welcome (0, -1) is taken, both hubs let through only
  // safety-code steps, that Welcome and undock (Hub, 22 Dec).
  private notWaiting(run: Run, dock: string, envelope: Envelope) {
    this.state(run, dock)
    const waiting = run({ sql: 'SELECT waiting FROM docks WHERE id = ?', args: [dock] }).rows[0]?.['waiting'] === 1
    if (!waiting) return
    const first = envelope.kind === 'welcome' && envelope.repair === 0 && envelope.epoch === -1
    if (envelope.kind !== 'sas' && !first) throw new DockError(422, 'Waiting for the safety code')
    if (envelope.alert === true) throw new DockError(400, 'Nothing alerts before the safety code')
    if (envelope.kind === 'sas' && Number(run({ sql: "SELECT COUNT(*) AS n FROM dock_mail WHERE dock = ? AND kind = 'sas' AND acked IS NULL", args: [dock] }).rows[0]!['n']) + Number(run({ sql: 'SELECT COUNT(*) AS n FROM dock_outbox WHERE dock = ?', args: [dock] }).rows[0]!['n']) >= WAITING_ITEMS) throw new DockError(507, 'Too many steps before the code')
  }

  private inDock(run: Run, dock: string, device: string) {
    if (!run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ? AND device = ?', args: [dock, device] }).rows[0]) throw new DockError(404, 'Not in this dock')
  }

  // Mail into this hub for its own devices that orders nothing: messages, receipts, safety-code steps and contests,
  // from the peer hub or from one of its own devices for its others. Commits and Welcomes go through `submit`.
  async deliver(dock: string, envelope: Envelope): Promise<{ stored: number }> {
    const body = this.check(envelope, dock)
    if (envelope.kind === 'commit' || envelope.kind === 'welcome') throw new DockError(400, 'Commits go through submit')
    return this.tx((run) => {
      this.notWaiting(run, dock, envelope)
      return { stored: this.store(run, dock, envelope, body) }
    })
  }

  // From one of this hub's devices, not a change: stored for this hub's other devices and queued for the peer in one
  // step; if either does not fit, neither happens. The sender gets no copy of its own.
  async fromDevice(dock: string, device: string, envelope: Envelope): Promise<{ stored: number }> {
    const body = this.check(envelope, dock)
    if (envelope.kind === 'commit' || envelope.kind === 'welcome') throw new DockError(400, 'Commits go through submit')
    return this.tx((run) => {
      this.notWaiting(run, dock, envelope)
      this.inDock(run, dock, device)
      const others = run({ sql: 'SELECT route FROM dock_devices WHERE dock = ? AND device != ?', args: [dock, device] }).rows.map((r) => String(r['route']))
      // Only mail for the whole group has a copy here, for this hub's other devices; `to` names the peer's routes.
      const stored = others.length > 0 && envelope.to === 'group' ? this.store(run, dock, { ...envelope, to: others }, body) : 0
      this.queue(run, dock, envelope, body)
      return { stored }
    })
  }

  // To the peer hub, kept in strict order until it answers (section 11, rule 6).
  async queueForPeer(dock: string, envelope: Envelope) {
    const body = this.check(envelope, dock)
    await this.tx((run) => {
      this.state(run, dock)
      this.queue(run, dock, envelope, body)
    })
  }

  private queue(run: Run, dock: string, envelope: Envelope, body: Buffer) {
    // The self group has no other hub: its mail would only fill the outbox until the group stopped.
    if (run({ sql: "SELECT 1 FROM docks WHERE id = ? AND role = 'self'", args: [dock] }).rows[0]) return
    const control = CONTROL.has(envelope.kind)
    const waiting = run({ sql: 'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM dock_outbox WHERE dock = ? AND control = ?', args: [dock, control ? 1 : 0] }).rows[0]!
    if (run({ sql: 'SELECT 1 FROM dock_outbox WHERE dock = ? AND nonce = ?', args: [dock, envelope.nonce] }).rows[0]) return
    if (Number(waiting['n']) + 1 > (control ? this.limits.controlItems : this.limits.waitingItems) || Number(waiting['bytes']) + body.length > this.limits.waitingBytes) throw new DockError(507, 'Outbox full')
    // Field by field: whatever else a device wrote beside them is not the other hub's to see.
    const { kind, repair, epoch, to, nonce, alert, confirm } = envelope
    const named: Envelope = { v: 1, dock, kind, repair, epoch, to, nonce, ...(alert === true && { alert }), ...(confirm !== undefined && { confirm }), body: envelope.body }
    run({ sql: 'INSERT INTO dock_outbox (dock, nonce, control, size, envelope) VALUES (?, ?, ?, ?, ?)', args: [dock, nonce, control ? 1 : 0, body.length, Buffer.from(JSON.stringify(named))] })
  }

  // A commit or a repair's Welcome, from one of this hub's devices or from the peer hub. On the ordering hub it is
  // taken, stored for this hub's devices and queued for the peer in one step: if any part does not fit, nothing is
  // taken. The hash is the body's own. On the other hub it is only passed on: to the ordering hub if it came from a
  // device here, to the devices here if it came from the ordering hub (which took it). This hub keeps the list too:
  // it is what the ordering hub compares with after a restore (6.5).
  //
  // `welcome`: from one of this hub's devices only, beside an add commit: the Welcome and the signed-in device of
  // this hub it is for (the caller checks that device is signed in). Kept aside, let out when the hash is taken.
  async submit(dock: string, envelope: Envelope, from: { device: string } | 'peer', welcome?: { device: string; nonce: string; body: string }): Promise<{ accepted: boolean; hash: string } | { forwarded: true }> {
    const body = this.check(envelope, dock)
    if (envelope.kind !== 'commit' && envelope.kind !== 'welcome') throw new DockError(400, 'Not a commit')
    if ((envelope.kind === 'welcome') !== (envelope.epoch === -1)) throw new DockError(400, 'Bad envelope')
    const hash = bodyHash(body)
    const aside = welcome ? this.checkWelcome(dock, envelope, from, welcome) : undefined
    return this.tx((run) => {
      if (aside) run({ sql: 'INSERT INTO dock_welcomes (dock, hash, repair, epoch, device, nonce, at, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', args: [dock, hash, envelope.repair, envelope.epoch, aside.device, aside.nonce, this.now(), aside.body] })
      const dockRow = this.state(run, dock, ['open', 'restored'])
      this.notWaiting(run, dock, envelope)
      const first = envelope.kind === 'welcome' && envelope.repair === 0 && envelope.epoch === -1
      // The first Welcome (rule 7) only while the dock is open and has taken nothing: after a restore the list is
      // empty again, so a restored hub takes none, on either side.
      if (first && dockRow.state !== 'open') throw new DockError(409, 'Restored: comparing lists')
      // Only the inviting person's device makes the first group: the ordering hub takes it from its own device only,
      // the other hub never lets one of its own devices send it (Hub, 22 Dec).
      if (first && (dockRow.role === 'sequencer') === (from === 'peer')) throw new DockError(422, 'The first Welcome comes from the inviting side')
      if (first && run({ sql: 'SELECT 1 FROM dock_epochs WHERE dock = ? AND NOT (repair = 0 AND epoch = -1)', args: [dock] }).rows[0]) throw new DockError(422, 'The dock has begun')
      // A device signed in but outside the dock could use up the next epoch with rubbish.
      if (from !== 'peer') this.inDock(run, dock, from.device)
      if (dockRow.role === 'follower') {
        if (from !== 'peer') {
          this.queue(run, dock, envelope, body)
          // Given again after its commit came back (the device kept it): let out now, or deleted if another was taken.
          const known = run({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, envelope.repair, envelope.epoch] }).rows[0]
          if (known) this.release(run, dock, envelope.repair, envelope.epoch, String(known['hash']))
        } else {
          this.store(run, dock, envelope, body)
          run({ sql: 'INSERT INTO dock_epochs (dock, repair, epoch, hash, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', args: [dock, envelope.repair, envelope.epoch, hash, this.now()] })
          const kept = run({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, envelope.repair, envelope.epoch] }).rows[0]
          if (String(kept?.['hash']) !== hash) this.disagrees(run, dock, 'the ordering hub took two changes for one epoch', null)
          else {
            this.release(run, dock, envelope.repair, envelope.epoch, hash)
            if (first) run({ sql: 'UPDATE docks SET waiting = 0 WHERE id = ?', args: [dock] })
          }
        }
        return { forwarded: true as const }
      }
      const taken = this.take(run, dock, dockRow, envelope.repair, envelope.epoch, hash, from === 'peer' ? null : from.device)
      // Also when it was taken before: after a restore this hub may know it from the list only, and nobody here has it.
      if (taken === hash) {
        this.store(run, dock, envelope, body)
        this.queue(run, dock, envelope, body)
      }
      this.release(run, dock, envelope.repair, envelope.epoch, taken)
      return { accepted: taken === hash, hash: taken }
    })
  }

  private checkWelcome(dock: string, envelope: Envelope, from: { device: string } | 'peer', w: { device: string; nonce: string; body: string }) {
    if (from === 'peer' || envelope.kind !== 'commit') throw new DockError(400, 'A Welcome goes beside an own commit only')
    if (typeof w.device !== 'string' || w.device.length === 0 || w.device.length > 200) throw new DockError(400, 'Bad Welcome')
    const body = this.check({ ...envelope, kind: 'welcome', epoch: -1, to: 'group', nonce: w.nonce, body: w.body, confirm: undefined }, dock)
    return { device: w.device, nonce: w.nonce, body }
  }

  // The change (repair, epoch) was taken with this hash: its Welcomes go out, after the commit was stored for the
  // others. Each device gets a new place, so the Welcome is the first thing in its box: one that joins again as a new
  // device cannot read what waited for the old one. Given again later, it already has that place, and what came since
  // stays. Welcomes for another hash or an earlier change go.
  private release(run: Run, dock: string, repair: number, epoch: number, hash: string) {
    const rows = run({ sql: 'SELECT device, nonce, body FROM dock_welcomes WHERE dock = ? AND repair = ? AND epoch = ? AND hash = ?', args: [dock, repair, epoch, hash] }).rows
    for (const r of rows) {
      const device = String(r['device'])
      if (run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ? AND device = ? AND (since_repair, since_epoch) >= (?, ?)', args: [dock, device, repair, epoch] }).rows[0]) continue
      const route = crypto.randomBytes(16).toString('base64url')
      this.leave(run, dock, device)
      run({ sql: 'INSERT INTO dock_devices (dock, device, route, since_repair, since_epoch) VALUES (?, ?, ?, ?, ?)', args: [dock, device, route, repair, epoch] })
      const body = Buffer.from(r['body'] as Uint8Array)
      this.store(run, dock, { v: 1, dock, kind: 'welcome', repair, epoch, to: [route], nonce: String(r['nonce']), body: body.toString('base64') }, body)
    }
    run({ sql: 'DELETE FROM dock_welcomes WHERE dock = ? AND (repair, epoch) <= (?, ?)', args: [dock, repair, epoch] })
  }

  // 409 is for what passes (restored, behind a device, out of step); 422 for a change that came too late or out of
  // its group, which never becomes right: the other hub drops it and tells the device, and its line goes on.
  // The ordering hub's rule: the first change for (repair, epoch) is taken; the same hash again is taken again (an
  // answer can get lost); any other is told which one was. Returns the taken hash.
  private take(run: Run, dock: string, d: ReturnType<DockStore['state']>, repair: number, epoch: number, hash: string, by: string | null) {
    const existing = run({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, repair, epoch] }).rows[0]
    if (existing) {
      // One device told it, and now gives its body: the hub hands it out, so it is no longer that device's word, once
      // nothing before it still is (Hub, 22 Dec). A made-up change has no body and stays the device's word.
      if (String(existing['hash']) === hash) {
        const earlier = run({ sql: 'SELECT 1 FROM dock_epochs WHERE dock = ? AND told_by IS NOT NULL AND (repair < ? OR (repair = ? AND epoch < ?))', args: [dock, repair, repair, epoch] }).rows[0]
        if (!earlier) run({ sql: 'UPDATE dock_epochs SET told_by = NULL WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, repair, epoch] })
      }
      return String(existing['hash'])
    }
    // A restored hub, or one behind its own device, does not know what it took: nothing new until it does. A fault
    // (lists that disagree) is left by a repair, so a repair is taken then.
    if (d.state === 'restored') throw new DockError(409, 'Restored: comparing lists')
    // A repair with a number above what any device names clashes with nothing, so it is taken then too.
    const ahead = this.ahead(run, dock)
    if (ahead.length > 0 && !(epoch === -1 && ahead.every((t) => repair > t.repair))) throw new DockError(409, 'Behind a device: catching up')
    if (d.fault && epoch !== -1) throw new DockError(409, 'Out of step')
    const highestRow = run({ sql: 'SELECT MAX(repair) AS r FROM dock_epochs WHERE dock = ? AND epoch = -1', args: [dock] }).rows[0]?.['r']
    const highest = highestRow === null || highestRow === undefined ? 0 : Number(highestRow)
    if (epoch === -1 && repair === 0) {
      // The first Welcome (rule 7): the dock has taken nothing (checked in submit); taken once, like a repair.
    } else if (epoch === -1) {
      if (repair <= highest) throw new DockError(422, 'Repair number not higher')
      if (repair > highest + this.limits.repairAhead) throw new DockError(409, 'Repair number too far ahead')
    } else {
      if (repair !== highest) throw new DockError(422, 'Another repair number')
      const last = run({ sql: 'SELECT MAX(epoch) AS e FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch >= 0', args: [dock, repair] }).rows[0]?.['e']
      // A repaired group is at epoch 1 once its Welcome is out; the first group at the epoch given when docking.
      const next = last !== null && last !== undefined ? Number(last) + 1 : repair === 0 ? d.firstEpoch : 1
      if (epoch !== next) throw new DockError(422, 'Epoch out of order')
    }
    // A change of another device built on what one told settles it. Its own change on top is still only its word.
    run({ sql: 'UPDATE dock_epochs SET told_by = NULL WHERE dock = ? AND told_by IS NOT NULL AND told_by IS NOT ?', args: [dock, by] })
    const told = run({ sql: 'SELECT 1 FROM dock_epochs WHERE dock = ? AND told_by IS NOT NULL', args: [dock] }).rows.length > 0
    run({ sql: 'INSERT INTO dock_epochs (dock, repair, epoch, hash, at, told_by) VALUES (?, ?, ?, ?, ?, ?)', args: [dock, repair, epoch, hash, this.now(), told ? by : null] })
    if (epoch === -1) run({ sql: 'UPDATE docks SET fault = NULL, fault_by = NULL, waiting = 0 WHERE id = ?', args: [dock] })
    return hash
  }

  // Whether a change comes after all this hub knows. An unknown one from before that holds nothing up: a restored hub
  // does not have the oldest ones, and a device back after a repair still names one of the group before it.
  private after(run: Run, dock: string, t: Taken) {
    const last = run({ sql: 'SELECT repair, epoch FROM dock_epochs WHERE dock = ? ORDER BY repair DESC, epoch DESC LIMIT 1', args: [dock] }).rows[0]
    return !last || t.repair > Number(last['repair']) || (t.repair === Number(last['repair']) && t.epoch > Number(last['epoch']))
  }

  // The changes devices here name that this hub does not know yet.
  private ahead(run: Run, dock: string): Taken[] {
    return run({ sql: 'SELECT ahead FROM dock_devices WHERE dock = ? AND ahead IS NOT NULL', args: [dock] }).rows.map((r) => JSON.parse(String(r['ahead'])) as Taken)
  }

  // What waits for a device, in the order it came, up to 4 MB an answer. Commits do not go before older messages: a
  // device back after a few days would be past the epochs those can still be read in. A cursor from another run reads
  // from the start.
  async mail(dock: string, device: string, cursor: { run?: string; after?: number } = {}, limit = 100): Promise<{ run: string; items: MailItem[]; more: boolean; seen: number; refused: Array<{ nonce: string; status: number; at: number }> }> {
    const read = await this.tx((run) => {
      this.state(run, dock)
      this.inDock(run, dock, device)
      const after = cursor.run === this.runId ? (cursor.after ?? 0) : 0
      const max = Math.min(Math.max(limit, 1), 500)
      const heads = run({ sql: 'SELECT seq, size FROM dock_mail WHERE dock = ? AND device = ? AND acked IS NULL AND seq > ? ORDER BY seq LIMIT ?', args: [dock, device, after, max + 1] }).rows
      const pick: number[] = []
      let bytes = 0
      for (const h of heads.slice(0, max)) {
        if (pick.length > 0 && bytes + Number(h['size']) > this.limits.answerBytes) break
        bytes += Number(h['size'])
        pick.push(Number(h['seq']))
      }
      const more = heads.length > pick.length
      const items = pick.map((seq) => {
        const r = run({ sql: 'SELECT seq, kind, alert, repair, epoch, nonce, received, confirm, body FROM dock_mail WHERE seq = ?', args: [seq] }).rows[0]!
        const item: MailItem = { seq, kind: String(r['kind']), repair: Number(r['repair']), epoch: Number(r['epoch']), nonce: String(r['nonce']), alert: r['alert'] === 1, body: Buffer.from(r['body'] as Uint8Array).toString('base64'), received: Number(r['received']) }
        if (r['confirm'] !== null) item.confirm = String(r['confirm'])
        return item
      })
      const seen = Number(run({ sql: 'SELECT turn FROM dock_turns WHERE device = ?', args: [device] }).rows[0]?.['turn'] ?? 0)
      const refused = run({ sql: 'SELECT nonce, status, at FROM dock_refused WHERE dock = ? ORDER BY at DESC LIMIT 100', args: [dock] }).rows.map((r) => ({ nonce: String(r['nonce']), status: Number(r['status']), at: Number(r['at']) }))
      return { run: this.runId, items, more, seen, refused }
    })
    // Its cursor is a number of this file. Mail read before the disk has it, and lost in a power cut, gives its number to
    // the next one, which the device would never ask for.
    if (read.items.length) await settled()
    return read
  }

  // Taken by the device up to seq. The blob goes at once; the nonce stays so a late second try is not delivered
  // again. `read` marks those messages read on every device of this dock.
  async ack(dock: string, device: string, cursor: { run: string; seq: number; read?: boolean }) {
    if (cursor.run !== this.runId) throw new DockError(409, 'Another run')
    await this.tx((run) => {
      const nonces = cursor.read === true ? run({ sql: 'SELECT nonce FROM dock_mail WHERE dock = ? AND device = ? AND seq <= ? AND acked IS NULL', args: [dock, device, cursor.seq] }).rows.map((r) => String(r['nonce'])) : []
      run({ sql: 'UPDATE dock_mail SET body = NULL, acked = ? WHERE dock = ? AND device = ? AND seq <= ? AND acked IS NULL', args: [this.now(), dock, device, cursor.seq] })
      this.markRead(run, dock, nonces)
    })
  }

  // The person read these messages on some device (now, or long after taking them): no device is alerted for them.
  async read(dock: string, nonces: string[], device?: string) {
    if (nonces.length > 500) throw new DockError(400, 'Too many')
    await this.tx((run) => {
      if (device !== undefined) this.inDock(run, dock, device)
      this.markRead(run, dock, nonces)
    })
  }

  private markRead(run: Run, dock: string, nonces: string[]) {
    for (const nonce of nonces) run({ sql: 'UPDATE dock_mail SET read = ? WHERE dock = ? AND nonce = ? AND read IS NULL', args: [this.now(), dock, nonce] })
  }

  // Mail with an alert mark this device has not taken and no device has read: what the owed alerts ask first.
  async owesAlert(dock: string, device: string) {
    const row = (await this.db.execute({ sql: "SELECT 1 FROM dock_mail m JOIN docks d ON d.id = m.dock WHERE m.dock = ? AND m.device = ? AND m.alert = 1 AND m.acked IS NULL AND m.read IS NULL AND d.state != 'undocked' LIMIT 1", args: [dock, device] })).rows[0]
    return Boolean(row)
  }

  // The changes this hub has taken or learnt, oldest first: for the comparison between hubs (6.5) and for devices.
  async epochList(dock: string): Promise<Taken[]> {
    const rows = (await this.db.execute({ sql: 'SELECT repair, epoch, hash FROM dock_epochs WHERE dock = ? ORDER BY repair, epoch', args: [dock] })).rows
    return rows.map((r) => ({ repair: Number(r['repair']), epoch: Number(r['epoch']), hash: String(r['hash']) }))
  }

  // A device of this hub, fetching mail, says which change it merged last. A hub that does not have it is behind.
  async reportPosition(dock: string, device: string, last: Taken): Promise<{ behind: boolean; fault: boolean }> {
    this.checkTaken(last)
    return this.tx((run) => {
      this.state(run, dock)
      this.inDock(run, dock, device)
      const known = run({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, last.repair, last.epoch] }).rows[0]
      if (known && String(known['hash']) !== last.hash) this.disagrees(run, dock, 'list differs from a device', device)
      run({ sql: 'UPDATE dock_devices SET ahead = ? WHERE dock = ? AND device = ?', args: [!known && this.after(run, dock, last) ? JSON.stringify({ repair: last.repair, epoch: last.epoch, hash: last.hash }) : null, dock, device] })
      const row = run({ sql: 'SELECT fault FROM docks WHERE id = ?', args: [dock] }).rows[0]!
      return { behind: this.ahead(run, dock).length > 0, fault: Boolean(row['fault']) }
    })
  }

  // The lists differ. By one device's word alone it lasts as long as that device is signed in; the other hub's word
  // stands above it.
  private disagrees(run: Run, dock: string, fault: string, device: string | null) {
    run({ sql: 'UPDATE docks SET fault = ?, fault_by = ? WHERE id = ? AND (fault IS NULL OR ? IS NULL)', args: [fault, device, dock, device] })
  }

  private checkTaken(t: Taken) {
    if (!Number.isSafeInteger(t.repair) || t.repair < 0 || !Number.isSafeInteger(t.epoch) || t.epoch < -1 || !/^[A-Za-z0-9_-]{43}$/.test(t.hash)) throw new DockError(400, 'Bad list')
  }

  // Learns a list of taken changes, from one of its own devices or from the other hub (6.5). The longer list counts
  // only if the shorter one is its beginning: a change already known must match, a new one must follow the last.
  // The other hub's list, once learnt, ends the `restored` state.
  async learn(dock: string, list: Taken[], from: 'device' | 'peer', device?: string): Promise<{ added: number }> {
    for (const t of list) this.checkTaken(t)
    let differs = false
    const added = await this.tx((run) => {
      const { state } = this.state(run, dock)
      // While open, and not behind one of its devices, the hub is what knows: a device's list adds nothing and faults
      // nothing; that device alone gets 409 (Hub, 22 Dec).
      const behind = Boolean(run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ? AND ahead IS NOT NULL', args: [dock] }).rows[0])
      const mayAdd = from === 'peer' || state === 'restored' || behind
      const refuse = () => new DockError(409, 'This hub knows its list')
      let added = 0
      for (const t of list) {
        const existing = run({ sql: 'SELECT hash FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = ?', args: [dock, t.repair, t.epoch] }).rows[0]
        if (existing) {
          if (String(existing['hash']) !== t.hash && !mayAdd) throw refuse()
          if (String(existing['hash']) !== t.hash) differs = true
          if (differs) break
          // Another one says the same: no longer one device's word.
          run({ sql: 'UPDATE dock_epochs SET told_by = NULL WHERE dock = ? AND repair = ? AND epoch = ? AND told_by IS NOT ?', args: [dock, t.repair, t.epoch, device ?? null] })
          continue
        }
        const highestRow = run({ sql: 'SELECT MAX(repair) AS r FROM dock_epochs WHERE dock = ?', args: [dock] }).rows[0]?.['r']
        const empty = highestRow === null || highestRow === undefined
        const highest = empty ? -1 : Number(highestRow)
        // An older repair's entry this hub lacks contradicts nothing; it is not kept.
        if (!empty && t.repair < highest) continue
        // Nor what began that repair, or the dock: a device added later never saw it.
        if (!empty && t.repair === highest && t.epoch === -1) continue
        // Nor an epoch of the same repair before the first one known: a device added later told first (Hub, 22 Dec).
        const firstRow = run({ sql: 'SELECT MIN(epoch) AS e FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch >= 0', args: [dock, t.repair] }).rows[0]?.['e']
        if (t.epoch >= 0 && firstRow !== null && firstRow !== undefined && t.epoch < Number(firstRow)) continue
        if (t.repair > Math.max(highest, 0) + this.limits.repairAhead) throw new DockError(400, 'Bad list')
        const lastRow = run({ sql: 'SELECT MAX(epoch) AS e FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch >= 0', args: [dock, t.repair] }).rows[0]?.['e']
        const hasWelcome = Boolean(run({ sql: 'SELECT 1 FROM dock_epochs WHERE dock = ? AND repair = ? AND epoch = -1', args: [dock, t.repair] }).rows[0])
        const follows = t.epoch === -1
          ? empty || t.repair > highest
          : lastRow !== null && lastRow !== undefined ? t.epoch === Number(lastRow) + 1 : empty || (t.repair === highest && (!hasWelcome || t.epoch === 1))
        if (!mayAdd) throw refuse()
        if (!follows) {
          differs = true
          break
        }
        run({ sql: 'INSERT INTO dock_epochs (dock, repair, epoch, hash, at, told_by) VALUES (?, ?, ?, ?, ?, ?)', args: [dock, t.repair, t.epoch, t.hash, this.now(), device ?? null] })
        added++
      }
      if (differs) {
        this.disagrees(run, dock, 'lists differ', device ?? null)
        return 0
      }
      for (const r of run({ sql: 'SELECT device, ahead FROM dock_devices WHERE dock = ? AND ahead IS NOT NULL', args: [dock] }).rows) {
        if (!this.after(run, dock, JSON.parse(String(r['ahead'])) as Taken)) run({ sql: 'UPDATE dock_devices SET ahead = NULL WHERE dock = ? AND device = ?', args: [dock, String(r['device'])] })
      }
      if (from === 'peer') run({ sql: "UPDATE docks SET state = 'open' WHERE id = ? AND state = 'restored'", args: [dock] })
      // The self group has no other hub: it opens once every one of its devices has told its last change.
      if (from === 'device' && device !== undefined) {
        run({ sql: 'UPDATE dock_devices SET reported = 1 WHERE dock = ? AND device = ?', args: [dock, device] })
        if (!run({ sql: 'SELECT 1 FROM dock_devices WHERE dock = ? AND reported = 0', args: [dock] }).rows[0]) run({ sql: "UPDATE docks SET state = 'open' WHERE id = ? AND state = 'restored' AND role = 'self'", args: [dock] })
      }
      return added
    })
    if (differs) throw new DockError(409, 'Out of step')
    return { added }
  }

  // The oldest mail of each dock whose wait is over: one at a time per dock, so the order holds.
  async dueForPeer(limit = 20) {
    const rows = (await this.db.execute({
      // From the docks, so each line's head is one look in (dock, seq), not one per waiting row (Hub, 22 Dec).
      sql: `SELECT o.dock, o.nonce, o.envelope, d.out_tries AS tries FROM docks d
        JOIN dock_outbox o ON o.seq = (SELECT MIN(seq) FROM dock_outbox WHERE dock = d.id)
        WHERE d.state != 'undocked' AND d.out_next <= ?
        ORDER BY o.seq LIMIT ?`,
      args: [this.now(), limit],
    })).rows
    return rows.map((r) => ({ dock: String(r['dock']), nonce: String(r['nonce']), tries: Number(r['tries']), envelope: JSON.parse(Buffer.from(r['envelope'] as Uint8Array).toString()) as Envelope }))
  }

  async sentToPeer(dock: string, nonce: string) {
    await this.db.batch([
      { sql: 'DELETE FROM dock_outbox WHERE dock = ? AND nonce = ?', args: [dock, nonce] },
      { sql: 'UPDATE docks SET out_tries = 0, out_next = 0 WHERE id = ?', args: [dock] },
    ], 'write')
  }

  // The other hub did not take it. A refusal that will not change (400, 413, 422) drops that mail and is kept for the
  // sending device to see; 410 closes the dock; anything else waits, per dock, up to 15 minutes, and never ends.
  async peerFailed(dock: string, nonce: string, status?: number): Promise<'dropped' | 'undocked' | 'waits'> {
    if (status === 400 || status === 413 || status === 422) {
      await this.db.batch([
        { sql: 'DELETE FROM dock_outbox WHERE dock = ? AND nonce = ?', args: [dock, nonce] },
        { sql: 'INSERT INTO dock_refused (dock, nonce, status, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', args: [dock, nonce, status, this.now()] },
        { sql: 'UPDATE docks SET out_tries = 0, out_next = 0 WHERE id = ?', args: [dock] },
      ], 'write')
      return 'dropped'
    }
    if (status === 410) {
      await this.undock(dock)
      return 'undocked'
    }
    const row = (await this.db.execute({ sql: 'SELECT out_tries FROM docks WHERE id = ?', args: [dock] })).rows[0]
    if (!row) return 'waits'
    const tries = Number(row['out_tries']) + 1
    const delay = Math.min(OUTBOX_MAX_DELAY_MS, 1000 * 2 ** Math.min(tries, 20))
    await this.db.execute({ sql: 'UPDATE docks SET out_tries = ?, out_next = ? WHERE id = ?', args: [tries, this.now() + delay, dock] })
    return 'waits'
  }

  // What the other hub refused for good, for the devices to show and resend differently.
  async refused(dock: string) {
    return (await this.db.execute({ sql: 'SELECT nonce, status, at FROM dock_refused WHERE dock = ? ORDER BY at', args: [dock] })).rows.map((r) => ({ nonce: String(r['nonce']), status: Number(r['status']), at: Number(r['at']) }))
  }

  // Undock: nothing more is taken or passed on, queued mail and epochs go at once, also from the WAL file. The row
  // stays, without the peer.
  async undock(dock: string) {
    this.onNews()
    await this.db.batch([
      { sql: "UPDATE docks SET state = 'undocked', undocked = ?, peer_address = NULL, peer_dock_key = NULL, peer_ca = NULL WHERE id = ? AND state != 'undocked'", args: [this.now(), dock] },
      { sql: 'DELETE FROM dock_mail WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_outbox WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_refused WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_devices WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_epochs WHERE dock = ?', args: [dock] },
      { sql: 'DELETE FROM dock_welcomes WHERE dock = ?', args: [dock] },
    ], 'write')
    await this.db.emptyLog()
  }

  // Taken nonces after 30 days. Mail nobody took after 30 days: that device loses its route in that dock in the same
  // step, so it is told to join again instead of getting later mail it cannot read. Returns those devices.
  async sweep(): Promise<Array<{ dock: string; device: string }>> {
    const now = this.now()
    // A dock still waiting for the code after a day: the other side never came (Hub, 22 Dec).
    for (const r of (await this.db.execute({ sql: "SELECT id FROM docks WHERE waiting = 1 AND state != 'undocked' AND created < ?", args: [now - INVITE_MS] })).rows) await this.undock(String(r['id']))
    return this.tx((run) => {
      run({ sql: 'DELETE FROM dock_mail WHERE acked IS NOT NULL AND acked < ?', args: [now - this.limits.keptNonceMs] })
      const away = run({ sql: 'SELECT DISTINCT dock, device FROM dock_mail WHERE acked IS NULL AND received < ?', args: [now - this.limits.holdMs] }).rows.map((r) => ({ dock: String(r['dock']), device: String(r['device']) }))
      for (const a of away) this.leave(run, a.dock, a.device)
      run({ sql: 'DELETE FROM dock_refused WHERE at < ?', args: [now - this.limits.keptNonceMs] })
      run({ sql: 'DELETE FROM dock_invites WHERE expires < ?', args: [now] })
      return away
    })
  }

  // What backups and copies may take: the docks only, never mail, routes or epochs (Hub writes backup.ts).
  // For the owner's devices: which docks there are, how they stand, and a fault if the lists differ.
  async list() {
    return (await this.db.execute("SELECT id, role, state, fault, waiting FROM docks WHERE state != 'undocked' ORDER BY created")).rows.map((r) => ({ id: String(r['id']), role: String(r['role']), state: r['waiting'] === 1 && r['state'] === 'open' ? 'waiting for the code' : String(r['state']), fault: r['fault'] === null ? null : String(r['fault']) }))
  }

  // For a backup: the docks, and each open dock's own devices (their random routes and since), so a restored hub
  // lets them in and the other hub's `to` still fits. Never mail, turns, Welcomes or what a device says it is ahead of.
  async backupRows() {
    // A dock still joining is made again by its link, never from a backup.
    const docks = (await this.db.execute("SELECT id, peer_address, peer_dock_key, peer_ca, role, state, first_epoch, created, undocked, waiting FROM docks WHERE state != 'joining'")).rows
    const devices = (await this.db.execute('SELECT dock, device, route, since_repair, since_epoch FROM dock_devices ORDER BY dock, device')).rows
    return docks.map((d): Record<string, unknown> => ({
      ...d,
      devices: d['state'] === 'undocked' ? [] : devices.filter((v) => v['dock'] === d['id']).map((v) => ({ device: String(v['device']), route: String(v['route']), since_repair: v['since_repair'] ?? null, since_epoch: v['since_epoch'] ?? null })),
    }))
  }
}
