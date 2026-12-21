import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { snowflake } from '../src/config.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

// Reusing a target id cannot join two viewers' writes. Returning to the
// same viewer while the first reply is still out cannot revive its queue.
for (const status of [200, 403]) test.skipIf(!behaviour)(`device rename: returning viewer before ${status}`, async () => {
  const p = await f.page()
  const other = snowflake()
  const first = Promise.withResolvers<void>()
  const layer = p.locator('.settings-layer')
  const field = p.getByRole('textbox', { name: 'Device name', exact: true })
  const row = layer.locator('.settings-field', { has: field })
  const title = layer.locator('.settings-profile-name')
  const writes: unknown[] = []
  const names = { original: 'Desktop', other: 'Studio' }
  let active: keyof typeof names = 'original'
  const open = async () => {
    await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
    await field.waitFor()
  }
  const handoff = async (to: typeof active) => {
    active = to
    const reply = p.waitForResponse('**/client/state')
    f.hub.events.send('GUILD_CREATE', { id: f.demo.website.guildId })
    expect((await (await reply).json()).device.name).toBe(names[to])
    await layer.waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.user-panel-me small').innerText()).toBe(names[to])
    await open()
  }
  try {
    await rewriteState(p, s => {
      if (active === 'other') {
        s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: other, global_name: 'Other viewer' })
        s.me.id = other
      }
      return { ...s, hub_owner: false, device: { id: 'shared-id', name: names[active] } }
    })
    await p.route('**/client/devices/*', async route => {
      const req = route.request(), name = req.postDataJSON().name
      const initial = writes.push([active, req.method(), new URL(req.url()).pathname, name]) === 1
      if (initial) {
        await first.promise
        if (status === 403) return route.fulfill({ status, json: { error: 'Original refused' } })
      } else names[active] = name
      await route.fulfill({ json: { devices: [{ id: 'shared-id', current: true, name, created_at: 100, last_seen_at: 100, push: false, online: true }] } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await open()
    await field.fill('First')
    await field.press('Enter')
    await expect.poll(() => writes.length).toBe(1)
    await field.fill('Queued')
    await field.press('Enter')
    await handoff('other')
    expect(await field.inputValue()).toBe('Studio')
    await field.fill('Other choice')
    await field.press('Enter')
    await title.filter({ hasText: 'Other choice' }).waitFor()
    await handoff('original')
    expect(await field.inputValue()).toBe('Queued')
    const reply = p.waitForResponse('**/client/devices/shared-id')
    first.resolve()
    await (await reply).finished()
    await p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    expect(await row.getByRole('alert').count()).toBe(0)
    await field.press('Escape')
    await layer.waitFor({ state: 'detached' })
    await open()
    expect(await field.inputValue()).toBe('Queued')
    const expected = [['original', 'PATCH', '/client/devices/shared-id', 'First'], ['other', 'PATCH', '/client/devices/shared-id', 'Other choice']]
    expect(writes).toEqual(expected)
    await row.getByRole('button', { name: 'Save' }).click()
    await title.filter({ hasText: 'Queued' }).waitFor()
    expect(writes).toEqual([...expected, ['original', 'PATCH', '/client/devices/shared-id', 'Queued']])
  } finally {
    first.resolve()
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
}, 30_000)
