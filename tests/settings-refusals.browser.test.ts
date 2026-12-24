import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

// A choice saved at once can be refused after its page closed, after another
// server opened, or after another account took over. The person who made it
// learns of the refusal on that target, in the page still open or the next
// one opened; nobody else does.
// A late local check after an accepted change, and a server error, are not
// refusals. All writes are intercepted; the first one is held.
// `everyone`: the server's Permissions page (@everyone), which stays open when another server opens.
// `level`, `mute`: the server's own Notification settings, open the same way.
type Control = 'permission' | 'everyone' | 'level' | 'mute' | 'separately' | 'colour' | 'category' | 'override'
// `again`: closed and reopened, then a second choice, while the first is still out.
type Event = 'reopen' | 'server' | 'viewer' | 'again'
type Reply = 'refused' | 'accepted' | 'failed'
const cases: Array<[Control, Event, Reply]> = []
for (const control of ['permission', 'everyone', 'level', 'mute', 'separately', 'colour', 'category', 'override'] as const) {
  // The store itself drops a notification choice's answer once another account took over.
  const events: Event[] = control === 'level' || control === 'mute' ? ['reopen', 'server'] : ['reopen', 'server', 'viewer']
  for (const event of events) cases.push([control, event, 'refused'])
  cases.push([control, 'viewer', 'accepted'], [control, 'reopen', 'failed'])
}
cases.push(['override', 'again', 'accepted'])

const settle = (p: Page) => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

