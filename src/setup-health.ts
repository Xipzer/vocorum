// Settings, Setup and health: the hub owner's view of what is set up, what is not and what went
// wrong, from the same checks as `vocorum doctor`, in plain words for the app. Doctor's lines are
// written for a terminal (several carry the next command, a path or a name); here every row says what
// it found in words of its own, never doctor's text: a check without words here (a new one doctor
// adds later) says only its state. Fixing belongs to the page's own buttons. A check that is fine and
// only describes the workings (versions, fingerprint, the hub's names) is left out.

import os from 'node:os'
import path from 'node:path'
import { FETCHED } from './ffmpeg.ts'
import type { AppleKeyState } from './apple-push.ts'
import { HttpError } from './auth.ts'
import type { HubPaths } from './config.ts'
import { theirKimaki } from './discord/login.ts'
import type { ServerInventory, ServerRow, ServerState } from './discord-servers.ts'
import { doctor, type Check } from './doctor.ts'
import { machineLabel } from './shown-name.ts'

export const SETUP_HEALTH_FEATURE = 'setup-health'
export type HealthGroup = 'hub' | 'security' | 'machines' | 'discord'
export type HealthState = 'done' | 'todo' | 'problem'
// open: the app's own page that fixes it (a Settings section), with the button's word. run: an
// action of the page's own (discord-servers-check: read his server list from Discord;
// discord-server-import: bring that server over with the bot of this computer that is in it).
// ignorable: he may hide it (a computer that is no machine, a server he does not want); ignored: he did.
// commands: what only the hub's own computer can do, to run there; with run beside them, where the app cannot do that.
export type HealthRow = { id: string; group: HealthGroup; state: HealthState; title: string; line: string; ignorable?: true; ignored?: true; open?: { section: string; label: string }; run?: { id: 'discord-servers-check'; label: string } | { id: 'discord-server-import'; label: string; server: string } | { id: 'discord-account-confirm'; label: string; account: string } | { id: 'project-new' | 'project-folders'; label: string; machine: string } | { id: 'cure' | 'close-local-access'; label: string; of?: string }; alt?: { id: 'discord-servers-check'; label: string }; root?: { machine: string; path: string }; commands?: string[]; projects?: MachineFolders }
// projects: the same as `line` in numbers, for a page that draws them.
export type MachineFolders = { machine: string; /** Where new ones go; null: no folder yet, or the machine did not say. */ path: string | null; connected: number; /** More folders there that look like projects. */ more: number }
// servers_checked_at: when his Discord server list was last read (the app tells a sign-in that came
// back with nothing from one that worked).
export type Health = { checked_at: number; servers_checked_at: string | null; rows: HealthRow[] }
type Checked = { checked_at: number; rows: HealthRow[] }

const STATE: Record<Exclude<Check['status'], 'skip'>, HealthState> = { ok: 'done', warn: 'todo', fail: 'problem' }
const GROUP: Record<string, HealthGroup> = {
  'security-level': 'security', 'local-access': 'security', 'private-listener': 'security', devices: 'security', 'agent-access': 'security', 'tailscale-funnel': 'security',
  bots: 'machines', 'kimaki-projects': 'machines',
  'discord-import': 'discord',
}
const QUIET_WHEN_OK = new Set(['node', 'service', 'openssl', 'config', 'clock', 'disk', 'memory', 'ca-fingerprint', 'name', 'public-url'])

