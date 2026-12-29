// The hub's own SQLite (hub.db): bots, devices, passkeys, sessions, pairing
// codes and attachments. Discord-shaped state lives in the twin's twin.db.

import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openSqlite, type InStatement, type InValue, type ResultSet, type Row, type SqliteDb } from './sqlite.ts'
import { loadConfig, snowflake, type HubPaths } from './config.ts'
import { checkMachineGuilds, machineGuilds, machineTrust, type TrustConfig } from './machine-trust.ts'
import { diskFull } from './disk-room.ts'
import { outsideWriter } from './switch-fence.ts'
import type { Share } from './guests.ts'
import { readItems, without, type ServerItem, type ServerOrder } from './server-order.ts'
import { sqlSnowflakeNewer } from 'discord-digital-twin/src/snowflake'
import type { OpenList, OpenLists } from './open-lists.ts'
import { TIP_TIMES, TIPS_OFF, type Tip, type TipCounts } from './tips.ts'
import { cutTo } from './signs.ts'

// How many messages a person can keep saved: the whole list is sent to each of their devices.
export const BOOKMARKS_MAX = 500
// How long a modal a bot opened may still be submitted.
export const MODAL_OPEN_MS = 24 * 60 * 60_000
// How long a slash command's attempt id is known: after that the same attempt runs again.
export const COMMAND_ATTEMPT_MS = 7 * 24 * 60 * 60_000
// How many events of a service's history its page is given, and so how many are kept.
export const SERVICE_HISTORY = 200

