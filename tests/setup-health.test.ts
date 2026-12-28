// Settings, Setup and health (src/setup-health.ts): the hub owner sees what is set up, what is not
// and what went wrong, in plain words, from the same checks as `vocorum doctor`. No line on it is a
// command to type: fixing is the page's own buttons, never a terminal.
import { once } from 'node:events'
import { ChannelType } from 'discord-api-types/v10'
import { Client, GatewayIntentBits } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import type { Check } from '../src/doctor.ts'
import fs from 'node:fs'
import path from 'node:path'
import type { ServerInventory, ServerRow } from '../src/discord-servers.ts'
import { discordServerRows, healthRows, importNow, projectRows, tailnetRows, type Health } from '../src/setup-health.ts'
import { memberDevice, pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

const COMMAND = /\bvocorum\b|\bsystemctl\b|\bchmod\b|\bpnpm\b|\bjournalctl\b|\btailscale (serve|funnel|status)\b|\bcd \/|\bkimaki project\b|--[a-z]/

// One of each line doctor writes, including the ones that carry their next command in the text.
const CHECKS: Check[] = [
  { id: 'node', status: 'ok', detail: 'Node 24.22.3' },
  { id: 'openssl', status: 'ok', detail: "openssl makes the hub's own certificates" },
  { id: 'ffmpeg', status: 'warn', detail: 'ffmpeg converts voice notes', fix: 'Optional: install ffmpeg' },
  { id: 'build', status: 'ok', detail: 'hub and app are built' },
  { id: 'config', status: 'ok', detail: '/data/hub, port 47100' },
  { id: 'permissions', status: 'ok', detail: 'state folder 0700, secrets 0600' },
  { id: 'service', status: 'warn', detail: 'vocorum.service is inactive', fix: 'vocorum setup (installs and starts it), or systemctl --user start vocorum' },
  { id: 'hub', status: 'ok', detail: 'answers in 18 ms' },
  { id: 'disk', status: 'ok', detail: '52000 MB free where the hub keeps its data' },
  { id: 'memory', status: 'ok', detail: '225 MB in use (heap 49 MB), up 0 h' },
  { id: 'security-level', status: 'ok', detail: 'level 1 of 4, open on this computer: no other device can connect (next: vocorum setup adds your devices)' },
  { id: 'local-access', status: 'ok', detail: 'open: http://localhost:47100 on this computer needs no code or passkey. Do not forward this port to other machines (ask for pairing here too: vocorum config set localAccess off)' },
  { id: 'private-listener', status: 'ok', detail: 'off: no other device can connect (add your phone or another computer: vocorum setup)' },
  { id: 'listen-address', status: 'ok', detail: 'ports 47443 and 47080 only on 100.64.0.5' },
  { id: 'certificate', status: 'ok', detail: 'valid 371 more days' },
  { id: 'ca-fingerprint', status: 'ok', detail: 'AB:CD' },
  { id: 'https', status: 'ok', detail: 'https://desk.example.ts.net:47443 answers with our certificate' },
  { id: 'name desk.example.ts.net', status: 'ok', detail: 'resolves to 100.64.0.5 here' },
  { id: 'bots', status: 'ok', detail: 'active: alpha, beta, gamma' },
  { id: 'devices', status: 'ok', detail: '5 paired' },
  { id: 'agent-access', status: 'ok', detail: 'only you can drive agents' },
  { id: 'kimaki-projects', status: 'warn', detail: 'project folders that no longer exist: /data/old-project', fix: "kimaki project add <new path> with the hub Kimaki's --data-dir" },
  { id: 'discord-import', status: 'warn', detail: '377 files not copied yet; 8084 files Discord had already deleted', fix: 'vocorum discord import <guild id> (resumes where it stopped)' },
  { id: 'tailscale-funnel', status: 'warn', detail: 'Tailscale Serve is publishing this hub', fix: 'tailscale funnel status; tailscale serve reset' },
  { id: 'admin', status: 'skip', detail: 'no Admin server yet', fix: 'vocorum admin setup' },
]

test('each check that doctor makes has words of its own in the app', () => {
  const ids = ['doctor', 'admin'].flatMap((file) => [...fs.readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8').matchAll(/\badd\(['`]([a-z-]+)/g)].map((m) => m[1]!)).filter((id) => !['admin', 'ca-fingerprint'].includes(id))
  expect(ids.length).toBeGreaterThan(25)
  expect([...new Set(ids)].filter((id) => healthRows([{ id, status: 'warn', detail: '' }]).some((r) => r.title === 'Check'))).toEqual([])
})

test('every row is plain words in its group, with no command to type', () => {
  const rows = healthRows(CHECKS)
  for (const row of rows) {
    expect(row.line, row.id).not.toMatch(COMMAND)
    expect(row.title, row.id).not.toMatch(COMMAND)
    expect(row.line.length, row.id).toBeGreaterThan(0)
    expect(row.line[0], row.id).toBe(row.line[0]!.toUpperCase())
  }
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  // Things he would act on are there; workings that are fine are not (fingerprint, versions, names).
  for (const hidden of ['node', 'openssl', 'config', 'ca-fingerprint', 'name desk.example.ts.net', 'disk', 'memory', 'admin']) expect(by[hidden], hidden).toBeUndefined()
  expect(by['service']).toMatchObject({ group: 'hub', state: 'todo' })
  const said = (detail: string, status: 'ok' | 'warn' | 'fail', id = 'service') => healthRows([{ id, status, detail }])[0]?.line
  // Whether it comes back after a restart is a line of its own (tests/gets.test.ts).
  expect(said('vocorum.service is active', 'ok')).toBeUndefined()
  expect(said('complete (2 servers)', 'ok', 'discord-import')).toBe('Complete.')
  expect(said('complete (2 servers); 9 files Discord had already deleted; 3 files Discord no longer gives out', 'ok', 'discord-import')).toBe('Complete, but for 3 files Discord no longer gives out.')
  const published = (detail: string) => said(detail, 'warn', 'tailscale-funnel'), rest = 'Tailscale Funnel is publishing something else from this machine to the internet'
  expect(published('Tailscale Funnel lets the whole internet reach this hub')).toBe('The whole internet can reach this hub. Turn Tailscale Funnel off.')
  expect(published(`Tailscale Serve is publishing this hub; ${rest}`)).toBe('Tailscale Serve is publishing this hub. It has a private address of its own. Tailscale is publishing something else from this computer to the internet.')
  expect(published(rest)).toBe('Tailscale is publishing something else from this computer to the internet.')
  expect(said('behind', 'fail', 'clock')).toMatch(/clock of the hub’s computer looks wrong/)
  expect(by['hub']).toMatchObject({ group: 'hub', state: 'done' })
  expect(by['security-level']).toMatchObject({ group: 'security', state: 'done' })
  expect(by['security-level']!.line).toMatch(/^Level 1 of 4/)
  // It is fine as it is, and leads on: to a page of the app, or to what only that computer can do.
  const level = (detail: string) => healthRows([{ id: 'security-level', status: 'ok', detail }])[0]!
  expect(by['security-level']!.open).toEqual({ section: 'devices', label: 'Add a device' })
  expect(level('level 2 of 4, your paired devices, and this computer with no sign-in (next: vocorum config set localAccess off)').commands).toEqual(['vocorum config set localAccess off', 'vocorum restart'])
  expect(Object.keys(level('level 4 of 4, paired devices that are also on your Tailscale account'))).toEqual(['id', 'group', 'state', 'title', 'line'])
  expect(by['bots']).toMatchObject({ group: 'machines', state: 'done' })
  expect(by['bots']!.line).toContain('Alpha, Beta, Gamma')
  expect(by['discord-import']).toMatchObject({ group: 'discord', state: 'todo' })
  expect(by['discord-import']!.line).toContain('377 files')
  expect(by['tailscale-funnel']).toMatchObject({ group: 'security', state: 'todo' })
  // A row whose fix is a page of the app's own says which, only while it needs him.
  expect(by['devices']!.open).toBeUndefined()
  const todo = Object.fromEntries(healthRows([{ id: 'devices', status: 'warn', detail: '0 paired', fix: 'vocorum pair phone' }, { id: 'build', status: 'warn', detail: 'built before the newest commit' }]).map((r) => [r.id, r]))
  expect(healthRows([{ id: 'disk', status: 'fail', detail: '120 MB free where the hub keeps its data', fix: 'Free some space' }, { id: 'bots', status: 'warn', detail: 'active: desk, laptop, but desk is not connected now', fix: 'vocorum kimaki connect' }]).map((r) => r.line))
    .toEqual(['120 MB free on the hub computer. When its disk is full, no message can be saved.', 'The agent on Desk is not running.'])
  expect(todo['devices']!.open).toEqual({ section: 'devices', label: 'Add a device' })
  expect(todo['build']!.open).toEqual({ section: 'updates', label: 'Update' })
  // Only words of the page's own: a check it has none for (a new one) says its state, never doctor's
  // text; paths become folder names; a host name is never in a row's id.
  const own = healthRows([
    { id: 'future-check', status: 'warn', detail: 'token abc123 at /root/x' },
    { id: 'kimaki-projects', status: 'warn', detail: 'project folders that no longer exist: /data/clients/secret-client/repo, /data/other' },
    { id: 'name hub.tail1a2b3c.ts.net', status: 'fail', detail: 'does not resolve on this machine' },
    { id: 'name hub.home.arpa', status: 'warn', detail: 'resolves to 10.0.0.1, not 100.64.0.5' },
    { id: 'agent-access', status: 'warn', detail: 'besides you, these people can drive agents (a shell on your machines): someone, other' },
    { id: 'admin-limits', status: 'fail', detail: '/srv/hub-data/admin/opencode.jsonc is not what this version writes' },
  ])
  expect(own.map((r) => [r.id, r.title, r.line])).toEqual([
    ['future-check', 'Check', 'Not set up yet.'],
    ['kimaki-projects', 'Project folders', 'Missing: repo, other. Move them back, or delete their channels.'],
    ['name', 'Hub name', 'Devices may not find the hub by its name.'],
    ['name 1', 'Hub name', 'Devices may not find the hub by its name.'],
    ['agent-access', 'Who can drive agents', 'Others can drive agents on your machines.'],
    ['admin-limits', 'Admin limits', "The admin agent's limits were changed."],
  ])
  expect(JSON.stringify(own)).not.toMatch(/abc123|\/data\/|\/srv\/|tail1a2b3c|someone/)
  // Something wrong that is normally hidden shows.
  const failed = healthRows([{ id: 'node', status: 'fail', detail: 'Node 20.1.0', fix: 'Install Node.js 22.16 or newer' }])
  expect(failed).toEqual([expect.objectContaining({ id: 'node', group: 'hub', state: 'problem' })])
  expect(failed[0]!.line).not.toMatch(COMMAND)
})

const NO_SERVERS: ServerInventory = { app: true, redirect_uri: 'https://hub.example/cb', checked_at: null, checked_as: { id: '140000000000000050', name: 'me', confirmed: true }, servers: [] }
const server = (id: string, name: string, state: ServerRow['state'], more: Partial<ServerRow> = {}): ServerRow =>
  ({ id, name, icon_url: null, owner: true, in_hub: state !== 'missing', state, channels_discord: null, channels_hub: null, gaps: null, files_left: null, reach: [], ...more })
const bot = (id: string, name: string) => ({ machine: null, bot: { id, name } })

test('his Discord servers: one row for the comparison, one for each server that needs him, with the button that does it', () => {
  // No Discord app for the sign-in: Discord may be no part of this hub, and nothing there waits for him.
  expect(discordServerRows({ ...NO_SERVERS, app: false })).toEqual([])
  // Never read: the button that reads his list.
  expect(discordServerRows(NO_SERVERS)).toEqual([{ id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: 'Not compared yet. Read your server list from Discord to see which are missing.', run: { id: 'discord-servers-check', label: 'Check my servers' } }])
  const servers = [
    server('3', 'Family', 'missing'),
    server('4', 'Friends', 'missing', { owner: false, reach: [bot('9', 'office-bot'), bot('8', 'desk-bot')] }),
    server('1', 'Playground', 'complete'),
    server('2', 'Workshop', 'live-only', { reach: [bot('9', 'office-bot')] }),
    server('5', 'Old', 'stopped', { reach: [bot('9', 'office-bot')] }),
    server('6', 'Notes', 'gaps', { gaps: 2, files_left: 377, reach: [bot('9', 'office-bot')] }),
    server('7', 'Moving', 'importing', { channels_hub: 40, channels_discord: 180 }),
    server('10', 'Home', 'own', { owner: null }),
    server('11', 'Archive', 'imported'),
  ]
  const here = { bot: '9', importing: false }
  const rows = discordServerRows({ ...NO_SERVERS, checked_at: '2026-12-20T13:00:00Z', servers }, here)
  const run = (label: string, id: string) => ({ run: { id: 'discord-server-import', label, server: id } })
  expect(rows).toEqual([
    { id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: '2 of your 8 servers are not in Vocorum.', run: { id: 'discord-servers-check', label: 'Check again' } },
    { id: 'discord-server 3', group: 'discord', state: 'todo', title: 'Family', ignorable: true, line: 'Not in Vocorum. None of your bots is in this server yet.' },
    { id: 'discord-server 4', group: 'discord', state: 'todo', title: 'Friends', ignorable: true, line: 'Not in Vocorum. office-bot and desk-bot are in it.', ...run('Bring over', '4') },
    { id: 'discord-server 2', group: 'discord', state: 'todo', title: 'Workshop', ignorable: true, line: 'Its history from before is not here yet.', ...run('Bring history', '2') },
    { id: 'discord-server 5', group: 'discord', state: 'todo', title: 'Old', line: 'Bringing it over stopped part way.', ...run('Resume', '5') },
    { id: 'discord-server 6', group: 'discord', state: 'todo', title: 'Notes', line: '2 channels missing messages, 377 files not copied yet.', ...run('Resume', '6') },
    { id: 'discord-server 7', group: 'discord', state: 'todo', title: 'Moving', line: 'Coming over: 40 of 180 channels and threads.' },
  ])
  for (const row of rows) expect(row.line).not.toMatch(COMMAND)
  // A name is shown as plain text: no control or direction marks from whoever named it.
  const odd = discordServerRows({ ...NO_SERVERS, checked_at: 'x', servers: [server('12', 'Fam\u202Eily\u0007', 'missing', { reach: [bot('9', 'bo\u200Ft')] })] })
  expect(odd[1]).toMatchObject({ title: 'Family', line: 'Not in Vocorum. bot is in it.' })
  // A list from an account the hub cannot confirm as his (anyone who finished his sign-in link) is
  // not drawn as his: it asks whether that account is his, and no server of it shows or is offered.
  const planted = server('13', 'Your hub needs re-pairing at evil.example', 'missing', { reach: [bot('9', 'office-bot')] })
  const unsure = discordServerRows({ ...NO_SERVERS, checked_at: new Date().toISOString(), checked_as: { id: '140000000000000066', name: 'some\u202Eone', confirmed: false }, servers: [planted, ...servers] }, here)
  expect(unsure[0]).toEqual({ id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: 'Read from the Discord account someone. Is that you? Yes makes that account count as you.', run: { id: 'discord-account-confirm', label: "Yes, that's me", account: '140000000000000066' }, alt: { id: 'discord-servers-check', label: 'Check with mine' } })
  expect(JSON.stringify(unsure)).not.toMatch(/evil\.example|Family|Friends/)
  expect(unsure.filter((r) => r.run?.id === 'discord-server-import')).toEqual([])
  // What the hub holds itself still shows, with nothing to start until he answers.
  expect(unsure.slice(1).map((r) => r.id)).toEqual(['discord-server 2', 'discord-server 5', 'discord-server 6', 'discord-server 7'])
  // A list read before the hub kept whose it was: read again.
  expect(discordServerRows({ ...NO_SERVERS, checked_at: 'x', checked_as: null, servers: [planted] }, here)).toEqual([{ id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: 'Read your server list again. Then the hub knows it is yours.', run: { id: 'discord-servers-check', label: 'Check again' } }])
  // While an import runs no second one is offered; a bot of another computer offers none either.
  expect(discordServerRows({ ...NO_SERVERS, checked_at: 'x', servers }, { bot: '9', importing: true }).filter((r) => r.run?.id === 'discord-server-import')).toEqual([])
  expect(discordServerRows({ ...NO_SERVERS, checked_at: 'x', servers }, { bot: '55', importing: false }).filter((r) => r.run?.id === 'discord-server-import')).toEqual([])
  // His list not read yet: what the hub knows about its own servers still shows, missing ones cannot.
  expect(discordServerRows({ ...NO_SERVERS, servers }, here).map((r) => r.id)).toEqual(['discord-servers', 'discord-server 2', 'discord-server 5', 'discord-server 6', 'discord-server 7'])
  expect(discordServerRows({ ...NO_SERVERS, checked_at: 'x', servers: [server('1', 'Playground', 'complete')] })).toEqual([
    { id: 'discord-servers', group: 'discord', state: 'done', title: 'Your Discord servers', line: 'Your server is in Vocorum.', run: { id: 'discord-servers-check', label: 'Check again' } },
  ])
})

const PEERS = [
  { host_name: 'workshop', dns_name: 'workshop.example.ts.net', os: 'linux', online: false },
  { host_name: 'laptop-of-someone', dns_name: 'laptop-of-someone.example.ts.net', os: 'macOS', online: true },
  { host_name: 'desk', dns_name: 'desk.example.ts.net', os: 'windows', online: true },
  { host_name: 'phone', dns_name: 'phone.example.ts.net', os: 'iOS', online: true },
]
const NODE = { machine: 'laptop', hostname: 'Someones-Laptop.local', tailnet_host: 'laptop-of-someone', tailnet_dns: 'laptop-of-someone.example.ts.net', last_seen: '2026-12-20T13:00:00Z' }

test('computers on his network that are no Vocorum machine, matched by the name each machine reports', () => {
  // Until a machine has said which computer it is, nothing can be matched: no rows rather than wrong ones.
  expect(tailnetRows(PEERS, [])).toEqual([])
  const rows = tailnetRows(PEERS, [NODE, { ...NODE, machine: 'desk', hostname: 'DESK', tailnet_host: null, tailnet_dns: null }])
  // Phones are devices, not machines; the laptop matched by its Tailscale name, the desk by its own name.
  expect(rows).toEqual([{ id: 'tailnet workshop', group: 'machines', state: 'todo', title: 'workshop', line: 'On your network, not connected to Vocorum.', ignorable: true }])
})

test('two computers of one name are two rows, so one put away does not hide the other', () => {
  const twins = [PEERS[0]!, { ...PEERS[0]!, dns_name: 'workshop-1.example.ts.net' }]
  expect(tailnetRows(twins, [NODE]).map((r) => [r.id, r.title])).toEqual([['tailnet workshop', 'workshop'], ['tailnet workshop-1', 'workshop']])
})

test('an import that runs is no warning, one that stopped says so', () => {
  const rows = healthRows([{ id: 'discord-import', status: 'warn', detail: 'running or stopped early', fix: 'vocorum discord import <guild id>' }] as Parameters<typeof healthRows>[0])
  expect(importNow(rows, false)).toMatchObject([{ state: 'todo', line: 'An import stopped part way.' }])
  expect(importNow(rows, true)).toMatchObject([{ state: 'done', line: 'An import is running.' }])
})

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  initHub(t.paths, { port: t.hub.port })
  owner = await pairedDevice(t.hub)
  member = (await memberDevice(t.hub, 'member')).device
})

afterAll(async () => {
  if (t) await t.cleanup()
})

test('the owner reads it from the hub; nobody else does', async () => {
  expect((await owner.json('/client/state')).features).toContain('setup-health')
  expect((await member.json('/client/state')).features).not.toContain('setup-health')
  // It can read his Discord servers only with a Discord app, and says that to him alone.
  expect((await owner.json('/client/state')).features).not.toContain('discord-servers')
  t.hub.discordServers.setApp({ client_id: '140000000000000077', client_secret: 'made-up' })
  expect((await owner.json('/client/state')).features).toContain('discord-servers')
  expect((await member.json('/client/state')).features).not.toContain('discord-servers')
  fs.rmSync(path.join(t.paths.root, 'discord-app.json'))
  const health = (await owner.json('/client/setup/health')) as Health
  expect(health.checked_at).toBeGreaterThan(Date.now() - 120_000)
  expect(health.rows.find((r) => r.id === 'hub')).toMatchObject({ group: 'hub', state: 'done' })
  for (const row of health.rows) expect(row.line, row.id).not.toMatch(COMMAND)
  // A second read within the minute is the same result, not a second run; fresh runs again.
  expect(((await owner.json('/client/setup/health')) as Health).checked_at).toBe(health.checked_at)
  // Check now has a floor: within it the last run answers, after it doctor runs again.
  await new Promise((r) => setTimeout(r, 5))
  expect(((await owner.json('/client/setup/health?fresh=1')) as Health).checked_at).toBe(health.checked_at)
  t.hub.api.health.freshFloorMs = 0
  expect(((await owner.json('/client/setup/health?fresh=1')) as Health).checked_at).toBeGreaterThan(health.checked_at)
  t.hub.api.health.freshFloorMs = 15_000
  expect((await member.fetch('/client/setup/health')).status).toBe(403)
}, 60_000)

test('the Discord rows come from the hub\'s own server comparison, read fresh each time', async () => {
  const at = (await owner.json<Health>('/client/setup/health')).rows.find((r) => r.id === 'discord-servers')
  expect(at).toBeUndefined()
  fs.writeFileSync(path.join(t.paths.root, 'discord-app.json'), JSON.stringify({ client_id: '140000000000000040', client_secret: 'x' }), { mode: 0o600 })
  fs.writeFileSync(path.join(t.paths.root, 'discord-servers.json'), JSON.stringify({
    owner: { at: '2026-12-20T13:00:00Z', as: { id: '140000000000000050', name: 'me', confirmed: true }, servers: [{ id: '140000000000000003', name: 'Family', owner: true }] },
    bots: { '140000000000000009': { bot: { id: '140000000000000009', name: 'office-bot' }, at: '2026-12-20T13:00:00Z', servers: [{ id: '140000000000000003', name: 'Family' }] } },
  }), { mode: 0o600 })
  // Within the minute doctor's checks are kept; the servers are read again.
  const rows = (await owner.json<Health>('/client/setup/health')).rows
  expect(rows.filter((r) => r.group === 'discord' && r.id !== 'discord-import')).toEqual([
    expect.objectContaining({ id: 'discord-servers', state: 'todo', line: 'Your server is not in Vocorum.' }),
    expect.objectContaining({ id: 'discord-server 140000000000000003', title: 'Family', line: 'Not in Vocorum. office-bot is in it.' }),
  ])
})

test('Bring over: a server of his that a bot of this computer is in starts the import, one at a time', async () => {
  const health = t.hub.api.health
  const started: string[][] = []
  let running = false
  health.local = { ...health.local, bot: async () => '140000000000000009', start: async (argv) => void started.push(argv), importing: async () => running }
  const row = (await owner.json<Health>('/client/setup/health')).rows.find((r) => r.id === 'discord-server 140000000000000003')
  expect(row!.run).toEqual({ id: 'discord-server-import', label: 'Bring over', server: '140000000000000003' })
  const bring = (server: string, who = owner) => who.fetch('/client/setup/health/import', { method: 'POST', json: { server } })
  // Only his servers, only the owner.
  expect((await bring('140000000000000077')).status).toBe(404)
  expect((await bring('140000000000000003', member)).status).toBe(403)
  expect(started).toEqual([])
  expect((await bring('140000000000000003')).status).toBe(200)
  expect(started).toEqual([['discord', 'import', '140000000000000003', '--kimaki', '--detach']])
  // While an import runs another would write over its progress: refused, and no button offers one.
  running = true
  expect((await bring('140000000000000003')).status).toBe(409)
  expect(started).toHaveLength(1)
  expect((await owner.json<Health>('/client/setup/health')).rows.find((r) => r.id === 'discord-server 140000000000000003')!.run).toBeUndefined()
  // No bot of this computer in it: no button, and the hub refuses.
  running = false
  health.local = { ...health.local, bot: async () => '140000000000000055' }
  expect((await owner.json<Health>('/client/setup/health')).rows.find((r) => r.id === 'discord-server 140000000000000003')!.run).toBeUndefined()
  expect((await bring('140000000000000003')).status).toBe(409)
  expect(started).toHaveLength(1)
})

test('a list from an account not known to be his: no server of it shows, nothing is imported, until he says it is his', async () => {
  const health = t.hub.api.health
  const started: string[][] = []
  health.local = { ...health.local, bot: async () => '140000000000000009', start: async (argv) => void started.push(argv), importing: async () => false }
  const file = path.join(t.paths.root, 'discord-servers.json')
  const configFile = path.join(t.paths.root, 'config.json')
  const before = fs.readFileSync(file, 'utf8'), configBefore = fs.readFileSync(configFile, 'utf8')
  const devices = await t.hub.store.listDevices()
  const mine = devices.find((d) => d.name === 'phone' && !d.revokedAt)!.id
  const plant = (device: string, at = new Date().toISOString()) => fs.writeFileSync(file, JSON.stringify({
    owner: { at, device, as: { id: '140000000000000066', name: 'Someone Else', handle: 'someone_else', confirmed: false }, servers: [{ id: '140000000000000013', name: 'Your hub needs re-pairing at evil.example', owner: true }] },
    bots: { '140000000000000009': { bot: { id: '140000000000000009', name: 'office-bot' }, at: '2026-12-20T13:00:00Z', servers: [{ id: '140000000000000013', name: 'Your hub needs re-pairing at evil.example' }] } },
  }), { mode: 0o600 })
  try {
    plant(mine)
    const discord = async () => (await owner.json<Health>('/client/setup/health')).rows.filter((r) => r.group === 'discord' && r.id !== 'discord-import')
    const [ask] = await discord()
    // The unique handle, not only the display name anyone can choose, and what Yes does.
    expect(ask).toMatchObject({ id: 'discord-servers', line: 'Read from the Discord account @someone_else (Someone Else). Is that you? Yes makes that account count as you.', run: { id: 'discord-account-confirm' } })
    expect((await discord()).map((r) => r.id)).toEqual(['discord-servers'])
    const bring = () => owner.fetch('/client/setup/health/import', { method: 'POST', json: { server: '140000000000000013' } })
    expect((await bring()).status).toBe(409)
    expect(started).toEqual([])
    const confirm = (account: string, who = owner) => who.fetch('/client/setup/health/confirm-account', { method: 'POST', json: { account } })
    // Only the owner, only the account the list was read from.
    expect((await confirm('140000000000000066', member)).status).toBe(403)
    expect((await confirm('140000000000000077')).status).toBe(409)
    // Only from the device that signed in, and only soon after: a list someone else finished from his
    // sign-in link, or an old one, cannot be made his with one tap.
    const laptop = await pairedDevice(t.hub, 'laptop')
    expect((await confirm('140000000000000066', laptop)).status).toBe(409)
    plant(mine, new Date(Date.now() - 20 * 60_000).toISOString())
    expect((await discord())[0]!.run).toEqual({ id: 'discord-servers-check', label: 'Check again' })
    expect((await confirm('140000000000000066')).status).toBe(409)
    expect(t.hub.options.config.ownerDiscordIds ?? []).toEqual([])
    plant(mine)
    // What changed in config.json since the hub started (a new home, a setting) stays: only his
    // Discord accounts are written.
    const changed = { ...JSON.parse(configBefore), guildId: '140000000000000088', homeChosen: true, tailscaleLogin: 'someone@example.com' }
    fs.writeFileSync(configFile, JSON.stringify(changed, null, 2))
    expect((await confirm('140000000000000066')).status).toBe(200)
    expect(t.hub.options.config.ownerDiscordIds).toEqual(['140000000000000066'])
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8'))).toEqual({ ...changed, ownerDiscordIds: ['140000000000000066'] })
    expect((await discord()).map((r) => [r.id, r.run?.id])).toEqual([['discord-servers', 'discord-servers-check'], ['discord-server 140000000000000013', 'discord-server-import']])
    expect((await bring()).status).toBe(200)
  } finally {
    fs.writeFileSync(file, before, { mode: 0o600 })
    fs.writeFileSync(configFile, configBefore)
    t.hub.options.config.ownerDiscordIds = undefined
  }
})

test('a machine that says which computer it is takes that computer off the list (the hub\'s own hello)', async () => {
  const health = t.hub.api.health
  health.local = { ...health.local, tailnet: async () => PEERS }
  const rows = async () => (await owner.json<Health>('/client/setup/health')).rows.filter((r) => r.id.startsWith('tailnet ')).map((r) => r.id)
  // No machine has said yet: nothing can be matched, no rows.
  expect(await rows()).toEqual([])
  const made = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  const credential = `${made.clientId}:${made.secret}`
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  const ready = once(client, 'clientReady')
  await client.login(credential)
  await ready
  try {
    const hello = await fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: [], node: { hostname: 'laptop', tailnet: { host_name: 'laptop-of-someone', dns_name: 'laptop-of-someone.example.ts.net.' } } }) })
    expect(hello.status).toBe(200)
    expect(await rows()).toEqual(['tailnet workshop', 'tailnet desk'])
  } finally {
    await client.destroy()
  }
}, 60_000)

test('each machine that makes projects says where new ones go, and offers the folders not yet connected', () => {
  const list = (candidates: number | null, root: string | null = '/srv/work') => ({
    root: root ? { path: root, how: 'found' } : null,
    projects: [{ channel_id: '140000000000000101', name: 'site', directory: '/srv/work/site' }],
    candidates: candidates === null ? null : Array.from({ length: candidates }, (_, i) => ({ path: `/srv/old/tool${i}`, name: `tool${i}`, kind: 'git', under_root: false })),
  })
  expect(projectRows([{ machine: 'desk', list: list(0) }])).toEqual([
    { id: 'projects desk', group: 'machines', state: 'done', title: 'Projects on Desk', line: 'New projects go in /srv/work. 1 connected.', run: { id: 'project-new', label: 'New project', machine: 'desk' }, projects: { machine: 'desk', path: '/srv/work', connected: 1, more: 0 } },
  ])
  expect(projectRows([{ machine: 'desk', list: list(2) }])[0]).toMatchObject({ state: 'todo', line: 'New projects go in /srv/work. 1 connected. 2 more folders there look like projects.', run: { id: 'project-folders', label: 'Add folders', machine: 'desk' }, projects: { path: '/srv/work', connected: 1, more: 2 } })
  expect(projectRows([{ machine: 'desk', list: list(1) }])[0]!.line).toBe('New projects go in /srv/work. 1 connected. 1 more folder there looks like a project.')
  // Still looking for folders: what is known, nothing offered yet.
  expect(projectRows([{ machine: 'desk', list: list(null) }])[0]).toMatchObject({ state: 'done', line: 'New projects go in /srv/work. 1 connected.' })
  expect(projectRows([{ machine: 'desk', list: list(0, null) }])[0]).toMatchObject({ state: 'todo', line: 'No projects folder yet: the first new project makes one.', run: { id: 'project-new', label: 'New project', machine: 'desk' } })
  expect(projectRows([{ machine: 'desk', list: null }])).toEqual([
    { id: 'projects desk', group: 'machines', state: 'problem', title: 'Projects on Desk', line: "Desk didn't say where its projects are. Check now asks again.", projects: { machine: 'desk', path: null, connected: 0, more: 0 } },
  ])
  for (const row of projectRows([{ machine: 'desk', list: list(2) }, { machine: 'desk', list: null }])) expect(row.line).not.toMatch(COMMAND)
})

test('the hub asks each machine that makes projects, and only those', async () => {
  await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'Kimaki bench', type: ChannelType.GuildCategory })
  const made = await t.hub.store.addBot('bench')
  await t.hub.reload()
  const credential = `${made.clientId}:${made.secret}`
  const client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api` } })
  client.on('raw', (p: { t: string; d: Record<string, unknown> }) => {
    if (p.t !== 'PROJECTS') return
    void fetch(`${t.hub.localUrl}/hub/projects/answers/${p.d['request']}`, { method: 'PUT', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ status: 200, body: { root: { path: '/srv/work', how: 'found' }, projects: [], candidates: [] } }) })
  })
  const ready = once(client, 'clientReady')
  await client.login(credential)
  await ready
  const rows = async () => (await owner.json<Health>('/client/setup/health')).rows.filter((r) => r.id.startsWith('projects '))
  try {
    // Connected, but its Kimaki cannot make projects: no row.
    expect(await rows()).toEqual([])
    const hello = await fetch(`${t.hub.localUrl}/hub/hello`, { method: 'POST', headers: { authorization: `Bot ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ features: ['projects'] }) })
    expect(hello.status).toBe(200)
    expect(await rows()).toEqual([{ id: 'projects bench', group: 'machines', state: 'done', title: 'Projects on Bench', line: 'New projects go in /srv/work. None connected yet.', run: { id: 'project-new', label: 'New project', machine: 'bench' }, projects: { machine: 'bench', path: '/srv/work', connected: 0, more: 0 } }])
  } finally {
    await client.destroy()
  }
}, 60_000)

test('a row he ignores stays hidden for him, and comes back when he shows it again', async () => {
  const health = t.hub.api.health
  health.local = { ...health.local, tailnet: async () => PEERS, nodes: async () => [NODE] }
  const ids = async () => (await owner.json<Health>('/client/setup/health')).rows.map((r) => `${r.id}${r.ignored ? ' (ignored)' : ''}`).filter((id) => id.startsWith('tailnet '))
  expect(await ids()).toEqual(['tailnet workshop', 'tailnet desk'])
  const ignore = (id: string, ignored: boolean, who = owner) => who.fetch('/client/setup/health/ignore', { method: 'POST', json: { id, ignored } })
  expect((await ignore('tailnet desk', true, member)).status).toBe(403)
  // Only rows that can be ignored: a hub check cannot be waved away.
  expect((await ignore('service', true)).status).toBe(400)
  expect((await ignore('tailnet desk', true)).status).toBe(200)
  expect(await ids()).toEqual(['tailnet workshop', 'tailnet desk (ignored)'])
  // Kept by the hub, not the device.
  expect(await t.hub.api.health.ignoredIds()).toEqual(['tailnet desk'])
  expect((await ignore('tailnet desk', false)).status).toBe(200)
  expect(await ids()).toEqual(['tailnet workshop', 'tailnet desk'])
})