// next: also of a check that is fine, for who wants to go on from there.
type Words = { title: string; line?: (c: Check) => string | null; open?: { section: string; label: string }; next?: (c: Check) => Pick<HealthRow, 'open' | 'commands' | 'run'> | undefined }
const number = (text: string) => /\d+/.exec(text)?.[0] ?? ''
const WORDS: Record<string, Words> = {
  node: { title: 'Node.js', line: (c) => `Node.js ${/\d+\.\d+\.\d+/.exec(c.detail)?.[0] ?? ''} is too old for Vocorum.` },
  openssl: { title: 'Certificates', line: (c) => (c.status === 'ok' ? null : "OpenSSL is missing. The hub cannot make its own certificates without it.") },
  ffmpeg: { title: 'Voice notes', line: (c) => (c.status === 'ok' ? 'Voice notes from phones play everywhere.' : 'ffmpeg is missing. Some voice notes from phones may not play.') },
  build: { title: 'Version', open: { section: 'updates', label: 'Update' }, line: (c) => (c.status === 'ok' ? 'The hub runs the newest build.' : c.status === 'warn' ? 'The hub runs older code than it has on disk.' : 'The hub or the app is not built.') },
  update: { title: 'Last update', open: { section: 'updates', label: 'Open' }, line: () => 'It did not go in. The version before still runs.' },
  'backup-key': { title: 'Backup', open: { section: 'backup', label: 'Open' }, line: () => 'Its key is on the hub alone. Keep it somewhere else.' },
  publisher: { title: 'Updates', open: { section: 'updates', label: 'Open' }, line: () => 'No word from the publisher for 30 days. Is the hub’s computer online?' },
  elsewhere: { title: 'Another computer', line: () => 'Your hub is on another computer now. Here you can read what it had.' },
  config: { title: 'Hub', line: () => 'No hub is set up on this computer.' },
  permissions: { title: 'Hub files', line: (c) => (c.status === 'ok' ? "Only you can read the hub's files." : 'Others on this computer can read hub files.') },
  service: { title: 'Hub running', line: () => 'The hub is not running as a service.' },
  hub: { title: 'Hub running', line: (c) => (c.status === 'ok' ? `Answers in ${number(c.detail)} ms.` : /^starting/.test(c.detail) ? 'Starting.' : /answers in/.test(c.detail) ? `Answers slowly (${number(c.detail)} ms). Often while an import runs.` : /held by something else/.test(c.detail) ? 'Another program holds its port.' : 'The hub does not answer.') },
  clock: { title: 'Clock', line: () => 'The clock of the hub’s computer looks wrong. The newest message is from later than it says.' },
  disk: { title: 'Disk', line: (c) => `${number(c.detail)} MB free on the hub computer. When its disk is full, no message can be saved.` },
  memory: { title: 'Memory', line: (c) => `Uses ${number(c.detail)} MB, more than usual.` },
  'security-level': { title: 'Security level', line: (c) => LEVELS[level(c)] ?? 'Nobody can get in yet. Nothing is open and no device can connect.', next: (c) => NEXT_LEVEL[level(c)] },
  'local-access': { title: 'This computer', line: () => 'Opens the app with no sign-in.' },
  'private-listener': { title: 'Other devices', line: (c) => (c.status === 'ok' ? 'Only this computer can open the hub.' : 'No phone or other computer can connect yet.') },
  'listen-address': { title: 'Private network', line: (c) => (c.status === 'ok' ? 'The hub listens only on your private address.' : 'It does not listen on your private address.') },
  certificate: { title: 'Certificate', line: (c) => (c.status === 'ok' ? `Valid ${number(c.detail)} more days.` : /no server certificate/.test(c.detail) ? 'No certificate yet.' : "It runs out soon, or lacks one of its names.") },
  https: { title: 'Secure connection', line: (c) => (c.status === 'ok' ? 'Devices reach the hub over HTTPS.' : 'Devices cannot reach the hub over HTTPS.') },
  name: { title: 'Hub name', line: () => 'Devices may not find the hub by its name.' },
  'public-url': { title: 'Hub address', line: () => "Links do not use its private address." },
  bots: { title: 'Machines', line: (c) => (c.status === 'ok' ? `Connected: ${(c.detail.replace(/^active: /, '').match(/[a-z0-9][a-z0-9-]*/g) ?? []).map(machineLabel).join(', ')}.` : /but \S+ is not connected/.test(c.detail) ? `The agent on ${machineLabel(/but (\S+) is/.exec(c.detail)![1]!)} is not running.` : 'No machine is connected yet.') },
  devices: { title: 'Your devices', open: { section: 'devices', label: 'Add a device' }, line: (c) => (/needs no pairing/.test(c.detail) ? 'This computer needs no pairing.' : c.status === 'ok' ? `${number(c.detail)} paired.` : 'No other device is paired yet.') },
  'agent-access': { title: 'Who can drive agents', line: (c) => (c.status === 'ok' ? 'Only you can drive agents.' : 'Others can drive agents on your machines.') },
  'kimaki-projects': { title: 'Project folders', line: (c) => (c.status === 'ok' ? `All ${number(c.detail)} project folders exist.` : `Missing: ${c.detail.replace(/^[^:]*: /, '').split(', ').map((p) => path.basename(p)).join(', ')}. Move them back, or delete their channels.`) },
  'discord-import': { title: 'Discord history', line: (c) => importLine(c) },
  'tailscale-funnel': { title: 'Published by Tailscale', line: ({ detail }) => (/whole internet/.test(detail) ? 'The whole internet can reach this hub. Turn Tailscale Funnel off.' : [/Serve/.test(detail) && 'Tailscale Serve is publishing this hub. It has a private address of its own.', /to the internet/.test(detail) && 'Tailscale is publishing something else from this computer to the internet.'].filter(Boolean).join(' ')) },
  'admin-members': { title: 'Admin server', line: (c) => (c.status === 'ok' ? 'Only you are in the Admin server.' : 'Other people are in the Admin server.') },
  'admin-bots': { title: 'Other bots', line: (c) => (c.status === 'ok' ? 'Only the admin bot is in the Admin server.' : 'Other bots are set to join it. The hub refuses them.') },
  'admin-bot': { title: 'Admin bot', line: (c) => (c.status === 'ok' ? 'The admin bot is in the Admin server.' : 'There is no admin bot.') },
  'admin-limits': { title: 'Admin limits', line: (c) => (c.status === 'ok' ? "Its limits are as setup wrote them." : "The admin agent's limits were changed.") },
  'admin-agent': { title: 'Admin agent', line: (c) => (c.status === 'ok' ? 'The admin agent is running.' : 'The admin agent is not running.') },
}
const level = (c: Check) => /^level (\d) of 4/.exec(c.detail)?.[1] ?? ''
const LEVELS: Record<string, string> = {
  '1': 'Level 1 of 4. Open on this computer, and no other device can connect.',
  '2': "Level 2 of 4. Your paired devices, and the hub's own computer with no sign-in. At level 3 that one has to pair as well.",
  '3': 'Level 3 of 4. Every browser pairs.',
  '4': 'Level 4 of 4. Paired devices that are also on your Tailscale account.',
}
const NEXT_LEVEL: Record<string, Pick<HealthRow, 'open' | 'commands' | 'run'>> = {
  '1': { open: { section: 'devices', label: 'Add a device' } },
  // The button (local-access.ts), or the commands where the hub does not start again by itself.
  '2': { run: { id: 'close-local-access', label: 'Ask every browser to pair' }, commands: ['vocorum config set localAccess off', 'vocorum restart'] },
}
const STOPPED = 'An import stopped part way.'
/** Doctor sees that an import has not ended; whether one runs, this computer knows. */
export const importNow = (rows: HealthRow[], importing: boolean) => rows.map((r): HealthRow => (importing && r.id === 'discord-import' && r.line === STOPPED ? { ...r, state: 'done', line: 'An import is running.' } : r))
// Doctor's import line, by its numbers only.
function importLine(c: Check) {
  if (c.status === 'ok') {
    const kept = Number(/(\d+) files? Discord no longer/.exec(c.detail)?.[1] ?? 0)
    return kept ? `Complete, but for ${count(kept, 'file')} Discord no longer gives out.` : 'Complete.'
  }
  if (/running or stopped/.test(c.detail)) return STOPPED
  const n = (re: RegExp) => Number(re.exec(c.detail)?.[1] ?? 0)
  const gaps = n(/(\d+) channels? with missing/), files = n(/(\d+) files? not copied/)
  return [gaps && `${gaps} ${gaps === 1 ? 'channel' : 'channels'} missing messages`, files && `${files} ${files === 1 ? 'file' : 'files'} not copied yet`].filter(Boolean).join(', ') || 'Not complete.'
}

