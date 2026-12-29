// Hub state on disk: ~/.vocorum (VOCORUM_DIR overrides). Dir 0700, secrets 0600.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import usual from './hub-ports.json' with { type: 'json' }
import type { AnswersFrom } from './pass-answers.ts'
import type { ModelLent } from './pass-model.ts'
import { configBack, keep, mend } from './last-good.ts'
import { quiet, rehearsal, unquiet } from './rehearsal.ts'
import { writeWhole } from './whole-file.ts'

// Below 32768: from there up Linux gives ports to outgoing connections (Mac and Windows from 49152), and one of those
// can take a hub's port while it restarts and keep it for hours. A hub that has ports keeps them.
export const HUB_PORT = 17100
// The app looks for a hub at every pair of the list; a new hub takes the first. They are tried again every few seconds
// while another program has one.
export const { app: DEVICE_PORT, setup: DEVICE_HTTP_PORT } = usual[0]!
// VOCORUM_PORT: what a new hub takes instead, for a machine whose own hub has that one (the tests).
export const DEFAULT_PORT = Number(process.env['VOCORUM_PORT']) || HUB_PORT

// HTTPS on one private address (WireGuard or tailnet IP) with the hub's own CA.
// The listener other devices can reach: an open hub's, for the app on this computer, is not one.
export function deviceListener(config: Pick<HubConfig, 'privateListener'>): PrivateListenerConfig | null {
  const l = config.privateListener
  return l && !l.localApp ? l : null
}

export type PrivateListenerConfig = {
  address: string
  port: number
  // Plain-HTTP enrolment page (CA profile download only); null = off.
  httpPort: number | null
  // Names under a private zone, e.g. hub.home.arpa. The first one is the app URL.
  names: string[]
  // Peers outside these networks are dropped before TLS.
  allowedCidrs: string[]
  // Ports a Workspace site may be given, [first, last] (default 47500-47999): one each, kept for good. The last is for agents' pages (page-address.ts).
  sitePorts?: [number, number]
  // The hub is a device of its own in Tailscale (own-way.ts): the address is that one's, and nothing on this computer has it.
  own?: true
  // An open hub's: on loopback, for the Vocorum app on this computer only (vocorum pair --here).
  localApp?: true
}

export type HubConfig = {
  guildId: string
  guildName: string
  ownerUserId: string
  // The owner's own Discord account ids: mirrored Discord messages by these
  // ids are shown as the owner's.
  ownerDiscordIds?: string[]
  ownerUsername: string
  botUserId: string
  botUsername: string
  port: number
  // Tailnet HTTPS URL from `tailscale serve` (https://hub.your-tailnet.example).
  // Remote bots get its wss://.../gateway, attachments and WebAuthn use it.
  publicUrl: string | null
  // Loopback human routes (tailscale serve) need a Tailscale-User-Login header
  // equal to this; on the private listener it is an extra check of the peer.
  // Never sufficient on its own: a passkey session is always required.
  // null: loopback human routes are rejected (fail closed).
  tailscaleLogin: string | null
  // The address of a control server of one's own (Headscale) for the hub's own device (own-way.ts). Absent: Tailscale's.
  tailscaleControl?: string | null
  privateListener?: PrivateListenerConfig | null
  // 'open': a browser on this computer uses http://localhost:<port> with no code or passkey
  // (vocorum setup --open). Absent: every browser pairs. Never applies to another device.
  localAccess?: 'open' | null
  // Hub updates (updates.ts). Absent: check every six hours and tell the owner. 'auto': also
  // install when no agent is working. 'off': never contact the place this hub was cloned from.
  updates?: 'off' | 'auto' | null
  // What the owner turned off himself: not offered again (extras.ts).
  notWanted?: string[] | null
  // With updates 'auto': install as soon as a version is ready, also while agents are working
  // (updates.ts installsNow). Absent: wait until none is.
  updatesWhileBusy?: true | null
  // With updates 'auto': how many hours lie between two installs by itself (updates.ts keptUntil); 0: none. Absent: three.
  updatesApart?: number | null
  // The thread that is told when the live copy of this hub on another computer has stopped (copy-alarm.ts).
  // Absent: only Machines, Stats shows it.
  copyAlerts?: string | null
  // Signed UI bundles for the desktop app (ui-bundles.ts): a folder the signer writes and the hub
  // only reads. Absent: none are offered.
  uiBundles?: string | null
  // The owner's private Admin server (vocorum admin setup): only the owner and the admin bot.
  adminGuildId?: string | null
  adminBotReady?: boolean
  // The owner made a server the hub already held its home (vocorum guilds primary, home-server.ts),
  // so the home may be one copied from Discord. Absent: the home is the one this hub made.
  homeChosen?: true | null
  // The Kimaki that answers in Home #general (kimaki-general.ts): its channel and machine.
  generalAgent?: { channelId: string; machine: string } | null
  // Where new projects of the Kimaki on this computer go (machine-projects.ts). Absent: projectsRootFor().
  projectsRoot?: string | null
  // Machines the hub trusts only in part (machine-trust.ts, vocorum bots trust): in the servers named
  // for them and nowhere else. Absent: every machine is fully trusted.
  semiTrusted?: string[] | null
  // Guests may be made and let in (guests.ts). Absent: none is, and one made before is shut out.
  guests?: true | null
  // Passes (passes.ts): the relays they may go over, the first for those made here. Absent: there are none.
  // answers: the model that may answer a friend's agent by itself (pass-answers.ts). Absent: each question waits for the owner.
  // model: the owner's model that may be lent to a friend (pass-model.ts). Absent: none is.
  passes?: { relays: string[]; answers?: AnswersFrom | null; model?: ModelLent | null } | null
  // Connect (connect.ts): the relay two Vocorums meet over. `from`: where road.wasm is fetched, for trials. `rooms`: agents of a
  // friend may work here, in a closed room (connect-jobs.ts). Absent: as RELAY_FOR_ALL there says. Null: off.
  connect?: { relays?: string[]; from?: string | null; rooms?: boolean } | null
  // Services on this computer that machines use through the hub (shared-services.ts), by name.
  // kind whisper: an OpenAI speech-to-text server (speaches, whisper.cpp), url its /v1.
  sharedServices?: Record<string, SharedService> | null
  // The shared services each semi-trusted machine may use. A fully trusted machine uses all.
  semiServices?: Record<string, string[]> | null
}

