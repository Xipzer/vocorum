import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// No mounted field sees the loss of access. Both state reads must finish
// before the held reply for the regrant cases.
for (const step of ['unchanged', 'other server', 'still revoked', 'restored', 'restored before refusal', 'global', 'channel permissions', 'returning viewer', 'topic restored'] as const) {
  test.skipIf(!behaviour)(`queued edit with Settings closed: ${step}`, async () => {
    const topic = step === 'topic restored'
    const control = step === 'unchanged' || step === 'other server'
    const p = await f.page('desktop', { theme: topic || step === 'global' ? 'dark' : 'vocorum' })
    const guild = f.demo.website.guildId, channel = f.demo.website.id
    const other = snowflake(), owner = snowflake(), garden = snowflake()
    const held = Promise.withResolvers<void>()
    const writes: Array<{ viewer: string; grant: string; path: string; body: unknown }> = []
    const endpoint = topic ? `/client/channels/${channel}/settings` : `/client/guilds/${guild}`
    const layer = p.getByRole('dialog', { name: topic ? 'Channel settings' : 'Server settings' })
    const field = layer.getByRole('textbox', { name: topic ? 'Topic' : 'Server name', exact: true })
    const live = p.locator(topic ? '.chat-header .sub-topic' : '.side-title').first()
    const first = 'Initial edit', second = 'Queued edit'
    const body = (value: string) => topic ? { topic: value } : { name: value }
    const open = async () => {
      if (topic) await p.locator('.chat-header button[aria-label="More"]').click()
      else await p.locator('.side-title').click()
      await p.getByRole('menuitem', { name: topic ? 'Edit Channel' : 'Server Settings', exact: true }).click()
      await field.waitFor()
    }
    const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const close = async () => {
      await p.evaluate(() => history.back())
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      await layer.waitFor({ state: 'detached' })
      await settle()
    }
    let grant = 'Original', viewer = '', original = ''
    let row: object = {}
    const refresh = async (label: string, account = original) => {
      grant = label
      viewer = account
      const read = p.waitForResponse('**/client/state')
      if (step === 'channel permissions') f.hub.events.send('CHANNEL_PERMISSIONS_UPDATE', { guild_id: guild, channel_id: channel, permission_overwrites: [] })
      else f.hub.events.send('ACCESS_CHANGED', step === 'global' ? {} : { guild_id: step === 'other server' ? garden : guild })
      const state = await (await read).json()
      expect(state.me.id).toBe(account)
      const permissions = topic ? state.channels.find((c: { id: string }) => c.id === channel).permissions
        : state.guilds.find((g: { id: string }) => g.id === guild).permissions
      expect(permissions).toBe(label === 'Revoked' ? topic ? '66560' : '0' : topic ? '66576' : '32')
      await p.evaluate(id => { location.hash = `#/c/${id}` }, channel)
      await expect.poll(() => p.locator('.user-panel-me .user-panel-line').innerText()).toContain(label)
      await expect.poll(() => live.innerText()).toContain(step === 'other server' ? 'Original' : label)
      expect(await p.locator('.settings-layer').count()).toBe(0)
    }
    try {
      await rewriteState(p, s => {
        original ||= s.me.id
        viewer ||= original
        if (viewer !== original) {
          s.users.push({ ...s.users.find(u => u.id === original)!, id: viewer, global_name: 'Other viewer' })
          s.me.id = viewer
        }
        s.hub_owner = false
        Object.assign(s.users.find(u => u.id === viewer)!, { global_name: grant })
        const server = { ...s.guild, id: guild, name: step === 'other server' ? 'Original' : grant, icon: null, owner_id: owner, permissions: grant === 'Revoked' ? '0' : '32' }
        s.guild = server
        s.guilds = [server, { ...server, id: garden, name: 'Garden', permissions: grant === 'Unrelated' ? '0' : '32' }]
        const item = s.channels.find(c => c.id === channel)!
        Object.assign(item, { topic: grant, permissions: grant === 'Revoked' ? '66560' : '66576' })
        row = { ...(topic ? item : server) }
        return s
      })
      await p.route(/\/client\/(?:guilds\/[^/]+|channels\/[^/]+\/settings)$/, async r => {
        const req = r.request()
        if (req.method() !== 'PATCH') return r.fallback()
        const initial = writes.length === 0
        const data = req.postDataJSON(), receipt = { ...row, ...data }
        writes.push({ viewer, grant, path: new URL(req.url()).pathname, body: data })
        if (initial) await held.promise
        if (initial && step === 'restored before refusal') return r.fulfill({ status: 403, json: { error: 'First edit refused' } })
        await r.fulfill({ json: receipt })
      })
      await f.go(p, `#/c/${channel}`)
      await open()
      expect(await field.inputValue()).toBe('Original')
      await field.fill(first)
      await field.press(topic ? 'Control+Enter' : 'Enter')
      await expect.poll(() => writes.length).toBe(1)
      await field.fill(second)
      await field.press(topic ? 'Control+Enter' : 'Enter')
      await close()
      const initial = { viewer: original, grant: 'Original', path: endpoint, body: body(first) }
      expect(writes).toEqual([initial])
      if (step === 'other server') await refresh('Unrelated')
      if (!control) {
        await refresh('Revoked')
        if (step !== 'still revoked') await refresh('Restored')
      }
      const answered = p.waitForResponse(`**${endpoint}`)
      held.resolve()
      const response = await answered
      expect(response.status()).toBe(step === 'restored before refusal' ? 403 : 200)
      await response.finished()
      await settle()
      if (!control) {
        expect(writes).toEqual([initial])
        expect(await live.innerText()).toContain(grant)
        if (step === 'still revoked') await refresh('Restored')
        if (step === 'returning viewer') {
          await refresh('Other account', other)
          await open()
          expect(await field.inputValue()).toBe('Other account')
          await close()
          await refresh('Restored')
        }
        await open()
        expect(await field.inputValue()).toBe(second)
        expect(await field.isEnabled()).toBe(true)
        await close()
        await open()
        expect(await field.inputValue()).toBe(second)
        expect(writes).toEqual([initial])
        await layer.getByRole('button', { name: 'Save', exact: true }).click()
      }
      await expect.poll(() => live.innerText()).toContain(second)
      if (!control) await close()
      await open()
      expect(await field.inputValue()).toBe(second)
      expect(await layer.getByRole('button', { name: 'Save', exact: true }).count()).toBe(0)
      expect(writes).toEqual([initial, { viewer: original, grant, path: endpoint, body: body(second) }])
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}

// A removed member may never receive ACCESS_CHANGED. Rejoining reloads
// the server through GUILD_CREATE while the first PATCH is still out.
for (const step of ['self', 'self refused', 'fresh edit', 'other member', 'other server'] as const) {
  test.skipIf(!behaviour)(`closed rename during member removal: ${step}`, async () => {
    const p = await f.page('desktop', { theme: step === 'self refused' ? 'dark' : 'vocorum' })
    const guild = f.demo.website.guildId, channel = f.demo.website.id
    const garden = snowflake(), peer = snowflake(), owner = snowflake()
    const removed = step === 'other server' ? garden : guild
    const targetLost = removed === guild && step !== 'other member'
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    const field = layer.getByRole('textbox', { name: 'Server name', exact: true })
    const title = p.locator('.side-title')
    const viewer = p.locator('.user-panel-me .user-panel-line')
    const first = 'First rename', queued = 'Earlier draft', fresh = 'Intentional rename'
    const held = Promise.withResolvers<void>()
    const writes: Array<{ name: string; id: string; phase: string }> = []
    let me = '', phase = 'Original'
    const open = async () => {
      await title.click()
      await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
      await field.waitFor()
    }
    const close = async () => {
      await p.evaluate(() => history.back())
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      await layer.waitFor({ state: 'detached' })
    }
    const refresh = async (lost: boolean) => {
      phase = lost ? 'Removed' : 'Restored'
      const read = p.waitForResponse('**/client/state')
      if (lost) f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id: removed, user: { id: me } })
      else f.hub.events.send('GUILD_CREATE', { id: removed })
      const state = await (await read).json()
      expect(state.me.id).toBe(me)
      expect(state.guilds.some((g: { id: string }) => g.id === removed)).toBe(!lost)
      await expect.poll(() => viewer.innerText()).toContain(phase)
      if (!lost) await p.evaluate(id => { location.hash = `#/c/${id}` }, channel)
      await expect.poll(() => title.innerText()).toContain(lost && targetLost ? 'Garden' : 'Orchard')
      expect(await layer.count()).toBe(0)
    }
    try {
      await rewriteState(p, s => {
        me ||= s.me.id
        s.hub_owner = false
        Object.assign(s.users.find(u => u.id === me)!, { global_name: phase })
        const server = { ...s.guild, id: guild, name: 'Orchard', owner_id: owner, permissions: '32', icon: null }
        const other = { ...server, id: garden, name: 'Garden' }
        s.guilds = [server, other].filter(g => phase !== 'Removed' || g.id !== removed)
        s.guild = s.guilds[0]!
        if (phase === 'Removed' && targetLost) {
          s.channels = []
          s.threads = []
        }
        s.members = Object.fromEntries(s.guilds.map(g => [g.id, [me, peer].map(user_id => ({
          user_id, roles: [], nick: null, joined_at: phase === 'Restored' && g.id === removed && user_id === me
            ? '2026-12-20T11:00:00Z' : '2026-12-19T10:00:00Z',
        }))]))
        return s
      })
      await p.route('**/client/guilds/*', async route => {
        const req = route.request()
        if (req.method() !== 'PATCH') return route.fallback()
        const id = new URL(req.url()).pathname.split('/').at(-1)!
        const { name } = req.postDataJSON()
        writes.push({ id, name, phase })
        if (writes.length === 1) {
          await held.promise
          if (step === 'self refused') return route.fulfill({ status: 403, json: { error: 'Rename refused' } })
        }
        await route.fulfill({ json: { id, name } })
      })
      await f.go(p, `#/c/${channel}`)
      await open()
      expect(await field.inputValue()).toBe('Orchard')
      await field.fill(first)
      await field.press('Enter')
      await expect.poll(() => writes.length).toBe(1)
      await field.fill(queued)
      await field.press('Enter')
      await close()
      if (step === 'other member') {
        f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id: guild, user: { id: peer } })
        // A later event proves the removal was processed before releasing the PATCH.
        f.hub.events.send('USER_UPDATE', { id: me, global_name: 'After removal' })
        await expect.poll(() => viewer.innerText()).toContain('After removal')
      } else {
        await refresh(true)
        await refresh(false)
      }
      if (step === 'fresh edit') {
        await open()
        expect(await field.inputValue()).toBe(queued)
        await field.fill(fresh)
        await field.press('Enter')
        await close()
      }
      const original = { id: guild, name: first, phase: 'Original' }
      expect(writes).toEqual([original])
      const response = p.waitForResponse(`**/client/guilds/${guild}`)
      held.resolve()
      const answer = await response
      expect(answer.status()).toBe(step === 'self refused' ? 403 : 200)
      await answer.finished()
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      if (targetLost && step !== 'fresh edit') {
        expect(writes).toEqual([original])
        expect(await title.innerText()).toContain('Orchard')
        await open()
        expect(await field.inputValue()).toBe(queued)
        await close()
        await open()
        expect(await field.inputValue()).toBe(queued)
        expect(writes).toEqual([original])
        phase = 'Explicit retry'
        await layer.getByRole('button', { name: 'Save', exact: true }).click()
        await close()
      }
      const name = step === 'fresh edit' ? fresh : queued
      await expect.poll(() => title.innerText()).toContain(name)
      await open()
      expect(await field.inputValue()).toBe(name)
      expect(await layer.getByRole('button', { name: 'Save', exact: true }).count()).toBe(0)
      expect(writes).toEqual([original, { id: guild, name, phase }])
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