// Words that mean "type this": a row that would still hold one says only what state it is in.
const COMMAND = /\bvocorum\b|\bsystemctl\b|\bchmod\b|\bpnpm\b|\bjournalctl\b|\btailscale (serve|funnel|status)\b|\bkimaki project\b|--[a-z]/
const FALLBACK: Record<HealthState, string> = { done: 'Set up.', todo: 'Not set up yet.', problem: 'Something is wrong here.' }
const sentence = (text: string) => {
  const t = text.trim().replace(/\s*\((next|ask)[^)]*\)/g, '')
  return t ? t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.') : ''
}

export function healthRows(checks: Check[]): HealthRow[] {
  const rows: HealthRow[] = []
  const seen = new Map<string, number>()
  for (const c of checks) {
    if (c.status === 'skip') continue
    // One press away, it stands with what is not on yet (extras.ts).
    if (c.id === 'ffmpeg' && c.status !== 'ok' && FETCHED) continue
    if (c.said) {
      const { title, group, open, cure, of, commands, ignorable } = c.said
      rows.push({ id: c.id, group, state: STATE[c.status], title: plain(title), line: c.detail, ...(open && { open }), ...(cure && { run: { id: 'cure', label: cure, ...(of && { of }) } }), ...(commands && { commands }), ...(ignorable && { ignorable }) })
      continue
    }
    const kind = c.id.split(' ')[0]!
    // The id is the kind alone (plus a count when a kind repeats): never a host or a path.
    const n = seen.get(kind) ?? 0
    seen.set(kind, n + 1)
    if (c.status === 'ok' && QUIET_WHEN_OK.has(kind)) continue
    const state = STATE[c.status]
    const words = WORDS[kind]
    const line = sentence(words?.line?.(c) ?? '')
    rows.push({ id: n ? `${kind} ${n}` : kind, group: GROUP[kind] ?? 'hub', state, title: words?.title ?? 'Check', line: line && !COMMAND.test(line) ? line : FALLBACK[state], ...(state !== 'done' && words?.open && { open: words.open }), ...words?.next?.(c) })
  }
  return rows
}

