// The page and the local notification dispatcher read the same per-viewer
// settings. A refused child write never enters that authoritative snapshot.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { expect, test, vi } from 'vitest'
import { ClientEvents } from '../src/events.ts'
import type { Hub } from '../src/hub.ts'
import { Notifications, effectiveSetting, type PushPayload } from '../src/notifications.ts'
import type { NotificationLevel } from '../src/store.ts'

const push = vi.hoisted(() => vi.fn())
vi.mock('../src/push.ts', () => ({ loadVapidKeys: () => ({}), sendPush: push, isPushEndpoint: () => false }))

const guild = { id: '100', name: 'Studio', owner_id: '101', permissions: '8' }
const channel = { id: '104', type: 0, name: 'plans', guild_id: guild.id, permissions: '8', permission_overwrites: [] }
const viewers = ['101', '102'] as const
const members = viewers.map(userId => ({ userId, roles: JSON.stringify(['130']) }))
type Levels = Record<string, NotificationLevel>
const settings = (levels: Levels, id: string) => ({ [guild.id]: { level: levels[id]!, muted_until: null } })
const label = { mentions: 'Only @mentions', nothing: 'Nothing', all: 'All Messages' }

// Keep the actual chain, role lookup, eligibility, cooldown and NOTIFY fanout.
// No listening port or push subscription: only the final sockets are collectors.
async function notices(levels: Levels, gap: number) {
  const hub = {
    sessions: { summaryOf: () => undefined, onlyMachineIn: () => null },
    options: { config: { ownerUserId: viewers[0] } }, guildIds: new Set([guild.id]), guilds: [guild],
    boards: { isCarrier: async () => false }, guests: { alerted: () => [], tells: () => true, place: (_: string, where: object) => where, is: () => false }, dms: { get: () => null }, iconNumbers: { beside: async () => new Map() },
    access: { can: async () => true, canGuild: async () => true, listed: async () => true, isCurrent: () => true,
      view: async () => ({ listed: new Map([[channel.id, 1n]]) }) }, presence: { doNotDisturb: () => false },
    store: { notificationSettings: async (id: string) => settings(levels, id), notificationSettingsNow: (id: string) => settings(levels, id),
      currentAppSession: () => true, pushSubscriptions: async () => [], listDevices: async () => viewers.map((id) => ({ id: `local-${id}`, userId: id, kind: 'app', createdAt: Date.now() })), db: { batch: async () => ({}) } }, userOf: (d: { userId: string }) => d.userId,
    twin: { members: { list: async () => members }, users: { get: async () => new Map(viewers.map((id) => [id, { id, bot: false }])) }, prisma: {
      channel: { findUnique: async () => ({ id: channel.id, name: channel.name, guildId: guild.id, parentId: null }) },
      role: { findMany: async () => [{ id: '130', name: 'Readers', guildId: guild.id }] },
      user: { findMany: async () => viewers.map((id) => ({ id, username: `Reader ${id}`, globalName: null })) },
      message: { findUnique: async ({ where }: { where: { id: string } }) => ({
        channelId: channel.id, authorId: '103', components: '[]', type: 0, flags: 0,
        content: where.id === '201' ? '<@101> <@102>' : '<@&130>',
      }) },
    } },
  } as unknown as Hub
  const events = new ClientEvents(hub)
  Object.assign(hub, { events })
  const delivery = new Notifications(hub, 'unused')
  const received: Record<string, PushPayload[]> = {}
  for (const userId of viewers) {
    received[userId] = []
    const socket = { readyState: 1, send: (raw: string) => {
      const { t, d } = JSON.parse(raw)
      if (t === 'NOTIFY') received[userId]!.push(d)
    } }
    const sockets = events['sockets'] as unknown as Map<object, object>
    sockets.set(socket, { userId, deviceId: `local-${userId}`, visible: false, channelId: null, kind: 'app' })
  }
  const where = await delivery.chain(channel.id)
  expect(where?.chain).toEqual([channel.id, guild.id])
  const base = { author: { id: '103', username: 'Writer' }, channel_id: channel.id }
  // The window in which the same thing does not buzz twice counts on the monotonic clock.
  const now = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(now)
  try {
    delivery['queueMessage']({ ...base, id: '201', content: '<@101> <@102>', mentions: viewers.map(id => ({ id })) })
    await delivery.flush()
    clock.mockReturnValue(now + gap)
    delivery['queueMessage']({ ...base, id: '202', content: '<@&130>', mention_roles: ['130'] })
    await delivery.flush()
  } finally { clock.mockRestore() }
  for (const id of viewers) {
    expect(effectiveSetting(where!.chain, settings(levels, id))).toEqual({ level: levels[id], muted: false })
    const expected = levels[id] === 'nothing' ? [] : gap < 3000 ? ['201'] : ['201', '202']
    expect(received[id]!.map(n => [n.channel_id, n.kind, n.message_id])).toEqual(expected.map(mid => [channel.id, 'mention', mid]))
    if (expected[1]) expect(received[id]![1]!.body).toBe('@Readers')
  }
  expect(push).not.toHaveBeenCalled()
  return received
}

const dist = path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) && fs.readdirSync(cache)
  .filter(dir => /^chromium-\d+$/.test(dir)).sort().reverse().map(dir => path.join(cache, dir, 'chrome-linux64/chrome')).find(bin => fs.existsSync(bin)))