export type SharedService = { kind: 'whisper'; url: string }

export type HubPaths = ReturnType<typeof hubPaths>

// The admin agent's folder (<state>/admin) names its hub in .vocorum-hub: its shell
// comes from the OpenCode service, which has no VOCORUM_DIR, and it may only run
// `vocorum ...`. Trusted only if this user owns it and nobody else can write it.
function workspaceHub(): string | null {
  try {
    const file = path.join(process.cwd(), '.vocorum-hub')
    const stat = fs.statSync(file)
    if (stat.uid !== process.getuid?.() || stat.mode & 0o022) return null
    const root = fs.readFileSync(file, 'utf8').trim()
    return path.isAbsolute(root) && path.dirname(process.cwd()) === root ? root : null
  } catch {
    return null
  }
}

// Node flags for running the hub (dist/hub.mjs start). They must be on the command line (not NODE_OPTIONS).
// The room for what lives only a moment. With 2 MB, and with --optimize-for-size whatever this says, one read of the
// state swept it some hundred times: a third more processor at a start with eight devices, a quarter more in a busy hour.
// A hub at rest gives the room back after 100 s; one that serves many holds some 60 MB more.
export const HUB_NODE_FLAGS = ['--max-semi-space-size=16']

export function hubPaths(root = process.env['VOCORUM_DIR'] || workspaceHub() || path.join(os.homedir(), '.vocorum')) {
  return {
    root,
    config: path.join(root, 'config.json'),
    twinDb: path.join(root, 'twin.db'),
    hubDb: path.join(root, 'hub.db'),
    attachments: path.join(root, 'attachments'),
    // HMAC key for signed attachment URLs.
    signingKey: path.join(root, 'signing-key'),
    // Bearer token for `POST /admin/reload` from the local CLI.
    adminToken: path.join(root, 'admin-token'),
    // Avatars and guild icons.
    media: path.join(root, 'media'),
    // Web Push (VAPID) key pair, 0600.
    vapid: path.join(root, 'vapid.json'),
    // The owner's key for Apple's push service (apple-push.ts), 0600 in 0700. In no backup.
    applePush: path.join(root, 'apple-push'),
    // The hub's own CA and server certificate (keys 0600).
    ca: path.join(root, 'ca'),
    // The twin voice server's self-signed certificate (new each start, 0600), for bots on this machine to trust.
    voiceCert: path.join(root, 'voice-cert.pem'),
    // Published Vocorum app releases (installers, update bundles, signatures), 0700.
    apps: path.join(root, 'apps'),
    // The publisher's newest screens for the apps (friend-pages.ts). In no backup: fetched again.
    appPages: path.join(root, 'app-pages'),
    // The secrets vault's encryption key, 0600; never in the database.
    vaultKey: path.join(root, 'vault-key'),
  }
}