// His Discord servers against the hub's (discord-servers.ts): one row for the comparison, then one
// for each of his servers that is not in Vocorum, saying which of his bots is already in it.
// Names chosen elsewhere (servers, bots, computers) shown as plain text: no control or direction marks.
const plain = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 100) || '(no name)'
const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
// here: the Discord bot of this computer's Kimaki (it can import), and whether an import runs now.
export function discordServerRows(inventory: ServerInventory, here: { bot: string | null; importing: boolean } = { bot: null, importing: false }): HealthRow[] {
  const title = 'Your Discord servers'
  const servers = inventory.servers ?? []
  // A server the hub holds can need him whether or not his list was read (an import that stopped).
  const needs = servers.filter((g) => ACTION[g.state] !== undefined || g.state === 'importing').filter((g) => inventory.checked_at || g.state !== 'missing').map((g) => serverRow(g, here))
  // A hub with no Discord app is not asked to compare anything: Discord may be no part of it.
  if (!inventory.app) return needs
  if (!inventory.checked_at) return [{ id: 'discord-servers', group: 'discord', state: 'todo', title, line: 'Not compared yet. Read your server list from Discord to see which are missing.', run: { id: 'discord-servers-check', label: 'Check my servers' } }, ...needs]
  // A list the hub cannot confirm as his may be another account's (anyone who finished his sign-in
  // link): none of its servers is drawn as his and nothing is offered until he says it is his.
  const as = inventory.checked_as
  if (!as?.confirmed) {
    const held = servers.filter((g) => g.state !== 'missing' && (ACTION[g.state] !== undefined || g.state === 'importing')).map((g) => {
      const { run: _, ...row } = serverRow(g, here)
      return row
    })
    if (!as) return [{ id: 'discord-servers', group: 'discord', state: 'todo', title, line: 'Read your server list again. Then the hub knows it is yours.', run: { id: 'discord-servers-check', label: 'Check again' } }, ...held]
    // Asked only of a list read just now: an old one is read again, on the device that answers.
    if (!fresh(inventory.checked_at)) return [{ id: 'discord-servers', group: 'discord', state: 'todo', title, line: 'Read your server list again. Then the hub knows it is yours.', run: { id: 'discord-servers-check', label: 'Check again' } }, ...held]
    const who = as.handle ? `@${plain(as.handle)}${plain(as.name) !== plain(as.handle) ? ` (${plain(as.name)})` : ''}` : plain(as.name)
    return [{ id: 'discord-servers', group: 'discord', state: 'todo', title, line: `Read from the Discord account ${who}. Is that you? Yes makes that account count as you.`, run: { id: 'discord-account-confirm', label: "Yes, that's me", account: as.id }, alt: { id: 'discord-servers-check', label: 'Check with mine' } }, ...held]
  }
  const his = servers.filter((g) => g.owner !== null)
  const missing = his.filter((g) => g.state === 'missing').length
  const all = his.length
  const line = !missing ? (all === 1 ? 'Your server is in Vocorum.' : `All ${all} of your servers are in Vocorum.`)
    : missing === all ? (all === 1 ? 'Your server is not in Vocorum.' : `None of your ${all} servers is in Vocorum.`)
    : `${missing} of your ${all} servers ${missing === 1 ? 'is' : 'are'} not in Vocorum.`
  return [{ id: 'discord-servers', group: 'discord', state: missing ? 'todo' : 'done', title, line, run: { id: 'discord-servers-check', label: 'Check again' } }, ...needs]
}