const origin = 'http://127.0.0.1:49993'

async function show(p: Page, reload: boolean) {
  if (reload) {
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await p.waitForFunction(() => !history.state?.layers?.length)
    await p.reload()
  }
  else await p.goto(`${origin}/#/c/${channel.id}`)
  await p.waitForFunction(() => typeof Reflect.get(window, 'emitLocal') === 'function')
  const synced = p.waitForResponse('**/client/state')
  await p.evaluate(() => Reflect.get(window, 'emitLocal')('HELLO', {}))
  await (await synced).finished()
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
  await p.locator('.settings-nav-item', { hasText: /^Channels$/ }).click()
  await p.getByRole('button', { name: 'Edit plans', exact: true }).click()
  await p.locator('.settings-nav-item', { hasText: /^Notifications$/ }).click()
}

for (const [before, after] of [['mentions', 'nothing'], ['nothing', 'mentions']] as const) {
  test.skipIf(!executablePath || !fs.existsSync(path.join(dist, 'index.html')))(`refused child inherits ${after} after ${before}; reload and local direct/role notices agree`, async () => {
    const browser = await chromium.launch({ executablePath: executablePath || undefined, args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] })
    const levels: Levels = { '101': before, '102': before }
    const writes: unknown[] = [], errors: string[] = []
    const release = Promise.withResolvers<void>()
    try {
      for (const id of viewers) {
        const p = await browser.newPage({ offline: true, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })
        p.setDefaultTimeout(6000)
        p.on('pageerror', e => errors.push(e.message))
        await p.addInitScript(`window.WebSocket = class {
          static OPEN = 1; static CONNECTING = 0; static CLOSED = 3; readyState = 1
          constructor() { window.emitLocal = (t, d) => this.onmessage?.({ data: JSON.stringify({ t, d }) }) }
          send() {}
          close() { this.readyState = 3 }
        }`)
        await p.route('**/*', async r => {
          const req = r.request(), url = new URL(req.url()), key = url.pathname
          if (url.origin !== origin) return r.abort()
          if (key.startsWith('/client/notifications/')) {
            writes.push([id, req.method(), key, req.postDataJSON()])
            await release.promise
            return r.fulfill({ status: 409, json: { error: 'Not saved' } })
          }
          if (req.method() !== 'GET') return r.abort()
          if (key === '/client/state') return r.fulfill({ json: {
            guild, guilds: [guild], me: { id }, device: { id: `local-${id}`, name: 'Desk' }, bot: { id: '103' },
            users: viewers.map(id => ({ id, username: `Reader ${id}` })), channels: [channel], threads: [], roles: {},
            members: { [guild.id]: viewers.map(user_id => ({ user_id, roles: ['130'] })) }, read: {}, commands: [], favourites: [], machines: [], machine_bots: {},
            notifications: { default_level: 'mentions', settings: settings(levels, id), hide_muted: [], push_subscribed: false },
          } })
          if (key.startsWith('/client/avatars/')) return r.fulfill({ status: 404 })
          if (key.startsWith('/client/')) return r.fulfill({ json: { signedIn: true, local: true, messages: [], machines: [], sessions: [], services: [], requests: [], channels: [], threads: [], mentions: [], bookmarks: [], schedules: [], run: null, state: null } })
          const file = path.resolve(dist, key === '/' ? 'index.html' : key.slice(1))
          return file.startsWith(dist + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.abort()
        })
        const radios = p.getByRole('radiogroup', { name: 'Notify me about' })
        const selected = () => radios.locator('input:checked').inputValue()
        const note = () => radios.locator('small').first().innerText()
        const check = async (step: string) => {
          await expect.poll(selected).toBe('inherit')
          expect(await note()).toBe(`${label[levels[id]!]}, from the server.`)
          const dir = process.env['HUB_SCREENSHOTS']
          if (dir) await p.screenshot({ path: path.join(dir, `inherit-${after}-${id}-${step}.png`) })
        }
        await show(p, false)
        await check('initial')
        if (id === '101') {
          const pending = p.waitForRequest('**/client/notifications/104')
          await radios.getByText('All Messages', { exact: true }).click()
          await pending
          expect(await selected()).toBe('all')
          levels[id] = after
          await p.evaluate(data => Reflect.get(window, 'emitLocal')('NOTIFICATION_SETTINGS_UPDATE', data), { scope_id: guild.id, level: after, muted_until: null })
          await expect.poll(note).toBe(`${label[after]}, from the server.`)
          expect(await selected()).toBe('all')
          release.resolve()
          await p.getByText('The notification setting was not changed. Not saved', { exact: true }).waitFor()
          await check('refused')
        }
        await show(p, true)
        await check('reloaded')
        expect(await p.getByText('Not saved', { exact: true }).count()).toBe(0)
        await p.close()
      }
      expect(writes).toEqual([['101', 'PUT', '/client/notifications/104', { level: 'all' }]])
      expect(errors).toEqual([])
      const delivered = await notices(levels, 4000)
      const rapid = await notices(levels, 100)
      const dir = process.env['HUB_SCREENSHOTS']
      if (dir) fs.writeFileSync(path.join(dir, `inherit-${after}.json`), JSON.stringify({ before, levels, writes, delivered, rapid }, null, 2))
    } finally { release.resolve(); await browser.close() }
  }, 30_000)
}