// Discord-like snowflake for ids minted once at init.
export function snowflake(): string {
  const ms = BigInt(Date.now() - 1420070400000)
  return ((ms << 22n) | BigInt(crypto.randomInt(0, 1 << 22))).toString()
}

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
}

/** Both can be made anew: addresses of files are signed again, and only this computer has the token. */
export function ensureSecrets(paths: Pick<HubPaths, 'signingKey' | 'adminToken'>) {
  for (const file of [paths.signingKey, paths.adminToken]) {
    if (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').trim()) writeWhole(file, crypto.randomBytes(32).toString('hex'))
    fs.chmodSync(file, 0o600)
  }
}

// The owner's Discord accounts, in config order (the first is the canonical one), each standing
// for the hub owner. The one place that says which Discord id is which hub user.
export function discordAliases(config: Pick<HubConfig, 'ownerUserId' | 'ownerDiscordIds'>): Array<{ discordId: string; hubId: string }> {
  return (config.ownerDiscordIds ?? []).map((discordId) => ({ discordId, hubId: config.ownerUserId }))
}

// The hub user a Discord user id stands for: the owner for the owner's accounts, else itself.
export function hubUserOfDiscord(config: Pick<HubConfig, 'ownerUserId' | 'ownerDiscordIds'>, discordId: string) {
  return discordAliases(config).find((a) => a.discordId === discordId)?.hubId ?? discordId
}

// Whose hub it is and what its bot is called are only in config.json: a new one would be another hub.
const FROM_BACKUP = 'Copy config.json back from one of the hub\'s backups, then start it again.'

export function loadConfig(paths: HubPaths): HubConfig | null {
  if (!fs.existsSync(paths.config) && !(fs.existsSync(paths.hubDb) && configBack(paths))) return null
  try {
    const config = JSON.parse(fs.readFileSync(paths.config, 'utf8')) as HubConfig
    return rehearsal() ? quiet(config) : config
  } catch (error) {
    if (configBack(paths)) return loadConfig(paths)
    throw new Error(`${paths.config} cannot be read (${(error as Error).message}). ${FROM_BACKUP}`)
  }
}

export function saveConfig(paths: HubPaths, config: HubConfig) {
  const file = rehearsal() && fs.existsSync(paths.config) ? JSON.parse(fs.readFileSync(paths.config, 'utf8')) as HubConfig : null
  writeWhole(paths.config, `${JSON.stringify(file ? unquiet(config, file) : config, null, 2)}\n`)
  keep(paths)
}

// Creates the hub dir, ids and secrets once; later calls only apply `updates`.
export function initHub(paths: HubPaths, updates: Partial<HubConfig> = {}): HubConfig {
  ensureDir(paths.root)
  ensureDir(paths.attachments)
  mend(paths)
  ensureSecrets(paths)
  const existing = loadConfig(paths)
  if (!existing && fs.existsSync(paths.hubDb)) throw new Error(`${paths.config} is missing, but the hub's messages are there. ${FROM_BACKUP}`)
  const config: HubConfig = {
    guildId: snowflake(),
    guildName: 'Home',
    ownerUserId: snowflake(),
    ownerUsername: 'owner',
    botUserId: snowflake(),
    botUsername: 'Kimaki',
    port: DEFAULT_PORT,
    publicUrl: null,
    tailscaleLogin: null,
    ...existing,
    ...Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined)),
  }
  if (config.publicUrl) config.publicUrl = config.publicUrl.replace(/\/+$/, '')
  saveConfig(paths, config)
  return config
}

export function readSecret(file: string): string {
  const secret = fs.readFileSync(file, 'utf8').trim()
  if (!secret) throw new Error(`${file} is empty. vocorum setup makes a new one.`)
  return secret
}

// Kimaki env for one machine. KIMAKI_GATEWAY_PROXY_URL is the hub base URL:
// Kimaki derives REST (/api) from it and gets the WebSocket URL from /gateway/bot.
// `local`: the machine runs next to the hub and uses loopback.
export function botEnv(config: Pick<HubConfig, 'publicUrl' | 'botUserId'> & { port?: number }, { clientId, secret }: { clientId: string; secret: string }, { local }: { local: boolean }) {
  const base = local || !config.publicUrl ? `ws://127.0.0.1:${config.port}` : config.publicUrl.replace(/^http/, 'ws')
  return [
    `KIMAKI_BOT_TOKEN=${clientId}:${secret}`,
    `KIMAKI_GATEWAY_APP_ID=${config.botUserId}`,
    `KIMAKI_GATEWAY_PROXY_URL=${base}`,
    websiteLine(base),
    NOT_COUNTED,
  ].join('\n')
}