// A list he may confirm as his: read in the last few minutes (from a sign-in he has just made).
export const CONFIRM_MS = 10 * 60_000
const fresh = (at: string | null) => at !== null && Date.now() - Date.parse(at) < CONFIRM_MS

// What each server's state asks of him, and the button that does it (the same import every time:
// it brings a missing server over, the history of a live-only one, and resumes where one stopped).
const ACTION: Partial<Record<ServerState, string>> = { missing: 'Bring over', 'live-only': 'Bring history', stopped: 'Resume', gaps: 'Resume' }
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
function serverRow(g: ServerRow, here: { bot: string | null; importing: boolean }): HealthRow {
  const bots = g.reach.map((r) => ({ id: r.bot.id, name: plain(r.bot.name) }))
  const line =
    g.state === 'missing' ? (bots.length ? `Not in Vocorum. ${and(bots.map((b) => b.name))} ${bots.length === 1 ? 'is' : 'are'} in it.` : 'Not in Vocorum. None of your bots is in this server yet.')
    : g.state === 'live-only' ? 'Its history from before is not here yet.'
    : g.state === 'importing' ? (g.channels_hub !== null && g.channels_discord ? `Coming over: ${g.channels_hub} of ${g.channels_discord} channels and threads.` : 'Being brought over to Vocorum.')
    : g.state === 'stopped' ? 'Bringing it over stopped part way.'
    : `${[g.gaps ? `${count(g.gaps, 'channel')} missing messages` : '', g.files_left ? `${count(g.files_left, 'file')} not copied yet` : ''].filter(Boolean).join(', ') || 'Something is missing'}.`
  const row: HealthRow = { id: `discord-server ${g.id}`, group: 'discord', state: 'todo', title: plain(g.name), line, ...((g.state === 'missing' || g.state === 'live-only') && { ignorable: true as const }) }
  const label = ACTION[g.state]
  if (!label || here.importing || !here.bot || !bots.some((b) => b.id === here.bot)) return row
  return { ...row, run: { id: 'discord-server-import', label, server: g.id } }
}