const SCHEMA = [
  // Each machine's own Discord bot (its Kimaki on Discord), shown as that machine.
  `CREATE TABLE IF NOT EXISTS machine_bots (
    machine TEXT PRIMARY KEY,
    discord_user_id TEXT NOT NULL,
    name TEXT NOT NULL
  )`,
  // Messages mirrored from real Discord (origin 'discord'), and Discord echoes
  // of messages typed in the hub (echo_of: the hub message they repeat).
  // Integer ids (snowflakes fit in SQLite's 64-bit integers): the rowid is the
  // key, so a few hundred thousand imported messages cost no separate index.
  // Read ids back as CAST(message_id AS TEXT): a JS number cannot hold them.
  `CREATE TABLE IF NOT EXISTS message_origins (
    message_id INTEGER PRIMARY KEY,
    origin TEXT NOT NULL,
    echo_of INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS message_origins_echo_of ON message_origins (echo_of) WHERE echo_of IS NOT NULL',
  // A Discord thread that is the copy of a hub thread: a session started in the hub is shown on
  // Discord in a thread of its own there. Told by the machine's Kimaki; the copy never becomes a
  // second thread in the hub.
  `CREATE TABLE IF NOT EXISTS thread_copies (
    copy TEXT PRIMARY KEY,
    thread TEXT NOT NULL,
    at INTEGER NOT NULL,
    server TEXT
  )`,
  // Channels and categories made on the hub (settings.ts createChannel): only these can be test fixtures.
  'CREATE TABLE IF NOT EXISTS hub_made (channel_id TEXT PRIMARY KEY, at INTEGER NOT NULL)',
  // What the Talk bot posted as a person from his talk room (talk-post.ts): one row per message.
  'CREATE TABLE IF NOT EXISTS talk_posts (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, user_id TEXT NOT NULL, device_id TEXT NOT NULL, machine TEXT NOT NULL, at INTEGER NOT NULL)',
  // Channels and threads the hub took from Discord (mirrored or imported): never a test fixture (fixtures.ts).
  'CREATE TABLE IF NOT EXISTS mirrored_channels (channel_id TEXT PRIMARY KEY)',
  // Those of them somebody deleted here. Discord has them still: an import must not make them again.
  'CREATE TABLE IF NOT EXISTS leaving_guilds (guild_id TEXT PRIMARY KEY, what TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS deleted_channels (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, at INTEGER NOT NULL)',
  // What was written here, not on Discord, and somebody deleted here, in chats Discord has too: its copy there is not
  // to come back (discord/replies.ts). None of its words are kept.
  'CREATE TABLE IF NOT EXISTS deleted_own (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL)',
  // A picture per machine (its bot's avatar, its Discord server icon); files in media/.
  `CREATE TABLE IF NOT EXISTS machine_icons (
    machine TEXT NOT NULL,
    kind TEXT NOT NULL,
    hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (machine, kind)
  )`,
  // What the hub adds to a user's Discord profile: the name colour.
  // Guests and what was shared with each (guests.ts). A guest's row is never deleted: without it he would be a member.
  'CREATE TABLE IF NOT EXISTS guests (user_id TEXT PRIMARY KEY, made_at INTEGER NOT NULL, ended_at INTEGER)',
  // refs: what was pressed; items: every channel and thread it opens; declined: what stays shut there; from_at: nothing
  // before it, null everything.
  `CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    refs TEXT NOT NULL,
    items TEXT NOT NULL,
    declined TEXT NOT NULL,
    from_at INTEGER,
    files INTEGER NOT NULL,
    made_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY,
    color INTEGER
  )`,
  // Per user: read positions, favourites and output views (the older
  // single-owner tables below are copied in once, for the owner).
  `CREATE TABLE IF NOT EXISTS user_inbox_alerts (
    user_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    receipts TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_read_state (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_favourites (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  )`,
  // Direct messages a person closed (Discord's Close DM): out of their list until a message newer
  // than closed_at comes, or they open it again.
  `CREATE TABLE IF NOT EXISTS user_closed_dms (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_output_views (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    output INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  )`,
  // Which parts of the list over the message box a person folded or opened (open-lists.ts).
  `CREATE TABLE IF NOT EXISTS user_open_lists (
    user_id TEXT NOT NULL,
    list TEXT NOT NULL,
    open INTEGER NOT NULL,
    PRIMARY KEY (user_id, list)
  )`,
  `CREATE TABLE IF NOT EXISTS poll_ballots (
    message_id TEXT NOT NULL, channel_id TEXT NOT NULL, user_id TEXT NOT NULL,
    answers TEXT NOT NULL, PRIMARY KEY (message_id, user_id))`,
  'CREATE INDEX IF NOT EXISTS poll_channel ON poll_ballots (channel_id)',
  // Saved messages (Discord's bookmarks), private to each person.
  `CREATE TABLE IF NOT EXISTS user_bookmarks (
    user_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, message_id)
  )`,
  'CREATE INDEX IF NOT EXISTS user_bookmarks_message ON user_bookmarks (message_id)',
  'CREATE INDEX IF NOT EXISTS user_bookmarks_channel ON user_bookmarks (channel_id)',
  // Channel permission overwrites, Discord's shape (type 0 role, 1 member).
  `CREATE TABLE IF NOT EXISTS channel_overwrites (
    channel_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    type INTEGER NOT NULL,
    allow TEXT NOT NULL,
    deny TEXT NOT NULL,
    PRIMARY KEY (channel_id, target_id)
  )`,
  // Per user, per guild or channel: notification level and mute. Absent: inherit.
  `CREATE TABLE IF NOT EXISTS notification_settings (
    user_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    level TEXT,
    muted_until INTEGER,
    PRIMARY KEY (user_id, scope_id)
  )`,
  // Per user, per guild: Discord's user guild settings beyond notifications.
  `CREATE TABLE IF NOT EXISTS user_guild_settings (
    user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    hide_muted_channels INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, guild_id)
  )`,
  // Per user: the order of their servers in the rail and the folders they are in (server-order.ts), as
  // JSON. No row: the hub's order. `revision` counts the changes, so a device knows the newer of two.
  `CREATE TABLE IF NOT EXISTS user_server_order (
    user_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    items TEXT NOT NULL
  )`,
  // Threads a person left (Leave Thread): out of their sidebar until they join again.
  `CREATE TABLE IF NOT EXISTS user_left_threads (
    user_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    left_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, thread_id)
  )`,
  // Messages that go out once their files are here (waiting-sends.ts); a row goes when its message does.
  `CREATE TABLE IF NOT EXISTS waiting_sends (
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    nonce TEXT NOT NULL,
    device_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    error TEXT,
    PRIMARY KEY (channel_id, user_id, nonce)
  )`,
  // Receipts of sends that happen once (Discord's nonce with enforce_nonce). The receipt that
  // decides is written with the message, in the twin's database (send-once.ts); this table holds
  // those from before that, and a copy of each new one for a version of the hub from before it.
  `CREATE TABLE IF NOT EXISTS message_nonces (
    channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    nonce TEXT NOT NULL,
    message_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, author_id, nonce)
  )`,
  // What the app did under an attempt id (attempts.ts), per person: what was asked (a hash) and the
  // interaction it started, null while it is being sent, or the id of what it makes. Kept for COMMAND_ATTEMPT_MS.
  `CREATE TABLE IF NOT EXISTS command_attempts (
    user_id TEXT NOT NULL,
    attempt TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    interaction_id TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, attempt)
  )`,
  // The app a device last connected with (version, build, platform), as the app said.
  `CREATE TABLE IF NOT EXISTS device_apps (
    device_id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    build TEXT,
    platform TEXT,
    at INTEGER NOT NULL
  )`,
  // The UI bundle a page on the device last said it loaded (POST /client/ui/report), and when. Not
  // device_apps.ui: that is what the shell would serve, named when it connects, page or no page.
  `CREATE TABLE IF NOT EXISTS device_ui_loaded (
    device_id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    commit_sha TEXT,
    at INTEGER NOT NULL
  )`,
  // What an app said of the bundles it keeps when it last asked for a newer one: the newest it had, and the one it was given.
  // It can hold one its page has not moved to yet, and be put away with it for days.
  `CREATE TABLE IF NOT EXISTS device_ui_held (
    device_id TEXT PRIMARY KEY,
    had INTEGER NOT NULL,
    given INTEGER NOT NULL,
    at INTEGER NOT NULL
  )`,
  // What is known of a device's alerts (gets.ts): when one last went out to it, came there, or was refused. handheld: a phone, by its browser's word.
  `CREATE TABLE IF NOT EXISTS alert_proofs (
    device_id TEXT PRIMARY KEY,
    handheld INTEGER,
    sent_at INTEGER,
    arrived_at INTEGER,
    failed_at INTEGER
  )`,
  // One Web Push subscription per device (an installed PWA).
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    device_id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // Alerts an app has not answered for yet (owed-alerts.ts), per device. Ids only.
  `CREATE TABLE IF NOT EXISTS owed_alerts (
    device_id TEXT NOT NULL,
    key TEXT NOT NULL,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    about TEXT NOT NULL,
    id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (device_id, key)
  )`,
  // Hub spaces, like Discord servers. The hub creates each in the twin.
  `CREATE TABLE IF NOT EXISTS guilds (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT,
    position INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // Which guilds each bot (machine) is in. A bot with no rows is in the primary guild.
  // A machine bot that is its own bot user (its name in voice, presence and posts) instead of the shared bot.
  `CREATE TABLE IF NOT EXISTS bot_users (
    machine TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bot_guilds (
    machine TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    PRIMARY KEY (machine, guild_id)
  )`,
  `CREATE TABLE IF NOT EXISTS bots (
    machine TEXT PRIMARY KEY,
    client_id TEXT NOT NULL UNIQUE,
    secret TEXT NOT NULL DEFAULT '',
    secret_hash TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER,
    revoked_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS pairings (
    code_hash TEXT PRIMARY KEY,
    device_name TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  )`,
  // Who came in by a code: one row for each place of it that was taken.
  `CREATE TABLE IF NOT EXISTS pairing_uses (
    code_hash TEXT NOT NULL,
    device_id TEXT NOT NULL,
    user_id TEXT,
    at INTEGER NOT NULL,
    PRIMARY KEY (code_hash, device_id)
  )`,
  `CREATE TABLE IF NOT EXISTS credentials (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES devices(id),
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL,
    transports TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,
  // App devices sign in with an Ed25519 key kept in the OS keychain (no WebAuthn in app webviews).
  `CREATE TABLE IF NOT EXISTS app_keys (
    key_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES devices(id),
    public_key BLOB NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES devices(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  // Files a forward carries in message_snapshots, recorded when it was made while its source
  // held them, with the source's guild ('' for a DM): they stay visible if the source goes or
  // is edited.
  // hub_made (added later): the hub's Forward made it for someone who could read the source.
  `CREATE TABLE IF NOT EXISTS forwarded_files (
    message_id TEXT NOT NULL,
    attachment_id TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    PRIMARY KEY (message_id, attachment_id)
  )`,
  // Modals a bot opened for a person in a channel (its answer to their click or command):
  // only these may be submitted. Kept for a day.
  `CREATE TABLE IF NOT EXISTS opened_modals (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    custom_id TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel_id, custom_id)
  )`,
  // Asked by file on every file request (the key above starts with the message).
  'CREATE INDEX IF NOT EXISTS forwarded_files_attachment ON forwarded_files (attachment_id)',
  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    duration_secs REAL,
    waveform TEXT,
    width INTEGER,
    height INTEGER,
    uploaded_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // The owner's read position per channel or thread, shared by every device.
  `CREATE TABLE IF NOT EXISTS read_state (
    channel_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS favourites (
    channel_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  )`,
  // Output view per channel: 1 forces the output-only view, 0 forces a conversation.
  `CREATE TABLE IF NOT EXISTS output_views (
    channel_id TEXT PRIMARY KEY,
    output INTEGER NOT NULL
  )`,
  // Services on the hub's machine: the last state seen of each, and their history.
  `CREATE TABLE IF NOT EXISTS service_snapshots (
    unit TEXT PRIMARY KEY,
    json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS service_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit TEXT NOT NULL,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS service_events_unit ON service_events (unit, at)`,
  // Who said they set a user service up (POST /hub/services/started-by): an agent (the calling
  // machine, or an agent it names, such as "voice"), and the machine whose bot said so.
  `CREATE TABLE IF NOT EXISTS service_owners (
    unit TEXT NOT NULL,
    agent TEXT NOT NULL,
    machine TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (unit, agent)
  )`,
]

export type LeavingGuild = { id: string; chats: string[]; threads: string[]; messages: string[] }
const newDevice = (name: string, userId: string | null, kind: DeviceKind, local = false): DeviceRow => ({ id: crypto.randomUUID(), name, userId, kind, createdAt: Date.now(), lastSeenAt: null, revokedAt: null, local })
const insertDevice = (row: DeviceRow) => ({ sql: 'INSERT INTO devices (id, name, created_at, user_id, kind, local) VALUES (?, ?, ?, ?, ?, ?)', args: [row.id, row.name, row.createdAt, row.userId, row.kind, row.local ? 1 : 0] })
const insertCredential = (c: CredentialRow) => ({ sql: 'INSERT INTO credentials (id, device_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)', args: [c.id, c.deviceId, c.publicKey, c.counter, JSON.stringify(c.transports), Date.now()] })
const insertAppKey = (keyId: string, deviceId: string, publicKey: Buffer, approvalKey: Buffer | null) => ({ sql: 'INSERT INTO app_keys (key_id, device_id, public_key, approval_key, created_at) VALUES (?, ?, ?, ?, ?)', args: [keyId, deviceId, publicKey, approvalKey, Date.now()] })

/** Names a code to who may look at it or end it. It opens nothing. */
export const codeId = (codeHash: string) => sha256(codeHash).slice(0, 32)
// A code for a server and not for a person: who comes in by it is made then. Not null, which is the owner, and no person's
// id either: read by a way that does not know of it, it opens nobody's account.
export const forServer = (guildId: string) => `guild:${guildId}`
export const serverOf = (userId: string | null | undefined) => /^guild:(\d+)$/.exec(userId ?? '')?.[1] ?? null
export const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex')

// The UI an app's shell would serve its page: the commit it was built from, and whether it came built
// into the app or as a signed UI bundle (docs/ui-bundles.md). Not proof that a page drew it.
export type DeviceUi = { commit: string; source: 'built-in' | 'bundle'; seq: number | null }
// The bundle a page last said it loaded, and when.
export type DeviceLoaded = { seq: number; commit: string | null; at: number }

export type BotRow = { machine: string; clientId: string; secretHash: string; createdAt: number; revokedAt: number | null; /** What its Kimaki last said it takes beside a message (sessions.ts). */ takes?: string[] }

// The key a bot token is registered under: clientId plus the hash of its secret.
export function botTokenKey(token: string) {
  const index = token.indexOf(':')
  return index < 0 ? token : `${token.slice(0, index)}:${sha256(token.slice(index + 1))}`
}
export type NotificationLevel = 'all' | 'mentions' | 'nothing'
// null fields inherit from the parent channel, then the category, then the guild.
export type NotificationSetting = { level: NotificationLevel | null; muted_until: number | null }

export type ChosenStatus = 'online' | 'idle' | 'dnd' | 'invisible'
// expiresAt: when the custom status clears (ms), null: kept until cleared.
export type CustomStatus = { text: string; expiresAt: number | null }
export type Profile = { color: number | null; showPresence: boolean; showActivity: boolean; tailscaleLogin: string | null; status: ChosenStatus; customStatus: CustomStatus | null; bio: string | null; helpInBar: boolean }
export type Overwrite = { id: string; type: 0 | 1; allow: string; deny: string }
export type OverwriteChange = Overwrite | { id: string; remove: true }
const overwriteStatement = (channelId: string, o: OverwriteChange): InStatement => 'remove' in o
  ? { sql: 'DELETE FROM channel_overwrites WHERE channel_id = ? AND target_id = ?', args: [channelId, o.id] }
  : {
      sql: 'INSERT INTO channel_overwrites (channel_id, target_id, type, allow, deny) VALUES (?, ?, ?, ?, ?) ON CONFLICT(channel_id, target_id) DO UPDATE SET type = excluded.type, allow = excluded.allow, deny = excluded.deny',
      args: [channelId, o.id, o.type, o.allow, o.deny],
    }
// Read under the lock of the write they guard.
type Read = (input: InStatement) => ResultSet
const overwritesAre = (read: Read, channelId: string, expected: Overwrite[]) => {
  const { rows } = read({ sql: 'SELECT target_id, type, allow, deny FROM channel_overwrites WHERE channel_id = ?', args: [channelId] })
  return rows.length === expected.length && rows.every(r => expected.some(o =>
    o.id === r['target_id'] && o.type === r['type'] && o.allow === r['allow'] && o.deny === r['deny']))
}
const deviceStays = (read: Read, device: string) => read({ sql: 'SELECT id FROM devices WHERE id = ? AND revoked_at IS NULL', args: [device] }).rows.length === 1

export type GuildRow = { id: string; name: string; icon: string | null; position: number }

// userId null: the owner (devices paired before there were several people).
export type DeviceKind = 'web' | 'app'
export type SessionKind = 'cookie' | 'bearer'
// A browser's Web Push subscription as read: which pairing it belongs to and when it was made.
export type PushSubscription = {
  deviceId: string; userId: string | null; pairedAt: number; subscribedAt: number
  endpoint: string; p256dh: string; auth: string
  // Where a call rings on an iPhone whose app is closed (apple-push.ts), beside the address of its alerts.
  calls: string | null
}
export type AlertProof = { handheld?: boolean; sentAt?: number; arrivedAt?: number; failedAt?: number }
// local: the row open access signs this computer's browsers in as (no pairing, no passkey).
export type DeviceRow = { id: string; name: string; userId: string | null; kind: DeviceKind; createdAt: number; lastSeenAt: number | null; revokedAt: number | null; local: boolean;
  // A guest's, as the owner looks at it from this device of his (guest-view.ts).
  viewedBy?: { deviceId: string; userId: string } }
export type CredentialRow = { id: string; deviceId: string; publicKey: Uint8Array; counter: number; transports: string[] }
export type AttachmentRow = {
  id: string
  filename: string
  contentType: string
  size: number
  durationSecs: number | null
  waveform: string | null
  width: number | null
  height: number | null
  uploadedBy: string
  tint?: string | null
}

const BOT_GUILDS = 'SELECT machine, guild_id FROM bot_guilds ORDER BY rowid'

function memberships(rows: Row[]) {
  const out = new Map<string, string[]>()
  for (const row of rows) {
    const machine = String(row['machine'])
    out.set(machine, [...(out.get(machine) ?? []), String(row['guild_id'])])
  }
  return out
}

// When the receipts here were last compared with those written with the messages (receiptsNotIn).
const LOOKED = 'receipts_looked'

export class HubStore {
  readonly db: SqliteDb

  constructor(url: string, private readonly trustConfig?: () => TrustConfig | null) {
    this.db = openSqlite(url)
  }

  async migrate() {
    await this.db.execute('PRAGMA journal_mode = WAL')
    this.db.flushTogether()
    await this.db.execute('PRAGMA busy_timeout = 5000')
    // Bounded page cache: 4 MB, half of the twin database's, as searches are read on the second thread (aside.ts).
    await this.db.execute('PRAGMA cache_size = -4000')
    for (const statement of SCHEMA) await this.db.execute(statement)
    // Older hubs kept message_origins with text ids: copy it over once.
    if ((await this.rows('PRAGMA table_info(message_origins)')).some((c) => c['name'] === 'message_id' && String(c['type']).toUpperCase() === 'TEXT')) {
      await this.db.batch([
        'CREATE TABLE message_origins_v2 (message_id INTEGER PRIMARY KEY, origin TEXT NOT NULL, echo_of INTEGER)',
        'INSERT INTO message_origins_v2 (message_id, origin, echo_of) SELECT CAST(message_id AS INTEGER), origin, CAST(echo_of AS INTEGER) FROM message_origins',
        'DROP TABLE message_origins',
        'ALTER TABLE message_origins_v2 RENAME TO message_origins',
        'CREATE INDEX IF NOT EXISTS message_origins_echo_of ON message_origins (echo_of) WHERE echo_of IS NOT NULL',
      ], 'write')
      // Give the space back once (about 25 MB on a large hub; under a second).
      await this.db.execute('VACUUM')
    }
    // Bot secrets are stored as SHA-256 only. Older hubs kept them in clear:
    // hash those once and blank the clear column.
    const columns = (await this.rows('PRAGMA table_info(bots)')).map((row) => String(row['name']))
    if (!columns.includes('secret_hash')) await this.db.execute("ALTER TABLE bots ADD COLUMN secret_hash TEXT NOT NULL DEFAULT ''")
    for (const row of await this.rows("SELECT machine, secret FROM bots WHERE secret != ''")) {
      await this.db.execute({ sql: "UPDATE bots SET secret_hash = ?, secret = '' WHERE machine = ?", args: [sha256(String(row['secret'])), String(row['machine'])] })
    }
    await this.addColumn('bots', 'takes', 'TEXT')
    // Who wrote a message is kept with it (writers.ts), once in a table of its own.
    await this.db.execute('DROP TABLE IF EXISTS message_posters')
    // Several people: devices and pairing codes belong to a user (NULL: the owner).
    await this.addColumn('devices', 'user_id', 'TEXT')
    await this.addColumn('user_favourites', 'pin_order', 'INTEGER')
    // A picture's colours, 16 px on its long side, as base64 WebP (attachments.ts makes it).
    await this.addColumn('attachments', 'tint', 'TEXT')
    // 1: a film's width and height are as it is watched (attachments.ts).
    await this.addColumn('attachments', 'upright', 'INTEGER')
    await this.addColumn('pairings', 'user_id', 'TEXT')
    // The device a code made, so the screen that showed the code can say it was used.
    await this.addColumn('pairings', 'device_id', 'TEXT')
    // Add a device: a 6-character code to type beside the full code, which the QR and app link carry.
    await this.addColumn('pairings', 'short_hash', 'TEXT')
    await this.addColumn('pairings', 'created_at', 'INTEGER')
    // The device a code was asked for on (Add a device): signed out, its open codes go with it.
    await this.addColumn('pairings', 'made_by', 'TEXT')
    // Where Apple rings the app for a call. A new row of a hub before it has none: then a call comes as an alert.
    await this.addColumn('push_subscriptions', 'calls', 'TEXT')
    // How many a code lets in, each once. used_at is set with the last one, so what is used up reads as it always did.
    await this.addColumn('pairings', 'places', 'INTEGER NOT NULL DEFAULT 1')
    await this.addColumn('pairings', 'taken', 'INTEGER NOT NULL DEFAULT 0')
    await this.addColumn('profiles', 'show_presence', 'INTEGER NOT NULL DEFAULT 1')
    await this.addColumn('profiles', 'show_activity', 'INTEGER NOT NULL DEFAULT 1')
    // The question mark in the app's title bar.
    await this.addColumn('profiles', 'help_in_bar', 'INTEGER NOT NULL DEFAULT 1')
    await this.addColumn('profiles', 'tailscale_login', 'TEXT')
    // The status a person chose (Discord's online, idle, dnd, invisible) and their custom status.
    await this.addColumn('profiles', 'status', "TEXT NOT NULL DEFAULT 'online'")
    await this.addColumn('profiles', 'custom_status', 'TEXT')
    await this.addColumn('profiles', 'custom_status_expires', 'INTEGER')
    // What they say of themselves (bio.ts). A hub before it names the columns it reads and writes, so it leaves this one be.
    await this.addColumn('profiles', 'bio', 'TEXT')
    // 'web' (passkey, cookie sessions) or 'app' (device key, bearer sessions).
    await this.addColumn('devices', 'kind', "TEXT NOT NULL DEFAULT 'web'")
    await this.addColumn('sessions', 'kind', "TEXT NOT NULL DEFAULT 'cookie'")
    // A second app key for approving requests: P-256, kept where the OS asks for Touch ID, Face ID or Windows Hello.
    await this.addColumn('app_keys', 'approval_key', 'BLOB')
    // Older records were not hub-made: they keep the same-guild limit.
    await this.addColumn('forwarded_files', 'hub_made', 'INTEGER NOT NULL DEFAULT 0')
    // The UI an app draws: {commit, source: built-in | bundle, seq} as JSON, when the app says.
    await this.addColumn('device_apps', 'ui', 'TEXT')
    // A desktop app's Update automatically switch (1 on, 0 off), when the app says.
    await this.addColumn('device_apps', 'auto_update', 'INTEGER')
    await this.addColumn('thread_copies', 'server', 'TEXT')
    // The row open access signs this computer's browsers in as. Before the mark it was found
    // by its name; a paired browser always has a passkey, so a passkey-less one is that row.
    if (await this.addColumn('devices', 'local', 'INTEGER NOT NULL DEFAULT 0'))
      await this.db.execute("UPDATE devices SET local = 1 WHERE name = 'This computer' AND kind = 'web' AND revoked_at IS NULL AND id NOT IN (SELECT device_id FROM credentials)")
  }

  async addColumn(table: string, column: string, type: string) {
    const columns = (await this.rows(`PRAGMA table_info(${table})`)).map((row) => String(row['name']))
    if (columns.includes(column)) return false
    await this.db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    return true
  }

  // The single-owner tables of older hubs become the owner's rows, once.
  async migrateOwnerData(ownerUserId: string) {
    // Tips (tips.ts) begin with this table. Whoever used the hub before them knows its gestures: off, until he turns them on.
    if (!(await this.rows("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_tips'")).length) await this.db.batch([
      'CREATE TABLE user_tips (user_id TEXT NOT NULL, tip TEXT NOT NULL, shown INTEGER NOT NULL, PRIMARY KEY (user_id, tip))',
      { sql: 'INSERT INTO user_tips (user_id, tip, shown) SELECT DISTINCT COALESCE(user_id, ?), ?, 1 FROM devices', args: [ownerUserId, TIPS_OFF] },
    ], 'write')
    const moves: Array<[string, string]> = [
      ['read_state', 'INSERT OR IGNORE INTO user_read_state (user_id, channel_id, message_id) SELECT ?, channel_id, message_id FROM read_state'],
      ['favourites', 'INSERT OR IGNORE INTO user_favourites (user_id, channel_id, created_at) SELECT ?, channel_id, created_at FROM favourites'],
      ['output_views', 'INSERT OR IGNORE INTO user_output_views (user_id, channel_id, output) SELECT ?, channel_id, output FROM output_views'],
    ]
    for (const [table, copy] of moves) {
      if ((await this.rows(`SELECT count(*) n FROM ${table}`))[0]!['n'] === 0) continue
      await this.db.batch([{ sql: copy, args: [ownerUserId] }, { sql: `DELETE FROM ${table}`, args: [] }], 'write')
    }
  }

  close() {
    this.db.close()
  }

  private async rows(sql: string, args: InValue[] = []) {
    return (await this.db.execute({ sql, args })).rows
  }

  // --- guests (guests.ts)

  async guests(): Promise<Array<{ id: string; endedAt: number | null }>> {
    return (await this.rows('SELECT user_id, ended_at FROM guests')).map((r) => ({ id: String(r['user_id']), endedAt: r['ended_at'] == null ? null : Number(r['ended_at']) }))
  }

  async addGuest(userId: string) {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO guests (user_id, made_at) VALUES (?, ?)', args: [userId, Date.now()] })
  }

  async shares(): Promise<Share[]> {
    return (await this.rows('SELECT * FROM shares ORDER BY made_at, id')).map((r) => ({ id: String(r['id']), userId: String(r['user_id']), kind: String(r['kind']) as Share['kind'], guildId: String(r['guild_id']), refs: JSON.parse(String(r['refs'])) as string[], items: JSON.parse(String(r['items'])) as string[], declined: JSON.parse(String(r['declined'])) as string[], from: r['from_at'] === null ? null : Number(r['from_at']), files: Number(r['files']) === 1, madeAt: Number(r['made_at']) }))
  }

  // All of a guest's shares at once, or none: what moves from one into another is never in both or in neither.
  async putShares(userId: string, shares: Share[], ended?: boolean) {
    await this.db.batch([
      { sql: 'DELETE FROM shares WHERE user_id = ?', args: [userId] },
      ...shares.map((s) => ({ sql: 'INSERT INTO shares (id, user_id, kind, guild_id, refs, items, declined, from_at, files, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', args: [s.id, userId, s.kind, s.guildId, JSON.stringify(s.refs), JSON.stringify(s.items), JSON.stringify(s.declined), s.from, s.files ? 1 : 0, s.madeAt] })),
      ...(ended === undefined ? [] : [{ sql: 'UPDATE guests SET ended_at = ? WHERE user_id = ?', args: [ended ? Date.now() : null, userId] }]),
    ], 'write')
  }

  // The code that would sign this person's first device in, while it can.
  async openCode(userId: string): Promise<number | null> {
    const [row] = await this.rows('SELECT max(expires_at) AS at FROM pairings WHERE user_id = ? AND used_at IS NULL AND expires_at > ?', [userId, Date.now()])
    return row?.['at'] == null ? null : Number(row['at'])
  }

  // --- bots

  // --- read state, favourites and output views (per user, shared across their devices)

  async readState(userId: string): Promise<Record<string, string>> {
    return JSON.parse(await this.readText(userId)) as Record<string, string>
  }

  /** `readState` as JSON: one line of text for the thousands of chats, not a row for each. */
  async readText(userId: string): Promise<string> {
    const [row] = await this.rows('SELECT json_group_object(channel_id, message_id) AS read FROM user_read_state WHERE user_id = ?', [userId])
    return String(row!['read'])
  }

  async readIn(userId: string, channelId: string): Promise<string | undefined> {
    const [row] = await this.rows('SELECT message_id FROM user_read_state WHERE user_id = ? AND channel_id = ?', [userId, channelId])
    return row && String(row['message_id'])
  }

  async hasRead(userId: string) {
    return (await this.rows('SELECT 1 FROM user_read_state WHERE user_id = ? LIMIT 1', [userId])).length > 0
  }

  // Sets the position as given, backwards too (mark unread).
  async setRead(userId: string, entries: Array<[channelId: string, messageId: string]>) {
    if (entries.length === 0) return
    await this.db.batch(entries.map(([channelId, messageId]) => ({ sql: 'INSERT INTO user_read_state (user_id, channel_id, message_id) VALUES (?, ?, ?) ON CONFLICT(user_id, channel_id) DO UPDATE SET message_id = excluded.message_id', args: [userId, channelId, messageId] })), 'write')
  }

  // Only moves forward: an older position from a stale device never unreads.
  async markRead(userId: string, entries: Array<[channelId: string, messageId: string]>) {
    if (entries.length === 0) return
    await this.db.batch(
      entries.map(([channelId, messageId]) => ({
        sql: `INSERT INTO user_read_state (user_id, channel_id, message_id) VALUES (?, ?, ?)
              ON CONFLICT(user_id, channel_id) DO UPDATE SET message_id = excluded.message_id
              WHERE ${sqlSnowflakeNewer('excluded.message_id', 'user_read_state.message_id')}`,
        args: [userId, channelId, messageId],
      })),
      'write',
    )
  }

  /** Which of these channels were brought from Discord. */
  async cameFromDiscord(channels: string[]): Promise<Set<string>> {
    if (!channels.length) return new Set()
    return new Set((await this.db.execute({ sql: 'SELECT channel_id FROM mirrored_channels WHERE channel_id IN (SELECT value FROM json_each(?))', args: [JSON.stringify(channels)] })).rows.map((r) => String(r['channel_id'])))
  }

  async isFromDiscord(channel: string): Promise<boolean> {
    return (await this.rows('SELECT 1 FROM mirrored_channels WHERE channel_id = ?', [channel])).length > 0
  }

  // Servers being removed: what of theirs has to go, until it has (hub.ts removeGuild).
  async guildLeaves({ id, ...what }: LeavingGuild) {
    await this.db.execute({ sql: 'INSERT OR REPLACE INTO leaving_guilds (guild_id, what) VALUES (?, ?)', args: [id, JSON.stringify(what)] })
  }
  async guildsLeaving(): Promise<LeavingGuild[]> {
    return (await this.rows('SELECT guild_id, what FROM leaving_guilds')).map((row) => ({ id: String(row['guild_id']), ...(JSON.parse(String(row['what'])) as Omit<LeavingGuild, 'id'>) }))
  }
  async guildHasLeft(id: string) {
    await this.db.execute({ sql: 'DELETE FROM leaving_guilds WHERE guild_id = ?', args: [id] })
  }

  async channelDeletedHere(id: string, guildId: string) {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO deleted_channels (channel_id, guild_id, at) SELECT channel_id, ?, ? FROM mirrored_channels WHERE channel_id = ?', args: [guildId, Date.now(), id] })
  }

  async channelsDeletedHere(ids: readonly string[]): Promise<Set<string>> {
    return new Set((await this.rows('SELECT channel_id FROM deleted_channels WHERE channel_id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)])).map((row) => String(row['channel_id'])))
  }

  async channelsWantedAgain(ids: readonly string[]) {
    if (ids.length) await this.db.execute({ sql: 'DELETE FROM deleted_channels WHERE channel_id IN (SELECT value FROM json_each(?))', args: [JSON.stringify(ids)] })
  }

  // A message from Discord that somebody deleted here: a later import finds it on Discord still, and must leave it out.
  // One written here has its copy there under another id: its place is noted (deleted_own).
  async deletedHere(ids: readonly string[], channelId?: string) {
    if (channelId) await this.db.execute({ sql: "INSERT OR IGNORE INTO deleted_own (message_id, channel_id) SELECT value, ?1 FROM json_each(?2) WHERE EXISTS (SELECT 1 FROM mirrored_channels WHERE channel_id = ?1) AND NOT EXISTS (SELECT 1 FROM message_origins WHERE origin = 'discord' AND message_id = CAST(value AS INTEGER))", args: [channelId, JSON.stringify(ids)] })
    await this.db.execute({ sql: "UPDATE message_origins SET origin = 'deleted' WHERE origin = 'discord' AND message_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))", args: [JSON.stringify(ids)] })
  }

  async wereDeletedHere(ids: readonly string[]): Promise<Set<string>> {
    const { rows } = await this.db.execute({ sql: "SELECT CAST(message_id AS TEXT) AS id FROM message_origins WHERE origin = 'deleted' AND message_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))", args: [JSON.stringify(ids)] })
    return new Set(rows.map((row) => String(row['id'])))
  }

  // A hub-made record marks an existing one hub-made too (the forward's own dispatch may have recorded it first).
  async recordForwardedFiles(messageId: string, attachmentIds: readonly string[], guildId: string | null, hubMade = false) {
    const sql = hubMade
      ? 'INSERT INTO forwarded_files (message_id, attachment_id, guild_id, hub_made) VALUES (?, ?, ?, 1) ON CONFLICT (message_id, attachment_id) DO UPDATE SET hub_made = 1'
      : 'INSERT OR IGNORE INTO forwarded_files (message_id, attachment_id, guild_id) VALUES (?, ?, ?)'
    for (const id of attachmentIds) await this.db.execute({ sql, args: [messageId, id, guildId ?? ''] })
  }

  // The forwards recorded as carrying a file.
  async forwards(): Promise<string[]> {
    return (await this.rows('SELECT DISTINCT message_id FROM forwarded_files')).map((row) => String(row['message_id']))
  }

  // How a forward's file was recorded (the source's guild, and whether the hub made it), or null.
  async forwardedFile(messageId: string, attachmentId: string): Promise<{ guildId: string; hubMade: boolean } | null> {
    const [row] = await this.rows('SELECT guild_id, hub_made FROM forwarded_files WHERE message_id = ? AND attachment_id = ?', [messageId, attachmentId])
    return row ? { guildId: String(row['guild_id']), hubMade: Number(row['hub_made']) === 1 } : null
  }

  async modalOpened(userId: string, channelId: string, customId: string, now = Date.now()) {
    await this.db.batch([
      { sql: 'DELETE FROM opened_modals WHERE opened_at < ?', args: [now - MODAL_OPEN_MS] },
      { sql: 'INSERT INTO opened_modals (user_id, channel_id, custom_id, opened_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, channel_id, custom_id) DO UPDATE SET opened_at = excluded.opened_at', args: [userId, channelId, customId, now] },
    ], 'write')
  }

  async modalIsOpen(userId: string, channelId: string, customId: string, now = Date.now()) {
    return (await this.rows('SELECT 1 FROM opened_modals WHERE user_id = ? AND channel_id = ? AND custom_id = ? AND opened_at >= ?', [userId, channelId, customId, now - MODAL_OPEN_MS])).length > 0
  }

  // Every forward recorded as carrying this file, by message id.
  async forwardsOfFile(attachmentId: string): Promise<Map<string, { guildId: string; hubMade: boolean }>> {
    const rows = await this.rows('SELECT message_id, guild_id, hub_made FROM forwarded_files WHERE attachment_id = ?', [attachmentId])
    return new Map(rows.map((row) => [String(row['message_id']), { guildId: String(row['guild_id']), hubMade: Number(row['hub_made']) === 1 }]))
  }

  async favourites(userId: string): Promise<string[]> {
    return (await this.rows('SELECT channel_id FROM user_favourites WHERE user_id = ? ORDER BY COALESCE(pin_order, created_at), rowid', [userId])).map((row) => String(row['channel_id']))
  }

  async setFavourite(userId: string, channelId: string, on: boolean) {
    if (on) await this.db.execute({
      sql: `INSERT OR IGNORE INTO user_favourites (user_id, channel_id, created_at, pin_order)
            SELECT ?, ?, ?, COALESCE(MIN(COALESCE(pin_order, created_at)) - 1, 0) FROM user_favourites WHERE user_id = ?`,
      args: [userId, channelId, Date.now(), userId],
    })
    else await this.db.execute({ sql: 'DELETE FROM user_favourites WHERE user_id = ? AND channel_id = ?', args: [userId, channelId] })
  }

  // Replace only the visible slots. Keep a hidden favourite in its original
  // position. One conditional write prevents an old drag overwriting a newer
  // order or restoring a row removed by another window.
  async reorderFavourites(userId: string, visible: ReadonlySet<string>, previous: string[], order: string[]) {
    const all = await this.favourites(userId)
    const shown = all.filter(id => visible.has(id))
    if (shown.length !== previous.length || previous.some((id, i) => id !== shown[i])) return false
    const members = new Set(shown)
    if (order.length !== shown.length || new Set(order).size !== shown.length || order.some(id => !members.has(id))) return false
    let at = 0
    const next = all.map(id => members.has(id) ? order[at++]! : id)
    const result = await this.db.execute({
      sql: `WITH saved AS MATERIALIZED (
              SELECT json_group_array(channel_id) AS ids FROM
                (SELECT channel_id FROM user_favourites WHERE user_id = ? ORDER BY COALESCE(pin_order, created_at), rowid)
            )
            UPDATE user_favourites SET pin_order = positions.key
            FROM json_each(?) AS positions
            WHERE user_id = ? AND channel_id = positions.value AND (SELECT ids FROM saved) = ?`,
      args: [userId, JSON.stringify(next), userId, JSON.stringify(all)],
    })
    return result.rowsAffected === all.length
  }

  // Inbox acknowledgements are separate from read positions and the work
  // itself. Only occurrence digests and the revision that hid them are kept.
  private async alertReceipts(userId: string) {
    const [row] = await this.rows('SELECT revision, receipts FROM user_inbox_alerts WHERE user_id = ?', [userId])
    return { revision: Number(row?.['revision'] ?? 0), receipts: JSON.parse(String(row?.['receipts'] ?? '{}')) as Record<string, number> }
  }

  async inboxAlerts(userId: string) {
    const { revision, receipts } = await this.alertReceipts(userId)
    return { revision, keys: Object.keys(receipts) }
  }

  async acknowledgeAlerts(userId: string, keys: string[], expected: number, undo?: number) {
    const { revision, receipts } = await this.alertReceipts(userId)
    if (expected !== revision || keys.some(key => receipts[key] !== undo)) return null
    for (const key of keys) {
      if (undo !== undefined) delete receipts[key]
      else receipts[key] = revision + 1
    }
    const result = await this.db.execute({
      sql: `INSERT INTO user_inbox_alerts (user_id, revision, receipts) VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, receipts = excluded.receipts
        WHERE user_inbox_alerts.revision = ?`,
      args: [userId, revision + 1, JSON.stringify(receipts), revision],
    })
    return result.rowsAffected ? { revision: revision + 1, keys: Object.keys(receipts) } : null
  }

  async closedDms(userId: string): Promise<Record<string, number>> {
    return Object.fromEntries((await this.rows('SELECT channel_id, closed_at FROM user_closed_dms WHERE user_id = ?', [userId])).map((row) => [String(row['channel_id']), Number(row['closed_at'])]))
  }

  async setDmClosed(userId: string, channelId: string, closed: boolean) {
    if (closed) await this.db.execute({ sql: 'INSERT OR REPLACE INTO user_closed_dms (user_id, channel_id, closed_at) VALUES (?, ?, ?)', args: [userId, channelId, Date.now()] })
    else await this.db.execute({ sql: 'DELETE FROM user_closed_dms WHERE user_id = ? AND channel_id = ?', args: [userId, channelId] })
  }

  async outputViews(userId: string): Promise<Record<string, boolean>> {
    return Object.fromEntries((await this.rows('SELECT channel_id, output FROM user_output_views WHERE user_id = ?', [userId])).map((row) => [String(row['channel_id']), Number(row['output']) === 1]))
  }

  async setOutputView(userId: string, channelId: string, output: boolean | null) {
    if (output === null) await this.db.execute({ sql: 'DELETE FROM user_output_views WHERE user_id = ? AND channel_id = ?', args: [userId, channelId] })
    else await this.db.execute({ sql: 'INSERT INTO user_output_views (user_id, channel_id, output) VALUES (?, ?, ?) ON CONFLICT(user_id, channel_id) DO UPDATE SET output = excluded.output', args: [userId, channelId, output ? 1 : 0] })
  }

  async openLists(userId: string): Promise<OpenLists> {
    return Object.fromEntries((await this.rows('SELECT list, open FROM user_open_lists WHERE user_id = ?', [userId])).map((row) => [String(row['list']), Number(row['open']) === 1]))
  }

  async setOpenList(userId: string, list: OpenList, open: boolean) {
    await this.db.execute({ sql: 'INSERT INTO user_open_lists (user_id, list, open) VALUES (?, ?, ?) ON CONFLICT(user_id, list) DO UPDATE SET open = excluded.open', args: [userId, list, open ? 1 : 0] })
  }

  async tips(userId: string): Promise<TipCounts> {
    return Object.fromEntries((await this.rows('SELECT tip, shown FROM user_tips WHERE user_id = ?', [userId])).map((row) => [String(row['tip']), Number(row['shown'])]))
  }

  /** Shown once more, or `done`: he did it, so it is not shown again. */
  async countTip(userId: string, tip: Tip, done: boolean) {
    await this.db.execute({ sql: 'INSERT INTO user_tips (user_id, tip, shown) VALUES (?, ?, ?) ON CONFLICT(user_id, tip) DO UPDATE SET shown = MIN(?, shown + excluded.shown)', args: [userId, tip, done ? TIP_TIMES : 1, TIP_TIMES] })
  }

  /** On again begins anew: he asked to see them. */
  async setTips(userId: string, on: boolean) {
    await this.db.batch([
      { sql: 'DELETE FROM user_tips WHERE user_id = ?', args: [userId] },
      ...(on ? [] : [{ sql: 'INSERT INTO user_tips (user_id, tip, shown) VALUES (?, ?, 1)', args: [userId, TIPS_OFF] }]),
    ], 'write')
  }

  async ballot(message: string, channel: string, user: string, answers: number[]) {
    if (!answers.length) await this.db.execute({ sql: 'DELETE FROM poll_ballots WHERE message_id = ? AND user_id = ?', args: [message, user] })
    else await this.db.execute({ sql: 'INSERT INTO poll_ballots (message_id, channel_id, user_id, answers) VALUES (?, ?, ?, ?) ON CONFLICT(message_id, user_id) DO UPDATE SET answers = excluded.answers', args: [message, channel, user, JSON.stringify(answers)] })
  }

  async pollCounts(ids: string[], user: string) {
    const counts = new Map<string, Map<number, { count: number; me_voted: boolean }>>()
    if (!ids.length) return counts
    for (const row of await this.rows(`SELECT message_id, user_id, answers FROM poll_ballots WHERE message_id IN (${ids.map(() => '?').join(',')})`, ids)) {
      const id = String(row['message_id'])
      const poll = counts.get(id) ?? new Map<number, { count: number; me_voted: boolean }>()
      counts.set(id, poll)
      for (const answer of JSON.parse(String(row['answers'])) as number[]) {
        const old = poll.get(answer)
        poll.set(answer, { count: (old?.count ?? 0) + 1, me_voted: row['user_id'] === user || !!old?.me_voted })
      }
    }
    return counts
  }

  // --- bookmarks (newest first)

  // The newest BOOKMARKS_MAX, or the one for `only`.
  async bookmarks(userId: string, only?: string): Promise<Array<{ messageId: string; channelId: string; savedAt: number }>> {
    const rows = only === undefined
      ? await this.rows('SELECT message_id, channel_id, created_at FROM user_bookmarks WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', [userId, BOOKMARKS_MAX])
      : await this.rows('SELECT message_id, channel_id, created_at FROM user_bookmarks WHERE user_id = ? AND message_id = ?', [userId, only])
    return rows.map((row) => ({ messageId: String(row['message_id']), channelId: String(row['channel_id']), savedAt: Number(row['created_at']) }))
  }

  // True when it changed. A person keeps at most BOOKMARKS_MAX: one more is not added.
  async setBookmark(userId: string, channelId: string, messageId: string, on: boolean, savedAt = Date.now()) {
    const result = on
      ? await this.db.execute({ sql: 'INSERT OR IGNORE INTO user_bookmarks (user_id, message_id, channel_id, created_at) SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM user_bookmarks WHERE user_id = ?) < ?', args: [userId, messageId, channelId, savedAt, userId, BOOKMARKS_MAX] })
      : await this.db.execute({ sql: 'DELETE FROM user_bookmarks WHERE user_id = ? AND message_id = ?', args: [userId, messageId] })
    return result.rowsAffected > 0
  }

  // Drops the bookmarks of deleted messages, or of every message in a deleted channel. Returns who lost which.
  async dropBookmarks(by: { messageIds: string[] } | { channelId: string }): Promise<Array<{ userId: string; messageId: string; channelId: string }>> {
    const [where, args] = 'channelId' in by ? ['channel_id = ?', [by.channelId]] : [`message_id IN (${by.messageIds.map(() => '?').join(', ')})`, by.messageIds]
    if (args.length === 0) return []
    await this.db.execute({ sql: `DELETE FROM poll_ballots WHERE ${where}`, args })
    const rows = (await this.rows(`SELECT user_id, message_id, channel_id FROM user_bookmarks WHERE ${where}`, args)).map((row) => ({ userId: String(row['user_id']), messageId: String(row['message_id']), channelId: String(row['channel_id']) }))
    if (rows.length) await this.db.execute({ sql: `DELETE FROM user_bookmarks WHERE ${where}`, args })
    return rows
  }

  // What else was kept about a deleted channel or thread (favourites, who left it, its own notification setting) and about deleted forwards (their files).
  async dropKept({ channelId, messageIds }: { channelId?: string; messageIds: string[] }) {
    await this.db.batch([
      ...(channelId ? [{ sql: 'DELETE FROM user_favourites WHERE channel_id = ?', args: [channelId] }, { sql: 'DELETE FROM user_left_threads WHERE thread_id = ?', args: [channelId] }, { sql: 'DELETE FROM user_closed_dms WHERE channel_id = ?', args: [channelId] }, { sql: 'DELETE FROM notification_settings WHERE scope_id = ?', args: [channelId] }] : []),
      { sql: 'DELETE FROM forwarded_files WHERE message_id IN (SELECT value FROM json_each(?))', args: [JSON.stringify(messageIds)] },
    ], 'write')
  }

  // --- channel permission overwrites

  async overwrites(): Promise<Map<string, Overwrite[]>> {
    const out = new Map<string, Overwrite[]>()
    for (const row of await this.rows('SELECT channel_id, target_id, type, allow, deny FROM channel_overwrites')) {
      const channelId = String(row['channel_id'])
      out.set(channelId, [...(out.get(channelId) ?? []), { id: String(row['target_id']), type: Number(row['type']) as 0 | 1, allow: String(row['allow']), deny: String(row['deny']) }])
    }
    return out
  }

  // One explicit copy. Neither an empty category nor a failed insert may
  // leave the channel in a partly replaced state.
  async copyOverwrites(channel: string, category: string, before: Overwrite[], source: Overwrite[], device: string, current: () => boolean) {
    const result = await this.db.batch([
      { sql: 'DELETE FROM channel_overwrites WHERE channel_id = ?', args: [channel] },
      { sql: `INSERT INTO channel_overwrites (channel_id, target_id, type, allow, deny)
              SELECT ?, target_id, type, allow, deny FROM channel_overwrites WHERE channel_id = ?`, args: [channel, category] },
    ], 'write', read => current() && deviceStays(read, device) && overwritesAre(read, channel, before) && overwritesAre(read, category, source))
    return result.length === 2
  }

  async setOverwrite(channelId: string, overwrite: OverwriteChange) {
    await this.db.execute(overwriteStatement(channelId, overwrite))
  }

  // Several at once or none: false when the channel's are not `before` any more, the device was
  // signed out or `current` ended.
  async setOverwrites(channelId: string, changes: OverwriteChange[], before: Overwrite[], device: string, current: () => boolean) {
    const result = await this.db.batch(changes.map(c => overwriteStatement(channelId, c)), 'write',
      read => current() && deviceStays(read, device) && overwritesAre(read, channelId, before))
    return result.length === changes.length
  }

  // A unit's history is read newest first, SERVICE_HISTORY events at most (serviceEvents): what
  // is older than those can never be shown again, and goes as each event is written.
  async addServiceEvent(e: { unit: string; at: number; kind: string; detail: string | null }) {
    await this.db.batch([
      { sql: 'INSERT INTO service_events (unit, at, kind, detail) VALUES (?, ?, ?, ?)', args: [e.unit, Math.round(e.at), e.kind, e.detail] },
      { sql: 'DELETE FROM service_events WHERE unit = ?1 AND (at, id) < (SELECT at, id FROM service_events WHERE unit = ?1 ORDER BY at DESC, id DESC LIMIT 1 OFFSET ?2)', args: [e.unit, SERVICE_HISTORY - 1] },
    ], 'write')
  }

  async addServiceOwner(unit: string, agent: string, machine: string) {
    await this.db.execute({ sql: 'INSERT INTO service_owners (unit, agent, machine, at) VALUES (?, ?, ?, ?) ON CONFLICT(unit, agent) DO UPDATE SET machine = excluded.machine, at = excluded.at', args: [unit, agent, machine, Date.now()] })
  }

  async dropServiceOwners(unit: string) {
    await this.db.execute({ sql: 'DELETE FROM service_owners WHERE unit = ?', args: [unit] })
  }

  async serviceOwners(): Promise<Array<{ unit: string; agent: string }>> {
    return (await this.rows('SELECT unit, agent FROM service_owners ORDER BY at DESC')).map((r) => ({ unit: String(r['unit']), agent: String(r['agent']) }))
  }

  async serviceEvents(unit: string | null, limit = SERVICE_HISTORY): Promise<Array<{ unit: string; at: number; kind: string; detail: string | null }>> {
    const rows = unit ? await this.rows('SELECT unit, at, kind, detail FROM service_events WHERE unit = ? ORDER BY at DESC, id DESC LIMIT ?', [unit, limit]) : await this.rows('SELECT unit, at, kind, detail FROM service_events ORDER BY at DESC, id DESC LIMIT ?', [limit])
    return rows.map((r) => ({ unit: String(r['unit']), at: Number(r['at']), kind: String(r['kind']), detail: r['detail'] == null ? null : String(r['detail']) }))
  }

  async serviceSnapshots(): Promise<Record<string, unknown>> {
    return Object.fromEntries((await this.rows('SELECT unit, json FROM service_snapshots')).map((r) => [String(r['unit']), JSON.parse(String(r['json']))]))
  }

  async saveServiceSnapshots(units: Array<{ unit: string }>) {
    await this.db.batch([{ sql: 'DELETE FROM service_snapshots', args: [] }, ...units.map((u) => ({ sql: 'INSERT INTO service_snapshots (unit, json) VALUES (?, ?)', args: [u.unit, JSON.stringify(u)] }))], 'write')
  }

  // Returns the secret in clear exactly once, for the bot's env; only its hash is stored.
  // `instead`: the live login it replaces. `also`: written in the same step.
  async addBot(machine: string, guildIds?: string[], { instead, also }: { instead?: string; also?: (clientId: string) => InStatement } = {}): Promise<BotRow & { secret: string }> {
    const secret = crypto.randomBytes(32).toString('hex')
    const row = { machine, clientId: crypto.randomUUID(), secret, secretHash: sha256(secret), createdAt: Date.now(), revokedAt: null }
    // secret stays empty: older hubs' bots table has it NOT NULL without a default.
    await this.writeBot(machine, guildIds, [
      { sql: 'DELETE FROM bots WHERE machine = ?', args: [machine] },
      { sql: "INSERT INTO bots (machine, client_id, secret, secret_hash, created_at) VALUES (?, ?, '', ?, ?)", args: [row.machine, row.clientId, row.secretHash, row.createdAt] },
      ...(also ? [also(row.clientId)] : []),
    ], instead)
    return row
  }

  async listBots(): Promise<BotRow[]> {
    return (await this.rows('SELECT * FROM bots ORDER BY created_at')).map((row) => ({
      machine: String(row['machine']),
      clientId: String(row['client_id']),
      secretHash: String(row['secret_hash']),
      createdAt: Number(row['created_at']),
      revokedAt: row['revoked_at'] == null ? null : Number(row['revoked_at']),
      ...(row['takes'] != null && { takes: String(row['takes']).split(' ') }),
    }))
  }
  async setBotTakes(clientId: string, takes: string[]) {
    const now = takes.join(' ') || null
    await this.db.execute({ sql: 'UPDATE bots SET takes = ? WHERE client_id = ? AND takes IS NOT ?', args: [now, clientId, now] })
  }

  async revokeBot(machine: string): Promise<boolean> {
    const result = await this.db.execute({ sql: 'UPDATE bots SET revoked_at = ? WHERE machine = ? AND revoked_at IS NULL', args: [Date.now(), machine] })
    return result.rowsAffected > 0
  }

  // --- guilds

  // The primary guild from config.json: first, created once.
  async ensureGuild(id: string, name: string) {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO guilds (id, name, position, created_at) VALUES (?, ?, 0, ?)', args: [id, name, Date.now()] })
  }

  async listGuilds(): Promise<GuildRow[]> {
    return (await this.rows('SELECT id, name, icon, position FROM guilds ORDER BY position, created_at')).map((row) => ({
      id: String(row['id']),
      name: String(row['name']),
      icon: row['icon'] == null ? null : String(row['icon']),
      position: Number(row['position']),
    }))
  }

  // A server gone from the hub (home-server.ts): its row and what the hub keeps by it, its chats
  // (channels and threads) and their messages. Its channels and messages are the twin's, removed
  // with its guild. Kept: its custom emoji (a message elsewhere may still show one, community.ts
  // serveEmoji), the record of a Forward the hub made elsewhere of a message in it (forwardedFile:
  // the forward keeps its copy), and the stored files on disk.
  async removeGuild(id: string, chats: string[], messages: string[]) {
    const present = new Set((await this.rows("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => String(r['name'])))
    const inChats = JSON.stringify(chats), inMessages = JSON.stringify(messages)
    const by = (table: string, column: string, list: string) => ({ sql: `DELETE FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`, args: [list] })
    const byChat = (table: string, column = 'channel_id') => by(table, column, inChats)
    const statements = [
      // The search index first: its text rows are found through message_index.
      ...(present.has('message_fts') && present.has('message_index') ? [{ sql: 'DELETE FROM message_fts WHERE rowid IN (SELECT id FROM message_index WHERE channel_id IN (SELECT value FROM json_each(?)))', args: [inChats] }] : []),
      // Each person whose schedules go is told by their revision (schedules.ts), before the rows go.
      ...(present.has('schedules') && present.has('schedule_revisions') ? [{
        sql: `INSERT INTO schedule_revisions (user_id, revision)
              SELECT DISTINCT user_id, 1 FROM schedules WHERE channel_id IN (SELECT value FROM json_each(?))
              ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1`,
        args: [inChats],
      }] : []),
      ...REMOVED_WITH_CHATS.filter(([table]) => present.has(table)).map(([table, column]) => byChat(table, column)),
      ...(present.has('message_origins') ? [by('message_origins', 'message_id', inMessages)] : []),
      by('forwarded_files', 'message_id', inMessages),
      { sql: 'DELETE FROM bot_guilds WHERE guild_id = ?', args: [id] },
      ...(present.has('deleted_channels') ? [{ sql: 'DELETE FROM deleted_channels WHERE guild_id = ?', args: [id] }] : []),
      { sql: 'DELETE FROM user_guild_settings WHERE guild_id = ?', args: [id] },
      { sql: 'DELETE FROM guilds WHERE id = ?', args: [id] },
    ]
    await this.db.batch(statements, 'write')
    for (const row of await this.rows('SELECT user_id FROM user_server_order')) await this.changeServerOrder(String(row['user_id']), (items) => without(items, (server) => server === id))
  }

  async findGuild(idOrName: string): Promise<GuildRow | null> {
    const key = idOrName.toLowerCase()
    return (await this.listGuilds()).find((g) => g.id === idOrName || g.name.toLowerCase() === key) ?? null
  }

  // id: a mirrored guild keeps its Discord id (and may share a name).
  /** `fromDiscord`: a copy, which brings its own channels. `joins`: the machine whose it is, in it from the first moment: found
   *  without it, the server would be somebody else's and shut to it. */
  async addGuild(name: string, { id, fromDiscord = false, joins }: { id?: string; fromDiscord?: boolean; joins?: { machine: string; guildIds: string[] } } = {}): Promise<GuildRow> {
    const clean = cutTo(name.trim(), 100)
    if (!clean) throw new Error('A guild needs a name')
    if (!id && (await this.findGuild(clean))) throw new Error(`guild "${clean}" already exists`)
    const position = Number((await this.rows('SELECT coalesce(max(position), -1) + 1 AS p FROM guilds'))[0]!['p'])
    const row = { id: id ?? snowflake(), name: clean, icon: null, position }
    const made = [
      { sql: 'INSERT INTO guilds (id, name, position, created_at) VALUES (?, ?, ?, ?)', args: [row.id, row.name, row.position, Date.now()] },
      // It is here again: what was left of its removal is not to take it at the next start.
      { sql: 'DELETE FROM leaving_guilds WHERE guild_id = ?', args: [row.id] },
      ...(fromDiscord ? [{ sql: 'INSERT OR IGNORE INTO mirrored_channels (channel_id) VALUES (?)', args: [row.id] }] : []),
    ]
    if (joins) await this.writeBot(joins.machine, joins.guildIds, [], '', made)
    else await this.db.batch(made, 'write')
    return row
  }

  async renameGuild(id: string, name: string) {
    const clean = cutTo(name.trim(), 100)
    if (!clean) throw new Error('A guild needs a name')
    const other = await this.findGuild(clean)
    if (other && other.id !== id) throw new Error(`guild "${clean}" already exists`)
    await this.db.execute({ sql: 'UPDATE guilds SET name = ? WHERE id = ?', args: [clean, id] })
  }

  async setGuildIcon(id: string, icon: string | null) {
    await this.db.execute({ sql: 'UPDATE guilds SET icon = ? WHERE id = ?', args: [icon, id] })
  }

  // --- profiles

  // Everybody's, for each answer that names people: read again once one of them changed.
  async profiles(): Promise<Readonly<Record<string, Readonly<Profile>>>> {
    return this.db.kept('profiles', ['profiles'], () => Object.fromEntries(
      this.db.rowsNow('SELECT user_id, color, show_presence, show_activity, tailscale_login, status, custom_status, custom_status_expires, bio, help_in_bar FROM profiles').map((row) => [
        String(row['user_id']),
        {
          color: row['color'] == null ? null : Number(row['color']),
          showPresence: Number(row['show_presence']) !== 0,
          showActivity: Number(row['show_activity']) !== 0,
          tailscaleLogin: row['tailscale_login'] == null ? null : String(row['tailscale_login']),
          status: String(row['status']) as ChosenStatus,
          customStatus: row['custom_status'] == null ? null : { text: String(row['custom_status']), expiresAt: row['custom_status_expires'] == null ? null : Number(row['custom_status_expires']) },
          bio: row['bio'] == null ? null : String(row['bio']),
          helpInBar: Number(row['help_in_bar']) !== 0,
        },
      ]),
    ))
  }

  async setProfile(userId: string, update: Partial<Profile>) {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO profiles (user_id) VALUES (?)', args: [userId] })
    const columns: Array<[string, InValue]> = []
    if (update.color !== undefined) columns.push(['color', update.color])
    if (update.showPresence !== undefined) columns.push(['show_presence', update.showPresence ? 1 : 0])
    if (update.showActivity !== undefined) columns.push(['show_activity', update.showActivity ? 1 : 0])
    if (update.tailscaleLogin !== undefined) columns.push(['tailscale_login', update.tailscaleLogin])
    if (update.status !== undefined) columns.push(['status', update.status])
    if (update.customStatus !== undefined) columns.push(['custom_status', update.customStatus?.text ?? null], ['custom_status_expires', update.customStatus?.expiresAt ?? null])
    if (update.bio !== undefined) columns.push(['bio', update.bio])
    if (update.helpInBar !== undefined) columns.push(['help_in_bar', update.helpInBar ? 1 : 0])
    if (columns.length === 0) return
    await this.db.execute({ sql: `UPDATE profiles SET ${columns.map(([c]) => `${c} = ?`).join(', ')} WHERE user_id = ?`, args: [...columns.map(([, v]) => v), userId] })
  }

  async setProfileColor(userId: string, color: number | null) {
    await this.setProfile(userId, { color })
  }

  async botGuilds(): Promise<Map<string, string[]>> {
    return memberships(await this.rows(BOT_GUILDS))
  }

  async botUsers(): Promise<Map<string, { userId: string; name: string }>> {
    const out = new Map<string, { userId: string; name: string }>()
    for (const row of await this.rows('SELECT machine, user_id, name FROM bot_users')) out.set(String(row['machine']), { userId: String(row['user_id']), name: String(row['name']) })
    return out
  }

  // Its own user (kept across renames, so it stays the same user), or the shared bot again (name null).
  async setBotUser(machine: string, name: string | null, newId: () => string) {
    if (name === null) return void (await this.db.execute({ sql: 'DELETE FROM bot_users WHERE machine = ?', args: [machine] }))
    await this.db.execute({ sql: 'INSERT INTO bot_users (machine, user_id, name) VALUES (?, ?, ?) ON CONFLICT(machine) DO UPDATE SET name = excluded.name', args: [machine, newId(), name] })
  }

  async setBotGuilds(machine: string, guildIds: string[]) {
    await this.writeBot(machine, guildIds, [])
  }

  // Setup, CLI and mirror share a single check under the write lock, including when a new login
  // would inherit a revoked bot's assignments. A refusal leaves no half-created bot.
  private async writeBot(machine: string, guildIds: string[] | undefined, mint: InStatement[], instead = '', first: InStatement[] = []) {
    const writes = [...first, ...mint]
    if (guildIds) {
      writes.push({ sql: 'DELETE FROM bot_guilds WHERE machine = ?', args: [machine] })
      for (const id of new Set(guildIds)) writes.push({ sql: 'INSERT INTO bot_guilds (machine, guild_id) VALUES (?, ?)', args: [machine, id] })
    }
    await this.db.batch(writes, 'write', (read) => {
      if (mint.length && read({ sql: 'SELECT 1 FROM bots WHERE machine = ? COLLATE NOCASE AND revoked_at IS NULL AND client_id <> ?', args: [machine, instead] }).rows.length) {
        throw new Error(`bot "${machine}" already exists; revoke it first`)
      }
      const config = this.trustConfig?.()
      if (!config && this.trustConfig) throw new Error('Missing hub configuration')
      if (config?.semiTrusted?.length) {
        const current = memberships(read(BOT_GUILDS).rows)
        checkMachineGuilds(config, current, machine, guildIds ?? current.get(machine) ?? [])
      }
      return true
    })
  }

  // Remove invalid legacy assignments in one pass, so another bot leaving cannot reactivate one.
  // Both sides of a semi/semi conflict must be judged against the same original rows.
  async pruneBotGuilds(config: TrustConfig, known: ReadonlySet<string>) {
    if (!config.semiTrusted?.length) return 0
    const removals: InStatement[] = []
    await this.db.batch(removals, 'write', (read) => {
      const current = memberships(read(BOT_GUILDS).rows)
      for (const [machine, ids] of current) {
        if (machineTrust(config, machine) !== 'semi') continue
        const keep = machineGuilds(config, current, machine, known)
        for (const id of ids) if (!keep.includes(id)) removals.push({ sql: 'DELETE FROM bot_guilds WHERE machine = ? AND guild_id = ?', args: [machine, id] })
      }
      return true
    })
    return removals.length
  }

  // --- notifications

  async notificationSettings(userId: string): Promise<Readonly<Record<string, NotificationSetting>>> {
    return this.notificationSettingsNow(userId)
  }

  // Asked for every reader of every message.
  notificationSettingsNow(userId: string): Readonly<Record<string, NotificationSetting>> {
    return this.db.kept('notification settings', ['notification_settings'], () => {
      const people = new Map<string, Record<string, NotificationSetting>>()
      for (const row of this.db.rowsNow('SELECT user_id, scope_id, level, muted_until FROM notification_settings')) {
        let his = people.get(String(row['user_id']))
        if (!his) people.set(String(row['user_id']), (his = {}))
        his[String(row['scope_id'])] = { level: row['level'] == null ? null : (String(row['level']) as NotificationLevel), muted_until: row['muted_until'] == null ? null : Number(row['muted_until']) }
      }
      return people
    }).get(userId) ?? {}
  }

  async setNotificationSetting(userId: string, scopeId: string, setting: NotificationSetting) {
    if (setting.level === null && setting.muted_until === null) {
      await this.db.execute({ sql: 'DELETE FROM notification_settings WHERE user_id = ? AND scope_id = ?', args: [userId, scopeId] })
      return
    }
    await this.db.execute({
      sql: `INSERT INTO notification_settings (user_id, scope_id, level, muted_until) VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, scope_id) DO UPDATE SET level = excluded.level, muted_until = excluded.muted_until`,
      args: [userId, scopeId, setting.level, setting.muted_until],
    })
  }

  async hideMutedGuilds(userId: string): Promise<string[]> {
    return (await this.rows('SELECT guild_id FROM user_guild_settings WHERE user_id = ? AND hide_muted_channels = 1', [userId])).map((row) => String(row['guild_id']))
  }

  async setHideMuted(userId: string, guildId: string, on: boolean) {
    await this.db.execute({
      sql: `INSERT INTO user_guild_settings (user_id, guild_id, hide_muted_channels) VALUES (?, ?, ?)
            ON CONFLICT(user_id, guild_id) DO UPDATE SET hide_muted_channels = excluded.hide_muted_channels`,
      args: [userId, guildId, on ? 1 : 0],
    })
  }

  // A person who is no longer in a guild keeps no settings for it, and no place in the rail.
  async dropGuildSettings(userId: string, guildId: string) {
    await this.db.execute({ sql: 'DELETE FROM user_guild_settings WHERE user_id = ? AND guild_id = ?', args: [userId, guildId] })
    await this.changeServerOrder(userId, (items) => without(items, (id) => id === guildId))
  }

  async serverOrder(userId: string): Promise<ServerOrder> {
    const [row] = await this.rows('SELECT revision, items FROM user_server_order WHERE user_id = ?', [userId])
    return row ? { revision: Number(row['revision']), items: readItems(String(row['items'])) } : { revision: 0, items: [] }
  }

  // Each change is made to what is stored at that moment: one that another device's got in before is made again
  // on top of it. Returns the order after it, and whether this changed it.
  async changeServerOrder(userId: string, change: (items: readonly ServerItem[]) => readonly ServerItem[]): Promise<ServerOrder & { changed: boolean }> {
    for (;;) {
      const was = await this.serverOrder(userId)
      const items = change(was.items)
      if (JSON.stringify(items) === JSON.stringify(was.items)) return { ...was, changed: false }
      const revision = was.revision + 1
      const { rowsAffected } = await this.db.execute({
        sql: `INSERT INTO user_server_order (user_id, revision, items) VALUES (?, ?, ?)
              ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, items = excluded.items WHERE revision = ?`,
        args: [userId, revision, JSON.stringify(items), was.revision],
      })
      if (rowsAffected) return { revision, items: [...items], changed: true }
    }
  }

  // The receipts only this database has: sends taken by a version of the hub from before they were
  // written with the message, in the twin's. An ordinary start finds none. SQLite compares the two:
  // reading out the whole list, which grows with every message, kept the port closed for seconds.
  // What was here a day before the last look was compared then: since, such a version can only have
  // added newer ones.
  receiptsNotIn(twinDb: string) {
    const db = new DatabaseSync(this.db.file, { readOnly: true })
    try {
      db.prepare('ATTACH ? AS twin').run(twinDb)
      const flags = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'hub_flags'").get()
      const looked = Number((flags && db.prepare('SELECT value FROM hub_flags WHERE name = ?').get(LOOKED))?.['value'] ?? 0)
      return db.prepare(`SELECT channel_id AS channelId, author_id AS authorId, nonce, message_id AS messageId, created_at AS createdAt FROM message_nonces
        WHERE created_at >= ? AND NOT EXISTS (SELECT 1 FROM twin."MessageReceipt" r WHERE r."channelId" = channel_id AND r."authorId" = author_id AND r."nonce" = message_nonces.nonce)`)
        .all(looked - 86_400_000) as Array<{ channelId: string; authorId: string; nonce: string; messageId: string; createdAt: number }>
    } finally {
      db.close()
    }
  }

  // Those it gave are with their messages now.
  async receiptsTaken() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS hub_flags (name TEXT PRIMARY KEY, value INTEGER NOT NULL)')
    await this.db.execute({ sql: 'INSERT INTO hub_flags (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', args: [LOOKED, Date.now()] })
  }

  async saveNonce(channelId: string, authorId: string, nonce: string, messageId: string) {
    await this.db.execute({ sql: 'INSERT OR IGNORE INTO message_nonces (channel_id, author_id, nonce, message_id, created_at) VALUES (?, ?, ?, ?, ?)', args: [channelId, authorId, nonce, messageId, Date.now()] })
  }

  // Takes a person's attempt (attempts.ts): null when it is theirs now, else the earlier one under it.
  // `id`: what will be made, when that is known before it is.
  async claimCommandAttempt(userId: string, attempt: string, fingerprint: string, id: string | null = null, now = Date.now()): Promise<{ fingerprint: string; interactionId: string | null } | null> {
    const [, added, earlier] = await this.db.batch([
      { sql: 'DELETE FROM command_attempts WHERE created_at < ?', args: [now - COMMAND_ATTEMPT_MS] },
      { sql: 'INSERT OR IGNORE INTO command_attempts (user_id, attempt, fingerprint, interaction_id, created_at) VALUES (?, ?, ?, ?, ?)', args: [userId, attempt, fingerprint, id, now] },
      { sql: 'SELECT fingerprint, interaction_id FROM command_attempts WHERE user_id = ? AND attempt = ?', args: [userId, attempt] },
    ], 'write')
    if (added!.rowsAffected > 0) return null
    const row = earlier!.rows[0]!
    return { fingerprint: String(row['fingerprint']), interactionId: row['interaction_id'] == null ? null : String(row['interaction_id']) }
  }

  async commandAttemptStarted(userId: string, attempt: string, interactionId: string) {
    await this.db.execute({ sql: 'UPDATE command_attempts SET interaction_id = ? WHERE user_id = ? AND attempt = ?', args: [interactionId, userId, attempt] })
  }

  // Nothing was sent to the bot: the attempt is free again.
  async releaseCommandAttempt(userId: string, attempt: string) {
    await this.db.execute({ sql: 'DELETE FROM command_attempts WHERE user_id = ? AND attempt = ? AND interaction_id IS NULL', args: [userId, attempt] })
  }

  async leftThreads(userId: string): Promise<string[]> {
    return (await this.rows('SELECT thread_id FROM user_left_threads WHERE user_id = ?', [userId])).map((row) => String(row['thread_id']))
  }

  // True when it changed.
  async setLeftThread(userId: string, threadId: string, left: boolean) {
    const result = left
      ? await this.db.execute({ sql: 'INSERT OR IGNORE INTO user_left_threads (user_id, thread_id, left_at) VALUES (?, ?, ?)', args: [userId, threadId, Date.now()] })
      : await this.db.execute({ sql: 'DELETE FROM user_left_threads WHERE user_id = ? AND thread_id = ?', args: [userId, threadId] })
    return result.rowsAffected > 0
  }

  // Tells a removed and re-added subscription apart, even with the same keys in the same
  // millisecond. Only reads made by this running Hub can still be waiting to send.
  private lastSubscriptionAt = 0

  // An endpoint is one browser, and it belongs to the pairing that subscribed it last: a browser
  // signed in again, or by someone else, takes it from its earlier pairing in the same write.
  async setPushSubscription(deviceId: string, target: { endpoint: string; p256dh: string; auth: string; calls?: string | null }) {
    this.lastSubscriptionAt = Math.max(Date.now(), this.lastSubscriptionAt + 1)
    await this.db.batch([
      { sql: 'DELETE FROM push_subscriptions WHERE endpoint = ? AND device_id != ?', args: [target.endpoint, deviceId] },
      // So does the address where it rings: the two need not change at the same time.
      { sql: 'UPDATE push_subscriptions SET calls = NULL WHERE calls = ? AND device_id != ?', args: [target.calls ?? null, deviceId] },
      {
        sql: `INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth, created_at, calls) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(device_id) DO UPDATE SET endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at, calls = excluded.calls`,
        args: [deviceId, target.endpoint, target.p256dh, target.auth, this.lastSubscriptionAt, target.calls ?? null],
      },
    ], 'write')
  }

  async deletePushSubscription(deviceId: string) {
    await this.db.execute({ sql: 'DELETE FROM push_subscriptions WHERE device_id = ?', args: [deviceId] })
  }

  /** Those of browsers, which took the hub's key. An app's address at Apple has nothing to do with it. */
  async deleteBrowserSubscriptions(apples: (endpoint: string) => boolean) {
    for (const { deviceId, endpoint } of await this.pushSubscriptions()) if (!apples(endpoint)) await this.deletePushSubscription(deviceId)
  }

  // Subscriptions of devices that are not revoked.
  // userId null: the owner's device.
  async pushSubscriptions(): Promise<PushSubscription[]> {
    const rows = await this.rows(`SELECT p.device_id, d.user_id, d.created_at AS paired, p.created_at AS subscribed, p.endpoint, p.p256dh, p.auth, p.calls
      FROM push_subscriptions p JOIN devices d ON d.id = p.device_id WHERE d.revoked_at IS NULL`)
    return rows.map((row) => {
      const subscribedAt = Number(row['subscribed'])
      this.lastSubscriptionAt = Math.max(this.lastSubscriptionAt, subscribedAt)
      return { deviceId: String(row['device_id']), userId: row['user_id'] == null ? null : String(row['user_id']),
        pairedAt: Number(row['paired']), subscribedAt, endpoint: String(row['endpoint']), p256dh: String(row['p256dh']), auth: String(row['auth']), calls: row['calls'] == null ? null : String(row['calls']) }
    })
  }

  // The same pairing, owner and subscription as when it was read, and no other live pairing
  // holds its endpoint (then it is not clear whose browser it is: only rows written before a new
  // subscription took the endpoint over can be left that way).
  private subscriptionMatch(t: PushSubscription) {
    return {
      sql: `SELECT p.device_id FROM push_subscriptions p JOIN devices d ON d.id = p.device_id
            WHERE p.device_id = ? AND d.user_id IS ? AND d.revoked_at IS NULL AND d.created_at = ?
              AND p.created_at = ? AND p.endpoint = ? AND p.p256dh = ? AND p.auth = ?
              AND NOT EXISTS (SELECT 1 FROM push_subscriptions other JOIN devices paired ON paired.id = other.device_id
                WHERE other.endpoint = p.endpoint AND other.device_id != p.device_id AND paired.revoked_at IS NULL)`,
      args: [t.deviceId, t.userId, t.pairedAt, t.subscribedAt, t.endpoint, t.p256dh, t.auth],
    }
  }

  currentSubscription(t: PushSubscription) {
    const { sql, args } = this.subscriptionMatch(t)
    return this.db.rowsNow(sql, args).length === 1
  }

  // A late "gone" answers for the subscription that was sent to, never a replacement.
  async dropGoneSubscription(t: PushSubscription) {
    const { sql, args } = this.subscriptionMatch(t)
    await this.db.execute({ sql: `DELETE FROM push_subscriptions WHERE device_id IN (${sql})`, args })
  }

  // Only where it rings: its alerts still have their address.
  async dropGoneRing(t: PushSubscription) {
    await this.db.execute({ sql: 'UPDATE push_subscriptions SET calls = NULL WHERE device_id = ? AND calls = ?', args: [t.deviceId, t.calls] })
  }

  currentAppSession(deviceId: string, userId: string, ownerId: string, session?: { token: string; kind: SessionKind }) {
    return this.currentSession(deviceId, userId, ownerId, session)?.kind === 'app'
  }

  /** The device a session still signs in, when it is this device and this person's; null once it ended. */
  currentSession(deviceId: string, userId: string, ownerId: string, session?: { token: string; kind: SessionKind }) {
    const device = session && this.sessionDeviceNow(session.token, session.kind)
    return device && device.id === deviceId && (device.userId ?? ownerId) === userId ? device : null
  }

  // --- devices and pairing

  // userId: who the new device belongs to (null: the owner). An invite for a new person lasts longer.
  // A device name of '' lets the device name itself when it pairs.
  // madeBy: the device it is made on. places: how many it lets in.
  async createPairing(deviceName: string, { userId = null, ttlMs = 10 * 60_000, madeBy = null, places = 1 }: { userId?: string | null; ttlMs?: number; madeBy?: string | null; places?: number } = {}): Promise<string> {
    // 10 characters of Crockford-ish base32: ~50 bits.
    for (;;) {
      const code = randomCode(10)
      const added = await this.db.execute({ sql: 'INSERT OR IGNORE INTO pairings (code_hash, device_name, expires_at, user_id, created_at, made_by, places) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [sha256(code), deviceName, Date.now() + ttlMs, userId, Date.now(), madeBy, places] })
      if (!added.rowsAffected) continue
      this.onDevices()
      return code
    }
  }

  // Add a device: the full code (QR, app link) and a 6-character one (~29 bits) a person types from
  // another screen, both for the same places. Only typed codes come under the hub-wide guess cap,
  // so many peers guessing can never stop a QR or a link from working.
  async createDevicePairing(deviceName: string, { userId = null, ttlMs = 10 * 60_000, madeBy = null, places = 1 }: { userId?: string | null; ttlMs?: number; madeBy?: string | null; places?: number } = {}): Promise<{ code: string; short: string }> {
    const code = await this.createPairing(deviceName, { userId, ttlMs, madeBy, places })
    for (;;) {
      const short = randomCode(SHORT_CODE_LENGTH)
      const taken = await this.rows('SELECT 1 FROM pairings WHERE short_hash = ? AND used_at IS NULL AND expires_at > ?', [sha256(short), Date.now()])
      if (taken.length) continue
      await this.db.execute({ sql: 'UPDATE pairings SET short_hash = ? WHERE code_hash = ?', args: [sha256(short), sha256(code)] })
      return { code, short }
    }
  }

  /** The ids of a server's codes that still let somebody in, the newest first. */
  async openCodesFor(userId: string): Promise<string[]> {
    return (await this.rows('SELECT code_hash FROM pairings WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC', [userId, Date.now()])).map((r) => codeId(String(r['code_hash'])))
  }

  /** A code by the id that names it and opens nothing: how many places it has, who took one, and who made it for whom. */
  async codeById(id: string): Promise<{ codeHash: string; userId: string | null; madeBy: string | null; until: number; places: number; open: boolean; taken: Array<{ device: string; name: string; userId: string | null }> } | null> {
    const row = (await this.rows('SELECT * FROM pairings')).find((r) => codeId(String(r['code_hash'])) === id)
    if (!row) return null
    const codeHash = String(row['code_hash']), until = Number(row['expires_at'])
    const uses = await this.rows('SELECT u.device_id, u.user_id, d.name FROM pairing_uses u LEFT JOIN devices d ON d.id = u.device_id WHERE u.code_hash = ? ORDER BY u.at, u.rowid', [codeHash])
    return {
      codeHash, until, places: Number(row['places']), open: row['used_at'] == null && until > Date.now(),
      userId: row['user_id'] == null ? null : String(row['user_id']), madeBy: row['made_by'] == null ? null : String(row['made_by']),
      taken: uses.map((u) => ({ device: String(u['device_id']), name: String(u['name'] ?? ''), userId: u['user_id'] == null ? null : String(u['user_id']) })),
    }
  }

  // What became of a code someone was shown: still waiting, used (by which device), or expired.
  async pairingOutcome(code: string, userId: string | null): Promise<{ state: 'ready' | 'used' | 'expired'; device: string | null }> {
    const [row] = await this.rows(`SELECT p.used_at, p.expires_at, p.user_id, d.name FROM pairings p LEFT JOIN devices d ON d.id = p.device_id WHERE p.${codeColumn(code)} = ?`, [sha256(normalizeCode(code))])
    if (!row || (row['user_id'] == null ? null : String(row['user_id'])) !== userId) return { state: 'expired', device: null }
    if (row['used_at'] != null) return { state: 'used', device: row['name'] == null ? null : String(row['name']) }
    return { state: Number(row['expires_at']) > Date.now() ? 'ready' : 'expired', device: null }
  }

  async findPairing(code: string): Promise<{ codeHash: string; deviceName: string; userId: string | null } | null> {
    const [row] = await this.rows(`SELECT * FROM pairings WHERE ${codeColumn(code)} = ? AND used_at IS NULL AND expires_at > ?`, [sha256(normalizeCode(code)), Date.now()])
    return row ? { codeHash: String(row['code_hash']), deviceName: String(row['device_name']), userId: row['user_id'] == null ? null : String(row['user_id']) } : null
  }

  // What became of a pairing code: still usable, used, or expired (or unknown, counted as expired).
  async pairingState(code: string): Promise<'ready' | 'used' | 'expired'> {
    return (await this.codeState(code)).replace('unknown', 'expired') as 'ready' | 'used' | 'expired'
  }

  // The same, telling apart a code this hub never made (or replaced) from one that expired.
  async codeState(code: string): Promise<'ready' | 'used' | 'expired' | 'unknown'> {
    const [row] = await this.rows(`SELECT used_at, expires_at FROM pairings WHERE ${codeColumn(code)} = ?`, [sha256(normalizeCode(code))])
    if (!row) return 'unknown'
    if (row['used_at'] != null) return 'used'
    return Number(row['expires_at']) > Date.now() ? 'ready' : 'expired'
  }

  /** Which device each one was added on, for those whose code came from another device. */
  async addedOn(): Promise<Map<string, string>> {
    return new Map((await this.rows('SELECT device_id, made_by FROM pairings WHERE device_id IS NOT NULL AND made_by IS NOT NULL UNION SELECT u.device_id, p.made_by FROM pairing_uses u JOIN pairings p ON p.code_hash = u.code_hash WHERE p.made_by IS NOT NULL')).map((r) => [String(r['device_id']), String(r['made_by'])]))
  }

  /** Who else was let in on each device: by a code that still opens, or that was used by somebody who is still in, on whatever device. */
  async invitedOn(): Promise<Array<{ device: string; userId: string }>> {
    return (await this.rows(`SELECT DISTINCT p.made_by, p.user_id FROM pairings p JOIN devices m ON m.id = p.made_by
      WHERE p.user_id IS NOT NULL AND p.user_id NOT LIKE 'guild:%' AND p.user_id IS NOT m.user_id AND CASE WHEN p.used_at IS NULL THEN p.expires_at > ? ELSE EXISTS (SELECT 1 FROM devices d WHERE d.user_id = p.user_id AND d.revoked_at IS NULL) END
      UNION SELECT p.made_by, u.user_id FROM pairing_uses u JOIN pairings p ON p.code_hash = u.code_hash JOIN devices m ON m.id = p.made_by
      WHERE p.user_id LIKE 'guild:%' AND EXISTS (SELECT 1 FROM devices d WHERE d.user_id = u.user_id AND d.revoked_at IS NULL)`, [Date.now()])).map((r) => ({ device: String(r['made_by']), userId: String(r['user_id']) }))
  }

  /** Takes one place of a code for a new device with the key it signs in by, all of it or nothing: two who come at once never
   *  both have the last, and no place is gone for a device that cannot come in. Null: no place was left. */
  async enrol(codeHash: string, name: string, userId: string | null, kind: DeviceKind, key: { credential: Omit<CredentialRow, 'deviceId'> } | { id: string; publicKey: Buffer; approvalKey: Buffer | null }): Promise<DeviceRow | null> {
    const row = newDevice(name, userId, kind), now = Date.now()
    const [taken] = await this.db.batch([
      { sql: 'UPDATE pairings SET taken = taken + 1, device_id = ?, used_at = CASE WHEN taken + 1 >= places THEN ? END WHERE code_hash = ? AND used_at IS NULL AND taken < places AND expires_at > ?', args: [row.id, now, codeHash, now] },
      ...[
        insertDevice(row),
        { sql: 'INSERT INTO pairing_uses (code_hash, device_id, user_id, at) VALUES (?, ?, ?, ?)', args: [codeHash, row.id, userId, now] },
        'credential' in key ? insertCredential({ ...key.credential, deviceId: row.id }) : insertAppKey(key.id, row.id, key.publicKey, key.approvalKey),
      ].map(({ sql, args }) => ({ sql: sql.replace(/ VALUES \((.*)\)$/, ' SELECT $1 WHERE changes() > 0'), args })),
    ], 'write')
    if (!taken!.rowsAffected) return null
    this.onDevices()
    return row
  }

  /** Who came in by a code for a server, and has a device still. */
  async enrolledByServer(): Promise<Array<{ userId: string; guildId: string }>> {
    return (await this.rows(`SELECT u.user_id, p.user_id AS server FROM pairing_uses u JOIN pairings p ON p.code_hash = u.code_hash JOIN devices d ON d.id = u.device_id
      WHERE p.user_id LIKE 'guild:%' AND d.revoked_at IS NULL`)).flatMap((r) => { const guildId = serverOf(String(r['server'])); return guildId ? [{ userId: String(r['user_id']), guildId }] : [] })
  }

  /** The device this code made for this app's key, until it has signed in: the app asks once more, for an answer that never came. */
  async enrolledBefore(code: string, publicKey: Buffer): Promise<{ keyId: string; device: DeviceRow } | null> {
    const [row] = await this.rows(`SELECT k.key_id, d.* FROM app_keys k JOIN devices d ON d.id = k.device_id JOIN pairing_uses u ON u.device_id = d.id JOIN pairings p ON p.code_hash = u.code_hash
      WHERE k.public_key = ? AND d.revoked_at IS NULL AND d.last_seen_at IS NULL AND p.${codeColumn(code)} = ?`, [publicKey, sha256(normalizeCode(code))])
    return row ? { keyId: String(row['key_id']), device: deviceFromRow(row) } : null
  }

  // Called when a person's way in, or what they confirm with, may have changed: a device, its key or a pairing code made or gone.
  onDevices = () => { for (const told of this.deviceListeners) told() }
  readonly deviceListeners = new Set<() => void>()

  // Who can sign in: people with a device, or with a code to make one. With how many devices.
  async waysIn(): Promise<Map<string, number>> {
    const rows = await this.rows(`SELECT user_id, 1 AS n FROM devices WHERE revoked_at IS NULL AND user_id IS NOT NULL
      UNION ALL SELECT user_id, 0 FROM pairings WHERE used_at IS NULL AND expires_at > ? AND user_id IS NOT NULL`, [Date.now()])
    const out = new Map<string, number>()
    for (const r of rows) out.set(String(r['user_id']), (out.get(String(r['user_id'])) ?? 0) + Number(r['n']))
    return out
  }

  // Who ever had a way in here: a device or a code, used, ended or not, or a Tailscale login.
  async everLetIn(): Promise<Set<string>> {
    const rows = await this.rows('SELECT user_id FROM devices UNION SELECT user_id FROM pairings UNION SELECT user_id FROM profiles WHERE tailscale_login IS NOT NULL')
    return new Set(rows.flatMap((r) => (r['user_id'] == null ? [] : [String(r['user_id'])])))
  }

  // Codes of a person that were not used yet: none of them makes a device any more.
  async dropPairings(userId: string): Promise<number> {
    const { rowsAffected } = await this.db.execute({ sql: 'UPDATE pairings SET expires_at = 0 WHERE user_id = ? AND used_at IS NULL AND expires_at > ?', args: [userId, Date.now()] })
    return rowsAffected
  }

  // The owner's codes that still make a device (a code without a person is the owner's), and those that let anybody into a server. The id names a code, it opens nothing.
  async openPairings(ownerId: string): Promise<Array<{ id: string; name: string; createdAt: number | null }>> {
    return (await this.rows('SELECT code_hash, device_name, created_at FROM pairings WHERE (user_id IS NULL OR user_id = ? OR user_id LIKE \'guild:%\') AND used_at IS NULL AND expires_at > ?', [ownerId, Date.now()]))
      .map((r) => ({ id: codeId(String(r['code_hash'])), name: String(r['device_name'] ?? ''), createdAt: r['created_at'] == null ? null : Number(r['created_at']) }))
  }

  async dropPairing(id: string) {
    const hashes = (await this.rows('SELECT code_hash FROM pairings WHERE used_at IS NULL')).map((r) => String(r['code_hash'])).filter((h) => codeId(h) === id)
    for (const hash of hashes) await this.db.execute({ sql: 'UPDATE pairings SET expires_at = 0 WHERE code_hash = ?', args: [hash] })
  }

  async createDevice(name: string, userId: string | null = null, kind: DeviceKind = 'web', local = false): Promise<DeviceRow> {
    const row = newDevice(name, userId, kind, local)
    await this.db.execute(insertDevice(row))
    this.onDevices()
    return row
  }

  // Shared by all who ask until a device changes: not to be written to.
  async listDevices(): Promise<readonly DeviceRow[]> {
    return this.db.kept('devices', ['devices'], () => this.db.rowsNow('SELECT * FROM devices ORDER BY created_at').map(deviceFromRow))
  }

  async deviceApps(): Promise<Map<string, { version: string; build: string | null; platform: string | null; ui: DeviceUi | null; autoUpdate: boolean | null; at: number }>> {
    return new Map((await this.rows('SELECT device_id, version, build, platform, ui, auto_update, at FROM device_apps')).map((r) => [String(r['device_id']), { version: String(r['version']), build: r['build'] === null ? null : String(r['build']), platform: r['platform'] === null ? null : String(r['platform']), ui: r['ui'] ? (JSON.parse(String(r['ui'])) as DeviceUi) : null, autoUpdate: r['auto_update'] == null ? null : Number(r['auto_update']) === 1, at: Number(r['at']) }]))
  }

  // ui undefined: the app did not say (its connect header), so the UI it last named stays.
  async setDeviceApp(deviceId: string, app: { version: string; build: string | null; platform: string | null; ui?: DeviceUi | null; autoUpdate?: boolean | null }) {
    const ui = app.ui === undefined ? null : JSON.stringify(app.ui)
    const auto = app.autoUpdate == null ? null : app.autoUpdate ? 1 : 0
    await this.db.execute({ sql: `INSERT INTO device_apps (device_id, version, build, platform, ui, auto_update, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET version = excluded.version, build = excluded.build, platform = excluded.platform, auto_update = excluded.auto_update, at = excluded.at${app.ui === undefined ? '' : ', ui = excluded.ui'}`, args: [deviceId, app.version, app.build, app.platform, ui, auto, Date.now()] })
  }

  async deviceLoaded(): Promise<Map<string, DeviceLoaded>> {
    return new Map((await this.rows('SELECT device_id, seq, commit_sha, at FROM device_ui_loaded')).map((r) => [String(r['device_id']), { seq: Number(r['seq']), commit: r['commit_sha'] === null ? null : String(r['commit_sha']), at: Number(r['at']) }]))
  }

  // A report that waited on the device does not replace a newer one.
  async setDeviceLoaded(deviceId: string, loaded: DeviceLoaded) {
    await this.db.execute({ sql: 'INSERT INTO device_ui_loaded (device_id, seq, commit_sha, at) VALUES (?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET seq = excluded.seq, commit_sha = excluded.commit_sha, at = excluded.at WHERE excluded.at >= device_ui_loaded.at', args: [deviceId, loaded.seq, loaded.commit, loaded.at] })
  }

  async setDeviceHeld(deviceId: string, had: number, given: number) {
    await this.db.execute({ sql: 'INSERT INTO device_ui_held (device_id, had, given, at) VALUES (?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET had = excluded.had, given = excluded.given, at = excluded.at', args: [deviceId, had, given, Date.now()] })
  }

  /** The bundles the devices may run or keep, by what they said since then, the last heard of first. */
  async heldBundles(since: number): Promise<number[]> {
    const rows = await this.rows(`SELECT seq, MAX(at) AS heard FROM (SELECT seq, at FROM device_ui_loaded UNION ALL SELECT had, at FROM device_ui_held UNION ALL SELECT given, at FROM device_ui_held) WHERE at >= ${since} GROUP BY seq ORDER BY heard DESC, seq DESC`)
    return rows.map((r) => Number(r['seq']))
  }

  // Each at most once a minute: many alerts in a row say no more than one.
  private proven = new Map<string, number>()
  async proveAlert(deviceId: string, what: 'handheld' | 'sent_at' | 'arrived_at' | 'failed_at', at = Date.now()) {
    const key = `${deviceId} ${what}`
    if ((this.proven.get(key) ?? 0) > (what === 'handheld' ? 0 : at - 60_000)) return
    this.proven.set(key, at)
    // The other way round is news, however soon after: a test that comes through takes the line of a refusal away.
    if (what === 'failed_at') for (const was of ['sent_at', 'arrived_at']) this.proven.delete(`${deviceId} ${was}`)
    else this.proven.delete(`${deviceId} failed_at`)
    await this.db.execute({ sql: `INSERT INTO alert_proofs (device_id, ${what}) VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET ${what} = max(coalesce(${what}, 0), excluded.${what})`, args: [deviceId, what === 'handheld' ? 1 : at] })
  }

  async alertProofs(): Promise<Map<string, AlertProof>> {
    const at = (value: unknown) => (value == null ? undefined : Number(value))
    return new Map((await this.rows('SELECT * FROM alert_proofs')).map((r) => [String(r['device_id']), JSON.parse(JSON.stringify({ handheld: r['handheld'] ? true : undefined, sentAt: at(r['sent_at']), arrivedAt: at(r['arrived_at']), failedAt: at(r['failed_at']) })) as AlertProof]))
  }

  async renameDevice(id: string, name: string) {
    await this.db.execute({ sql: 'UPDATE devices SET name = ? WHERE id = ? AND revoked_at IS NULL', args: [name, id] })
  }

  async getDevice(id: string): Promise<DeviceRow | null> {
    const [row] = await this.rows('SELECT * FROM devices WHERE id = ?', [id])
    return row ? deviceFromRow(row) : null
  }

  // Revokes by id or name. Returns the revoked device ids.
  async revokeDevice(idOrName: string): Promise<string[]> {
    const devices = (await this.listDevices()).filter((device) => !device.revokedAt && (device.id === idOrName || device.name === idOrName))
    for (const device of devices) {
      await this.db.execute({ sql: 'UPDATE devices SET revoked_at = ? WHERE id = ?', args: [Date.now(), device.id] })
      await this.db.execute({ sql: 'DELETE FROM sessions WHERE device_id = ?', args: [device.id] })
      await this.db.execute({ sql: 'DELETE FROM push_subscriptions WHERE device_id = ?', args: [device.id] })
      await this.db.execute({ sql: 'DELETE FROM owed_alerts WHERE device_id = ?', args: [device.id] })
      await this.db.execute({ sql: 'DELETE FROM alert_proofs WHERE device_id = ?', args: [device.id] })
      // An invitation of somebody else goes on, and is named (invitedOn). A code for nobody is the owner's, whose device may bear his number.
      await this.db.execute({ sql: 'UPDATE pairings SET expires_at = 0 WHERE made_by = ? AND (user_id IS NULL OR user_id = ? OR user_id LIKE \'guild:%\') AND used_at IS NULL', args: [device.id, device.userId] })
    }
    this.onDevices()
    return devices.map((device) => device.id)
  }

  async addCredential(credential: CredentialRow) {
    await this.db.execute(insertCredential(credential))
    this.onDevices()
  }

  // Whether this device has anything behind a user check to confirm with: a passkey, or an app's approval key.
  async canConfirm(deviceId: string): Promise<boolean> {
    return (await this.rows('SELECT 1 FROM credentials WHERE device_id = ? UNION ALL SELECT 1 FROM app_keys WHERE device_id = ? AND approval_key IS NOT NULL', [deviceId, deviceId])).length > 0
  }

  // Of these devices, those canConfirm says yes for.
  async confirmers(deviceIds: string[]): Promise<Set<string>> {
    const all = new Set((await this.rows('SELECT device_id FROM credentials UNION SELECT device_id FROM app_keys WHERE approval_key IS NOT NULL')).map((r) => String(r['device_id'])))
    return new Set(deviceIds.filter((id) => all.has(id)))
  }

  async getCredential(id: string): Promise<CredentialRow | null> {
    const [row] = await this.rows('SELECT * FROM credentials WHERE id = ?', [id])
    if (!row) return null
    const key = row['public_key']
    return {
      id: String(row['id']),
      deviceId: String(row['device_id']),
      publicKey: key instanceof ArrayBuffer ? new Uint8Array(key) : new Uint8Array(key as unknown as Uint8Array),
      counter: Number(row['counter']),
      transports: JSON.parse(String(row['transports'])) as string[],
    }
  }

  async addAppKey(keyId: string, deviceId: string, publicKey: Buffer, approvalKey: Buffer | null = null) {
    await this.db.execute(insertAppKey(keyId, deviceId, publicKey, approvalKey))
    this.onDevices()
  }

  /** The device can approve no more. The key its app signs in with stays. */
  async dropApprovalKey(deviceId: string) {
    await this.db.execute({ sql: 'UPDATE app_keys SET approval_key = NULL WHERE device_id = ?', args: [deviceId] })
    this.onDevices()
  }

  async getAppKey(keyId: string): Promise<{ deviceId: string; publicKey: Buffer; approvalKey: Buffer | null } | null> {
    const [row] = await this.rows('SELECT * FROM app_keys WHERE key_id = ?', [keyId])
    if (!row) return null
    const bytes = (key: unknown) => Buffer.from(key instanceof ArrayBuffer ? new Uint8Array(key) : (key as Uint8Array))
    return { deviceId: String(row['device_id']), publicKey: bytes(row['public_key']), approvalKey: row['approval_key'] == null ? null : bytes(row['approval_key']) }
  }

  async updateCredentialCounter(id: string, counter: number) {
    await this.db.executeHere({ sql: 'UPDATE credentials SET counter = ? WHERE id = ?', args: [counter, id] })
  }

  // --- sessions (only the hash of the cookie value is stored)

  // A cookie session's token only works as a cookie, a bearer one only as a bearer.
  async createSession(deviceId: string, ttlMs = 30 * 24 * 3600_000, kind: SessionKind = 'cookie'): Promise<{ token: string; expiresAt: number }> {
    const token = crypto.randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + ttlMs
    await this.db.executeHere({ sql: 'INSERT INTO sessions (token_hash, device_id, created_at, expires_at, kind) VALUES (?, ?, ?, ?, ?)', args: [sha256(token), deviceId, Date.now(), expiresAt, kind] })
    return { token, expiresAt }
  }

  private sessionDeviceNow(token: string, kind: SessionKind) {
    const [row] = this.db.rowsNow(
      `SELECT devices.* FROM sessions JOIN devices ON devices.id = sessions.device_id
       WHERE sessions.token_hash = ? AND sessions.kind = ? AND sessions.expires_at > ? AND devices.revoked_at IS NULL`,
      [sha256(token), kind, Date.now()],
    )
    return row ? deviceFromRow(row) : null
  }

  async sessionDevice(token: string, kind: SessionKind = 'cookie'): Promise<DeviceRow | null> {
    const device = this.sessionDeviceNow(token, kind)
    if (!device) return null
    if (!device.lastSeenAt || Date.now() - device.lastSeenAt > 60_000) {
      // No reason to refuse him: with a full disk he still reads.
      await this.db.executeHere({ sql: 'UPDATE devices SET last_seen_at = ? WHERE id = ?', args: [Date.now(), device.id] }).catch((error) => { if (!diskFull(error)) throw error })
    }
    return device
  }

  // Signing out also ends the pairing's Web Push and what its app is owed: it no longer speaks for the pairing.
  async deleteSession(token: string) {
    const hash = sha256(token)
    await this.db.batch([
      { sql: 'DELETE FROM push_subscriptions WHERE device_id IN (SELECT device_id FROM sessions WHERE token_hash = ?)', args: [hash] },
      { sql: 'DELETE FROM owed_alerts WHERE device_id IN (SELECT device_id FROM sessions WHERE token_hash = ?)', args: [hash] },
      { sql: 'DELETE FROM sessions WHERE token_hash = ?', args: [hash] },
    ], 'write')
  }

  // --- attachments

  async addAttachment(row: AttachmentRow) {
    await this.db.execute({
      // Replaced on a second save of the same id (a re-run import copying a file again).
      sql: `INSERT OR REPLACE INTO attachments (id, filename, content_type, size, duration_secs, waveform, width, height, uploaded_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [row.id, row.filename, row.contentType, row.size, row.durationSecs, row.waveform, row.width, row.height, row.uploadedBy, Date.now()],
    })
  }

  async getAttachment(id: string): Promise<AttachmentRow | null> {
    const [row] = await this.rows('SELECT * FROM attachments WHERE id = ?', [id])
    if (!row) return null
    const num = (key: string) => (row[key] == null ? null : Number(row[key]))
    return {
      id: String(row['id']),
      filename: String(row['filename']),
      contentType: String(row['content_type']),
      size: Number(row['size']),
      durationSecs: num('duration_secs'),
      waveform: row['waveform'] == null ? null : String(row['waveform']),
      width: num('width'),
      height: num('height'),
      uploadedBy: String(row['uploaded_by']),
      tint: row['tint'] == null ? null : String(row['tint']),
    }
  }

  async setTint(id: string, tint: string) {
    await this.db.execute({ sql: 'UPDATE attachments SET tint = ? WHERE id = ? AND tint IS NULL', args: [tint, id] })
  }

  async unsizedFilms(): Promise<string[]> {
    return (await this.rows("SELECT id FROM attachments WHERE content_type LIKE 'video/%' AND upright IS NULL ORDER BY created_at DESC")).map((row) => String(row['id']))
  }

  async setFilmSize(id: string, width: number, height: number) {
    await this.db.execute({ sql: 'UPDATE attachments SET width = ?, height = ?, upright = 1 WHERE id = ?', args: [width, height, id] })
  }

  /** What the hub knows of these files beside what their messages say: a picture's colours, and its size. */
  async looks(ids: string[]): Promise<Map<string, { tint?: string; width?: number; height?: number; upright?: boolean }>> {
    if (!ids.length) return new Map()
    const rows = await this.rows('SELECT id, tint, width, height, upright FROM attachments WHERE (tint IS NOT NULL OR width IS NOT NULL) AND id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)])
    return new Map(rows.map((row) => [String(row['id']), { ...(row['tint'] != null && { tint: String(row['tint']) }), ...(row['width'] != null && row['height'] != null && { width: Number(row['width']), height: Number(row['height']), upright: row['upright'] === 1 }) }]))
  }
}

export const SHORT_CODE_LENGTH = 6
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
export const randomCode = (length: number) => Array.from(crypto.randomBytes(length), (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')
/** A typed Add a device code (6 characters), as against a full one. */
export const isShortCode = (code: string) => normalizeCode(code).length === SHORT_CODE_LENGTH
const codeColumn = (code: string) => (isShortCode(code) ? 'short_hash' : 'code_hash')

export function normalizeCode(code: string) {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function deviceFromRow(row: Record<string, unknown>): DeviceRow {
  return {
    id: String(row['id']),
    name: String(row['name']),
    userId: row['user_id'] == null ? null : String(row['user_id']),
    kind: row['kind'] === 'app' ? 'app' : 'web',
    createdAt: Number(row['created_at']),
    lastSeenAt: row['last_seen_at'] == null ? null : Number(row['last_seen_at']),
    revokedAt: row['revoked_at'] == null ? null : Number(row['revoked_at']),
    local: Number(row['local'] ?? 0) === 1,
  }
}

// The hub's database for a vocorum command other than the hub (switch-fence.ts): refused while an
// update switches the hub to a new version, and said on the disk until it is closed.
export function outsideStore(paths: HubPaths) {
  const release = outsideWriter(paths)
  try {
    const store = new HubStore(`file:${paths.hubDb}`, () => loadConfig(paths))
    const close = store.close.bind(store)
    store.close = () => {
      try {
        close()
      } finally {
        release()
      }
    }
    return store
  } catch (error) {
    release()
    throw error
  }
}

// The hub's tables kept by a chat (channel or thread id), and that column: emptied for a removed
// server's chats (removeGuild).
const REMOVED_WITH_CHATS: Array<[string, string]> = [
  ['message_index', 'channel_id'], ['message_mentions', 'channel_id'], ['mention_dismissals', 'channel_id'],
  ['read_state', 'channel_id'], ['user_read_state', 'channel_id'], ['user_bookmarks', 'channel_id'],
  ['favourites', 'channel_id'], ['user_favourites', 'channel_id'], ['channel_overwrites', 'channel_id'],
  ['schedules', 'channel_id'], ['hub_made', 'channel_id'], ['deleted_own', 'channel_id'], ['poll_ballots', 'channel_id'],
  ['message_nonces', 'channel_id'], ['waiting_sends', 'channel_id'], ['opened_modals', 'channel_id'], ['output_views', 'channel_id'],
  ['user_output_views', 'channel_id'], ['jobs', 'thread_id'], ['retired_job_runs', 'thread_id'],
  ['user_left_threads', 'thread_id'], ['owed_alerts', 'channel_id'],
]