for (const [control, event, reply] of cases) test.skipIf(!behaviour)(`settings refusal: ${control} after ${event}, ${reply}`, async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  p.setDefaultTimeout(3000)
  const guild = f.demo.website.guildId, other = snowflake(), owner = snowflake(), second = snowflake()
  const keeper = { id: snowflake(), name: 'Keeper', color: 0, hoist: false, mentionable: false, managed: false, permissions: '8', position: 5 }
  const role = { id: snowflake(), name: 'Gardener', color: 0, hoist: false, mentionable: false, managed: false, permissions: '0', position: 1 }
  const channel = { id: snowflake(), name: 'apples', type: 0, guild_id: guild, position: 0, parent_id: null as string | null, topic: 'Field notes', permissions: '8', permission_overwrites: [] as unknown[] }
  const shelf = { id: snowflake(), name: 'Shelf', type: 4, guild_id: guild, position: 9, parent_id: null, permissions: '8', permission_overwrites: [] as unknown[] }
  let firstId = '', viewer: 'first' | 'second' = 'first'
  const writes: Array<{ path: string; body: Record<string, unknown> }> = []
  const held = Promise.withResolvers<void>(), heldNext = Promise.withResolvers<void>()
  const notify = control === 'level' || control === 'mute'
  const roleSide = notify || control === 'permission' || control === 'everyone' || control === 'separately' || control === 'colour'
  const everyone = { id: guild, name: '@everyone', color: 0, hoist: false, mentionable: false, managed: false, permissions: '0', position: 0 }
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== f.origin) return r.abort()
    if (path === '/client/state') {
      const res = await r.fetch({ headers: { ...(await req.allHeaders()), 'x-vocorum-state': '' } })
      const s = await res.json()
      delete s.checkpoint
      firstId ||= s.me.id
      const me = viewer === 'first' ? firstId : second
      const person = s.users.find((u: { id: string }) => u.id === firstId)
      if (viewer === 'second') s.users.push({ ...person, id: second, username: 'second', global_name: 'Second' })
      s.me.id = me
      s.hub_owner = false
      s.guilds = [{ id: guild, name: 'Orchard', icon: null }, { id: other, name: 'Garden', icon: null }].map(g => ({ ...g, owner_id: owner, permissions: '8' }))
      if (s.guild?.id === guild) s.guild = { ...s.guild, name: 'Orchard', owner_id: owner, permissions: '8' }
      s.roles = { ...s.roles, [guild]: [{ ...everyone }, keeper, role] }
      s.members = { ...s.members, [guild]: [...(s.members?.[guild] ?? []).filter((m: { user_id: string }) => m.user_id !== me), { user_id: me, roles: [keeper.id], joined_at: new Date(0).toISOString() }] }
      s.channels.push({ ...channel }, { ...shelf })
      return r.fulfill({ response: res, json: s })
    }
    if (req.method() === 'GET' || req.method() === 'HEAD') return r.continue()
    if (path === '/client/read' || path === '/client/telemetry') return r.fulfill({ json: {} })
    const body = req.postDataJSON() ?? {}
    writes.push({ path, body })
    await (writes.length === 1 ? held : heldNext).promise
    if (reply === 'refused') return r.fulfill({ status: 403, json: { error: 'Edit refused' } })
    if (reply === 'failed') return r.fulfill({ status: 503, json: { error: 'Hub busy' } })
    // Accepted: the hub replies, then echoes the change to every open client.
    if (notify) return r.fulfill({ json: {} })
    const echo = (type: string, data: unknown) => setTimeout(() => f.hub.events.send(type, data), 30)
    if (path.startsWith(`/client/guilds/${guild}/roles/`)) {
      const edited = path.endsWith(`/${guild}`) ? everyone : role
      Object.assign(edited, body)
      echo('GUILD_ROLE_UPDATE', { guild_id: guild, role: { ...edited } })
      return r.fulfill({ json: { ...edited } })
    }
    if (path === `/client/channels/${channel.id}/settings`) {
      Object.assign(channel, body)
      echo('CHANNEL_UPDATE', { ...channel })
      return r.fulfill({ json: { ...channel } })
    }
    const overwrite = { id: guild, type: 0, ...body }
    channel.permission_overwrites = [overwrite]
    echo('CHANNEL_PERMISSIONS_UPDATE', { channel_id: channel.id, permission_overwrites: [overwrite] })
    return r.fulfill({ json: { channel_id: channel.id, permission_overwrites: [overwrite] } })
  })
  const server = p.getByRole('dialog', { name: 'Server settings' })
  const channelLayer = p.getByRole('dialog', { name: 'Channel settings' })
  const layer = roleSide ? server : channelLayer
  const alerts = () => p.locator('.settings-layer [role=alert]').allTextContents()
  const refresh = async () => {
    const load = p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await load
    await settle(p)
    await settle(p)
  }
  const closeAll = async () => {
    for (let i = 0; i < 4 && await p.locator('.settings-layer').count(); i++) {
      await p.keyboard.press('Escape')
      await settle(p)
    }
  }
  const open = async () => {
    await closeAll()
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    await server.waitFor()
    if (notify) {
      await server.getByRole('button', { name: 'Notification Settings', exact: true }).click()
    } else if (control === 'everyone') {
      await server.getByRole('button', { name: 'Permissions', exact: true }).click()
    } else if (roleSide) {
      await server.getByRole('button', { name: 'Roles', exact: true }).click()
      await server.getByRole('button', { name: 'Edit Gardener', exact: true }).click()
    } else {
      await server.getByRole('button', { name: 'Channels', exact: true }).click()
      await server.getByRole('button', { name: 'Edit apples', exact: true }).click()
      await channelLayer.waitFor()
      if (control === 'override') await channelLayer.getByRole('button', { name: 'Permissions', exact: true }).click()
    }
    await settle(p)
  }
  const select = async (id: string) => {
    await p.evaluate(value => localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, value), id)
    f.hub.events.send('GUILD_UPDATE', { id: other, name: 'Garden', icon: null })
    await f.hub.events.flush()
    await settle(p)
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await open()
    if (control === 'permission' || control === 'everyone') await layer.getByRole('switch', { name: 'Create invite' }).click()
    if (control === 'level') await layer.getByRole('radio', { name: /^Nothing/ }).check({ force: true })
    // '3 hours' stands in a channel's own menu, so it stands here too.
    if (control === 'mute') await layer.getByLabel('Mute server', { exact: true }).selectOption({ label: '3 hours' })
    if (control === 'separately') await layer.getByRole('switch', { name: 'Show members separately' }).click()
    if (control === 'colour') await layer.getByRole('button', { name: '#1abc9c', exact: true }).click()
    if (control === 'category') await layer.getByLabel('Category', { exact: true }).selectOption(shelf.id)
    if (control === 'override') await layer.getByRole('radio', { name: 'Allow Create invite', exact: true }).click()
    await expect.poll(() => writes.length).toBe(1)
    if (event === 'again') {
      await closeAll()
      await open()
      // An override is sent whole: the second choice waits until the first is in it.
      const next = layer.getByRole('radio', { name: 'Allow Manage channels', exact: true })
      expect(await next.isDisabled()).toBe(true)
      held.resolve()
      await next.click()
      await expect.poll(() => writes.length).toBe(2)
      heldNext.resolve()
      await expect.poll(() => next.isChecked()).toBe(true)
      expect(writes.map(w => w.body['allow'])).toEqual(['1', '17'])
      return
    }
    if (event === 'reopen') { await closeAll(); await open() }
    if (event === 'server') await select(other)
    if (event === 'viewer') { viewer = 'second'; await refresh(); await open() }
    const answered = p.waitForResponse(r => r.request().method() !== 'GET' && !r.url().includes('/client/state'))
    held.resolve()
    await (await answered).finished()
    await settle(p)
    await settle(p)
    if (event === 'viewer') {
      // The successor never sees the earlier account's refusal.
      expect(await alerts()).toEqual([])
      await closeAll()
      await open()
      expect(await alerts()).toEqual([])
      viewer = 'first'
      await refresh()
    }
    const seen = await alerts()
    // A server's own page follows the server picked: it never shows this server's answer as the
    // other one's. (A channel's page stays on its channel.)
    if (event === 'server' && roleSide) expect(seen.filter(text => text.includes('Edit refused')), 'shown on the other server').toEqual([])
    if (event === 'server') await select(guild)
    // A page still open on the target shows it there; otherwise the next one does.
    if (!await p.locator('.settings-layer').count()) await open()
    const shown = [...seen, ...await alerts()].filter(text => text.includes('Edit refused'))
    if (reply === 'refused') expect(shown.length).toBeGreaterThan(0)
    else expect(shown).toEqual([])
    // Shown once: a later visit starts clean.
    await open()
    expect((await alerts()).filter(text => text.includes('not saved'))).toEqual([])
    const target = notify ? `/client/notifications/${guild}` : control === 'everyone' ? `/client/guilds/${guild}/roles/${guild}` : roleSide ? `/client/guilds/${guild}/roles/${role.id}` : control === 'category' ? `/client/channels/${channel.id}/settings` : `/client/channels/${channel.id}/permissions/${guild}`
    expect(writes.map(w => w.path)).toEqual([target])
  } finally {
    held.resolve()
    heldNext.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 30_000)