// Computers on his Tailscale network that are no Vocorum machine (a phone is a device, not a machine).
// A machine says which computer it is (its own name and its Tailscale node name); until one has, no
// peer can be matched, so there are no rows rather than wrong ones.
export type TailnetPeer = { host_name: string; dns_name: string; os: string; online: boolean }
export type MachineNode = { machine: string; hostname: string | null; tailnet_host: string | null; tailnet_dns: string | null; last_seen: string | null }
const COMPUTERS = new Set(['linux', 'macos', 'windows', 'freebsd'])
const bare = (name: string | null | undefined) => (name ?? '').toLowerCase().replace(/\.$/, '').replace(/\.local$/, '')
// Two computers can have one name of their own; on the network each has another (desk, desk-1).
const nameOf = (p: TailnetPeer) => {
  const own = plain(p.host_name).replace(/\s+/g, '-'), there = bare(p.dns_name).split('.')[0]!
  return new RegExp(`^${RegExp.escape(own.toLowerCase())}-\\d+$`).test(there) ? there : own
}
export function tailnetRows(peers: TailnetPeer[], nodes: MachineNode[]): HealthRow[] {
  if (!nodes.length) return []
  const known = new Set(nodes.flatMap((n) => [n.tailnet_host, n.tailnet_dns, n.hostname].map(bare).filter(Boolean)))
  return peers
    .filter((p) => COMPUTERS.has(p.os.toLowerCase()) && !known.has(bare(p.host_name)) && !known.has(bare(p.dns_name)))
    .map((p) => ({ id: `tailnet ${nameOf(p)}`, group: 'machines', state: 'todo', title: plain(p.host_name), line: 'On your network, not connected to Vocorum.', ignorable: true }))
}

// Alerts to an iPhone or iPad whose app is asleep: only once such an app has asked for them.
const APPLE_KEY: Record<Exclude<AppleKeyState, 'ready'>, Pick<HealthRow, 'state' | 'line'>> = {
  none: { state: 'todo', line: "Apple's key is not on the hub yet. Alerts stop when the app goes to sleep." },
  'open to others': { state: 'problem', line: "Others on this computer can read Apple's key. The hub does not use it." },
  unreadable: { state: 'problem', line: "The hub cannot use Apple's key. Add it again." },
  refused: { state: 'problem', line: 'Apple refused the key. Make a new one and add it again.' },
}
export function appleRows(states: AppleKeyState[]): HealthRow[] {
  // One that works shows at each phone, by the last alert that came there.
  const worst = states.find((s): s is Exclude<AppleKeyState, 'ready'> => s !== 'ready')
  return worst ? [{ id: 'apple-push', group: 'hub', title: 'Alerts on iPhone and iPad', ...APPLE_KEY[worst], commands: ['vocorum apple-key add <AuthKey_….p8> --team <TEAM ID>'] }] : []
}
const IGNORABLE = /^(tailnet|discord-server|alerts|plain) \S+$/

// Each machine that makes projects (Rails from #general to projects): where new ones go, and the
// project folders on it not yet connected, offered (Add folders opens them in the app). list null:
// the machine did not answer.
export type MachineProjectsList = { root: { path: string; how: string } | null; projects: unknown[]; candidates: unknown[] | null }
export function projectRows(machines: Array<{ machine: string; list: MachineProjectsList | null; /** Its projects folder can be changed from here. */ movable?: boolean; /** What the app calls it. */ named?: string }>): HealthRow[] {
  return machines.map(({ machine, list, movable, named = machineLabel(plain(machine)) }): HealthRow => {
    const base = { id: `projects ${plain(machine).replace(/\s+/g, '-')}`, group: 'machines' as const, title: `Projects on ${named}` }
    const projects: MachineFolders = { machine, path: list?.root ? plain(list.root.path) : null, connected: list?.projects.length ?? 0, more: list?.candidates?.length ?? 0 }
    if (!list) return { ...base, projects, state: 'problem', line: `${named} didn't say where its projects are. Check now asks again.` }
    const create = { id: 'project-new' as const, label: 'New project', machine }
    if (!list.root) return { ...base, projects, state: 'todo', line: 'No projects folder yet: the first new project makes one.', run: create }
    const connected = list.projects.length ? `${list.projects.length} connected` : 'None connected yet'
    const { more } = projects
    const root = movable ? { root: { machine, path: list.root.path } } : {}
    const where = `New projects go in ${plain(list.root.path)}.`
    if (!more) return { ...base, projects, state: 'done', line: `${where} ${connected}.`, run: create, ...root }
    return { ...base, projects, state: 'todo', line: `${where} ${connected}. ${more} more ${more === 1 ? 'folder there looks like a project' : 'folders there look like projects'}.`, run: { id: 'project-folders', label: 'Add folders', machine }, ...root }
  })
}