// Nothing may reach kimaki.dev. The hub stands in for it: after his own plans and keys Kimaki asks it to turn a voice
// note into text (POST /api/transcribe, voice-notes.ts).
export const websiteLine = (hub: string) => `KIMAKI_WEBSITE_URL=${hub.replace(/^ws/, 'http')}`
// Kimaki reports its use to its makers unless it is told not to (docs/contacts.md).
const NOT_COUNTED = 'KIMAKI_STRADA_ENABLED=0'
/** An agent set up before that line was written gets it; a choice of the person's own stays. Read when it next starts. */
export const notCounted = (env: string) => (/^KIMAKI_STRADA_ENABLED=/m.test(env) ? env : env.replace(/^KIMAKI_BOT_TOKEN=.*$/m, (line) => `${line}\n${NOT_COUNTED}`))
/** An agent set up before the hub did: its line named a port where nothing answers. Read when it next starts. */
const askingTheHub = (env: string, port: number) => env.replace(/^KIMAKI_WEBSITE_URL=http:\/\/127\.0\.0\.1:9$/m, () => websiteLine(`http://127.0.0.1:${port}`))

/** The certificate that signs for the hub's own address, which its files have once devices come in. Null: none do. */
export const hubCertificate = (config: Pick<HubConfig, 'privateListener'>, paths: Pick<HubPaths, 'ca'>) => (config.privateListener ? path.join(paths.ca, 'ca.crt') : null)
/** A line of an env file. macOS has sh read it, where a space ends the value: quoted where it needs that, as sh and systemd
 *  both take it. Windows needs it nowhere. */
export function envLine(name: string, value: string): string {
  if (process.platform === 'win32' || !/[\s"'`$\\&;|<>()#]/.test(value)) return `${name}=${value}`
  return `${name}=${value.includes("'") ? `"${value.replace(/["$`\\]/g, '\\$&')}"` : `'${value}'`}`
}
/** What such a line says. */
export const envValue = (text: string) =>
  /^'[^']*'$/.test(text) ? text.slice(1, -1) : /^".*"$/.test(text) ? text.slice(1, -1).replace(/\\(["$`\\])/g, '$1') : text
/** An earlier version wrote them bare. */
export const quotedPaths = (env: string) => env.replace(/^(OPENCODE_PATH|KIMAKI_PROJECTS_ROOT)=(.+)$/gm, (_, name: string, value: string) => envLine(name, envValue(value)))

/** By this Node trusts one more certificate, in an agent's env file: every way of starting it reads that. */
export const TRUSTED = 'NODE_EXTRA_CA_CERTS'
const TRUST_LINE = new RegExp(`^${TRUSTED}=(.*)$`, 'm')
/** The person's own choice, or another tool's. A hub's that is gone is none: that hub was put back in another place. */
export const trustsAnother = (file: string, ca: string) => file !== ca && !(/[\\/]ca[\\/]ca\.crt$/.test(file) && !fs.existsSync(file))
/** An agent's env file, so that it trusts this certificate. */
export function trusting(env: string, ca: string | null): string {
  if (!ca) return env
  const named = TRUST_LINE.exec(env)?.[1], line = envLine(TRUSTED, ca)
  if (named === undefined) return env.replace(/^KIMAKI_BOT_TOKEN=.*$/m, (login) => `${login}\n${line}`)
  return trustsAnother(envValue(named), ca) ? env : env.replace(TRUST_LINE, () => line)
}

/** The env file of an agent that is on the hub's computer. */
export const isHere = (env: string) => /^KIMAKI_BOT_TOKEN=/m.test(env) && /^KIMAKI_GATEWAY_PROXY_URL=ws:\/\/127\.0\.0\.1:/m.test(env)
/** The env file of an agent on the hub's computer, as an earlier version wrote it, with what is written today. One with
 *  another address of the hub is on its way to another computer, where this certificate has another place. */
export const mendedEnv = (env: string, port: number, ca: string | null = null) =>
  notCounted(askingTheHub(isHere(env) ? trusting(env, ca) : env, port))