// Two changes on one target, the first still on its way when the page is closed and opened again.
// Two permissions are two changes: each refusal is told. A level picked again is one choice: the
// older pick's refusal is nobody's news, in the page open now or the next one.
for (const kind of ['two permissions', 'one level'] as const) test.skipIf(!behaviour)(`settings refusal: ${kind}, changed again after a reopen`, async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  p.setDefaultTimeout(3000)
  const both = kind === 'two permissions'
  const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let writes = 0
  await p.route(both ? '**/client/channels/*/permissions/*' : '**/client/notifications/**', async r => {
    if (r.request().method() === 'GET') return r.continue()
    const n = writes++
    await answers[n]!.promise
    return n && !both ? r.fulfill({ json: {} }) : r.fulfill({ status: 403, json: { error: `Edit refused ${n + 1}` } })
  })
  const server = p.getByRole('dialog', { name: 'Server settings' }), channel = p.getByRole('dialog', { name: 'Channel settings' })
  const layer = both ? channel : server
  const alerts = () => p.locator('.settings-layer [role=alert]').allTextContents()
  const close = async () => {
    for (let i = 0; i < 4 && await p.locator('.settings-layer').count(); i++) {
      await p.keyboard.press('Escape')
      await settle(p)
    }
  }
  const open = async () => {
    await close()
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    await server.getByRole('button', { name: both ? 'Channels' : 'Notification Settings', exact: true }).click()
    if (both) {
      await server.getByRole('button', { name: `Edit ${f.demo.website.name}`, exact: true }).click()
      await channel.getByRole('button', { name: 'Permissions', exact: true }).click()
    }
    await settle(p)
  }
  const change = (n: number) => both
    ? layer.getByRole('radio', { name: n ? 'Allow Manage channels' : 'Allow Create invite', exact: true }).click()
    : layer.getByRole('radio', { name: n ? /^Only @mentions/ : /^Nothing/ }).check({ force: true })
  const answer = async (n: number) => {
    const reply = p.waitForResponse(r => r.request().method() !== 'GET' && /permissions|notifications/.test(r.url()))
    answers[n]!.resolve()
    await (await reply).finished()
    await settle(p)
    await settle(p)
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await open()
    await change(0)
    await expect.poll(() => writes).toBe(1)
    await open()
    // An override is sent whole, so its next change waits for the answer to this one.
    if (!both) await change(1)
    await answer(0)
    const first = await alerts()
    if (both) await change(1)
    await expect.poll(() => writes).toBe(2)
    await answer(1)
    if (both) {
      expect(first).toEqual(['An earlier change was not saved. Edit refused 1'])
      expect(await alerts()).toEqual(['Edit refused 2'])
    } else expect([...first, ...await alerts()]).toEqual([])
    await open()
    expect(await alerts()).toEqual([])
  } finally {
    for (const a of answers) a.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 30_000)

test.skipIf(!behaviour)('settings refusal: one already shown stays with its server when another opens in the same page', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  p.setDefaultTimeout(3000)
  const guild = f.demo.website.guildId, other = snowflake()
  const server = p.getByRole('dialog', { name: 'Server settings' })
  await p.route('**/client/state', async r => {
    const res = await r.fetch({ headers: { ...(await r.request().allHeaders()), 'x-vocorum-state': '' } })
    const s = await res.json()
    delete s.checkpoint
    s.guilds = [{ id: guild, name: 'Orchard', icon: null }, { id: other, name: 'Garden', icon: null }].map(g => ({ ...g, owner_id: s.me.id, permissions: '8' }))
    return r.fulfill({ response: res, json: s })
  })
  await p.route('**/client/notifications/**', r => r.fulfill({ status: 403, json: { error: 'Edit refused' } }))
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
    await server.getByRole('button', { name: 'Notification Settings', exact: true }).click()
    await server.getByRole('radio', { name: /^Nothing/ }).check({ force: true }).catch(() => {})
    await server.getByRole('alert').filter({ hasText: 'Edit refused' }).waitFor()
    await p.evaluate(value => localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, value), other)
    f.hub.events.send('GUILD_UPDATE', { id: other, name: 'Garden', icon: null })
    await f.hub.events.flush()
    await server.getByText('Channels and threads in Garden without their own setting use this.').waitFor()
    await settle(p)
    expect(await server.getByRole('alert').allTextContents()).toEqual([])
  } finally {
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 30_000)