// What this computer can do for a Discord server: its Kimaki's bot, a background import (the same
// as `vocorum discord import <id> --kimaki --detach`), and whether one runs. One import at a time:
// two would write over each other's progress.
// Also what the hub computer sees: its Tailscale peers, and the computer each machine says it is.
export type LocalDiscord = { bot(): Promise<string | null>; start(argv: string[]): Promise<void>; importing(): Promise<boolean>; tailnet(): Promise<TailnetPeer[]>; nodes(): Promise<MachineNode[]>; projects(): Promise<Array<{ machine: string; list: MachineProjectsList | null }>> }
function localDiscord(paths: HubPaths): LocalDiscord {
  return {
    async bot() {
      const file = path.join(theirKimaki(), 'kimaki.db')
      const { default: fs } = await import('node:fs')
      if (!fs.existsSync(file)) return null
      const { createClient } = await import('@libsql/client')
      const db = createClient({ url: `file:${file}` })
      try {
        const id = (await db.execute("SELECT client_id FROM bot_tokens WHERE client_id IS NOT NULL ORDER BY (bot_mode = 'self_hosted') DESC, last_used_at DESC LIMIT 1")).rows[0]?.['client_id']
        return typeof id === 'string' ? id : null
      } catch {
        return null
      } finally {
        db.close()
      }
    },
    async start(argv) {
      const { detach } = await import('./discord/local.ts')
      // From src/ (tsx) and from dist/hub.mjs alike, the repository is one folder up.
      await detach(paths, 'import', argv, { cli: path.resolve(import.meta.dirname, '..', 'bin', 'vocorum.js') })
    },
    async importing() {
      const { jobs } = await import('./discord/local.ts')
      return (await jobs(paths)).some((j) => j.name === 'import' && j.running)
    },
    async tailnet() {
      const { tailscale } = await import('./platform.ts')
      const text = await tailscale(['status', '--json']).then((r) => r.stdout, () => null)
      if (!text) return []
      try {
        const peers = Object.values((JSON.parse(text) as { Peer?: Record<string, { HostName?: string; DNSName?: string; OS?: string; Online?: boolean }> }).Peer ?? {})
        return peers.filter((p) => p.HostName).map((p) => ({ host_name: p.HostName!, dns_name: p.DNSName ?? '', os: p.OS ?? '', online: p.Online === true }))
      } catch {
        return []
      }
    },
    // The computer each machine says it is, from its hello (hub.machineNodes()): given by the hub.
    async nodes() {
      return []
    },
    async projects() {
      return []
    },
  }
}

// One run at a time, kept a minute: the page opens often, the checks take seconds.
export class SetupHealth {
  private last: Checked | null = null
  private running: Promise<Checked> | null = null

  // servers: the hub's server comparison, cheap (a small file and the hub's servers), so read every time.
  constructor(
    private readonly paths: HubPaths,
    private readonly servers: () => Promise<ServerInventory>,
    // The hub's own view of its machines: which computers they are, and their projects.
    machines?: Partial<Pick<LocalDiscord, 'nodes' | 'projects'>>,
    // His Discord accounts as the hub's config knows them; add keeps one he confirmed.
    // readBy: who read the list last, when, from which device of his.
    private readonly accounts: { ids: () => string[]; add: (id: string) => void; readBy: () => { id: string; at: string; device: string | null } | null } = { ids: () => [], add: () => {}, readBy: () => null },
    // Which of Apple's services his iPhones and iPads are reached through, and how its key is.
    private readonly apple: () => Promise<AppleKeyState[]> = async () => [],
    private readonly keepMs = 60_000,
  ) {
    this.local = { ...localDiscord(paths), ...machines }
  }

  // Check now runs doctor again at most this often; sooner, the last run answers (doctor spawns
  // tools and reads the databases on the hub's own loop).
  freshFloorMs = 15_000

  local: LocalDiscord

  /** Something was cured: the next look is a new one. */
  changed() {
    this.last = null
  }

  /** `device`: the one that reads. */
  async read(fresh = false, device: string | null = null): Promise<Health> {
    const [apple, checks, inventory, bot, importing, peers, nodes, projects, ignored] = await Promise.all([this.apple(), this.checks(fresh), this.inventory(), this.local.bot(), this.local.importing(), this.local.tailnet(), this.local.nodes(), this.local.projects(), this.ignoredIds()])
    const hidden = new Set(ignored)
    const rows = [...discordServerRows(inventory, { bot, importing }), ...tailnetRows(peers, nodes), ...projectRows(projects), ...appleRows(apple), ...importNow(checks.rows, importing).map((r) => (r.id === `alerts ${device}` && r.ignorable ? { ...r, line: 'It gets none.', open: { section: 'notifications', label: 'Turn on' } } : r))]
    return { checked_at: checks.checked_at, servers_checked_at: inventory.checked_at, rows: rows.map((r) => (r.ignorable && hidden.has(r.id) ? { ...r, ignored: true } : r)) }
  }

  // The rows he hid, kept in the hub's folder so every device of his sees the same.
  private get ignoredFile() {
    return path.join(this.paths.root, 'setup-ignored.json')
  }

  async ignoredIds(): Promise<string[]> {
    const { readJson } = await import('./discord/local.ts')
    const ids = readJson<unknown>(this.ignoredFile, [])
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && IGNORABLE.test(id)) : []
  }

  async ignore(id: string, ignored: boolean) {
    if (!IGNORABLE.test(id)) throw new HttpError(400, 'Only a computer or a Discord server can be ignored')
    const { writeJson } = await import('./discord/local.ts')
    const now = (await this.ignoredIds()).filter((i) => i !== id)
    writeJson(this.ignoredFile, ignored ? [...now, id] : now)
    return { id, ignored }
  }

  // The hub's server list, the account it was read from confirmed when it is one of his.
  private async inventory(): Promise<ServerInventory> {
    const inventory = await this.servers()
    const as = inventory.checked_as
    return as && !as.confirmed && this.accounts.ids().includes(as.id) ? { ...inventory, checked_as: { ...as, confirmed: true } } : inventory
  }

  // He says the account his list was read from is his: kept as one of his Discord accounts, so the
  // list is his and a later sign-in by another account is refused. Only from the device that made the
  // sign-in, soon after: a list someone else finished from his sign-in link was not asked for there.
  async confirmAccount(account: string, device: string) {
    const as = (await this.inventory()).checked_as
    if (!as || as.id !== account || !/^\d{17,20}$/.test(account)) throw new HttpError(409, 'The server list was not read from that account')
    const read = this.accounts.readBy()
    if (!as.confirmed && (read?.id !== account || read.device !== device || !fresh(read.at))) throw new HttpError(409, 'Read your server list again from this device, then confirm')
    if (!as.confirmed) this.accounts.add(account)
    return { account }
  }

  // Bring over one of his servers (or its history, or the rest of it), with this computer's bot in it.
  async bringOver(server: string) {
    const inventory = await this.inventory()
    if (inventory.checked_at && !inventory.checked_as?.confirmed) throw new HttpError(409, 'The server list is not known to be yours yet')
    const found = inventory.servers.find((g) => g.id === server && ACTION[g.state] !== undefined)
    if (!found) throw new HttpError(404, 'Nothing to bring over for that server')
    const bot = await this.local.bot()
    if (!bot || !found.reach.some((r) => r.bot.id === bot)) throw new HttpError(409, 'No bot on the hub computer is in that server')
    if (await this.local.importing()) throw new HttpError(409, 'An import is already running')
    await this.local.start(['discord', 'import', server, '--kimaki', '--detach'])
    return { started: server }
  }

  private checks(fresh: boolean): Promise<Checked> {
    if (this.running) return this.running
    const age = this.last ? Date.now() - this.last.checked_at : Infinity
    if (this.last && age < (fresh ? this.freshFloorMs : this.keepMs)) return Promise.resolve(this.last)
    this.running = doctor(this.paths)
      .then((checks) => (this.last = { checked_at: Date.now(), rows: healthRows(checks) }))
      .finally(() => (this.running = null))
    return this.running
  }
}
