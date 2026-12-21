// A recovered edit and the request already carrying it have the same lifetime.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const step of ['Enter', 'click', 'refusal', 'typing', 'typing then refusal', 'queued edit', 'owner change', 'other field', 'other target', 'other viewer', 'other device'] as const) {
  test.skipIf(!behaviour)(`Topic reopened after Back: ${step}`, async () => {
    const p = await f.page('desktop', { theme: step.startsWith('other') ? 'dark' : 'vocorum' })
    const channel = f.demo.website.id, peer = f.demo.kimaki.id
    const other = snowflake()
    const held = Promise.withResolvers<void>()
    const writes: Array<{ id: string; replacement: boolean; body: unknown }> = []
    const rows = new Map<string, object>()
    const layer = p.getByRole('dialog', { name: 'Channel settings' })
    const topic = layer.getByRole('textbox', { name: 'Topic', exact: true })
    const name = layer.getByRole('textbox', { name: 'Channel name', exact: true })
    const save = layer.getByRole('button', { name: 'Save', exact: true })
    const first = 'First submission'
    const next = 'Newer draft'
    const refusal = step === 'refusal' || step === 'typing then refusal'
    const newer = step === 'typing' || step === 'typing then refusal' || step === 'queued edit' || step === 'owner change'
    let owner = true
    let replacement = false
    const open = async () => {
      await p.locator('.chat-header button[aria-label="More"]').click()
      await p.locator('.sheet-item', { hasText: 'Edit Channel' }).click()
      await topic.waitFor()
    }
    const back = async () => {
      await p.evaluate(() => history.back())
      await layer.waitFor({ state: 'detached' })
    }
    const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const endpoint = '**/client/channels/*/settings'
    try {
      await rewriteState(p, s => {
        if (step === 'owner change') s.hub_owner = owner
        if (replacement) {
          if (step === 'other viewer') {
            s.users.push({ ...s.users.find(u => u.id === s.me.id)!, id: other, global_name: 'Another viewer' })
            s.me.id = other
          } else s.device.id = other
        }
        for (const c of s.channels) if (c.id === channel || c.id === peer) {
          Object.assign(c, { topic: replacement ? 'Replacement' : c.id === peer ? 'Peer' : owner ? 'Starting topic' : 'After handoff', permissions: '66576' })
          rows.set(c.id, { ...c })
        }
        return s
      })
      await p.route(endpoint, async r => {
        if (r.request().method() !== 'PATCH') return r.fallback()
        const id = new URL(r.request().url()).pathname.split('/').at(-2)!
        const body = r.request().postDataJSON()
        const row = rows.get(id)
        const initial = writes.length === 0
        writes.push({ id, replacement, body })
        if (initial) await held.promise
        if (initial && (refusal || replacement)) return r.fulfill({ status: 403, json: { error: 'Initial edit refused' } })
        await r.fulfill({ json: { ...row, ...body } })
      })
      await f.go(p, `#/c/${channel}`)
      await open()
      expect(await topic.inputValue()).toBe('Starting topic')
      await topic.fill(first)
      if (step === 'click') await save.click()
      else await topic.press('Control+Enter')
      await expect.poll(() => writes.length).toBe(1)
      await back()
      const target = step === 'other target' ? peer : channel
      if (step === 'other viewer' || step === 'other device') {
        replacement = true
        const read = p.waitForResponse('**/client/state')
        f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
        const state = await (await read).json()
        expect(step === 'other viewer' ? state.me.id : state.device.id).toBe(other)
        await settle()
      }
      if (replacement || target !== channel) {
        await p.evaluate(id => { location.hash = `#/c/${id}` }, target)
        await expect.poll(() => p.locator('.chat-header .sub-topic').first().textContent()).toContain(replacement ? 'Replacement' : 'Peer')
      }
      await open()
      const independent = step.startsWith('other')
      expect(await topic.inputValue()).toBe(replacement ? 'Replacement' : target !== channel ? 'Peer' : first)
      const expected: typeof writes = [{ id: channel, replacement: false, body: { topic: first } }]
      if (independent) {
        const field = step === 'other field' ? name : topic
        const body = step === 'other field' ? { name: 'independent' } : { topic: first }
        await field.fill(body.name ?? first)
        const answered = p.waitForResponse(endpoint)
        await field.press(step === 'other field' ? 'Enter' : 'Control+Enter')
        await (await answered).finished()
        await settle()
        expected.push({ id: target, replacement, body })
      } else if (newer) {
        await topic.fill(next)
        if (step === 'queued edit' || step === 'owner change') {
          await save.click()
          await topic.press('Control+Enter')
          if (step === 'queued edit') {
            await back()
            await open()
            expect(await topic.inputValue()).toBe(next)
            await save.click()
          } else {
            // The same account is still a channel manager, but the request
            // and its queued follow-up belonged to an earlier grant.
            owner = false
            f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
            await expect.poll(() => p.locator('.chat-header .sub-topic').first().textContent()).toContain('After handoff')
            expect(await topic.isEnabled()).toBe(true)
          }
        }
      } else if (step === 'Enter') await topic.press('Control+Enter')
      else if (step === 'click') {
        if (await save.count()) await save.click()
        expect(await save.count()).toBe(0)
      }
      await settle()
      expect.soft(writes).toEqual(expected)
      const reply = p.waitForResponse(endpoint)
      held.resolve()
      await (await reply).finished()
      await settle()
      if (refusal) {
        await expect.poll(() => layer.getByRole('alert').allTextContents()).toEqual(['Initial edit refused'])
        const retryValue = newer ? next : first
        expect(await topic.inputValue()).toBe(retryValue)
        await topic.press('Escape')
        await layer.waitFor({ state: 'detached' })
        await open()
        expect(await topic.inputValue()).toBe(retryValue)
        expect(writes).toEqual(expected)
        const retry = p.waitForResponse(endpoint)
        await save.click()
        await (await retry).finished()
        expected.push({ id: channel, replacement: false, body: { topic: retryValue } })
      } else if (newer) {
        expect(await topic.inputValue()).toBe(next)
        if (step !== 'queued edit') {
          expect(writes).toEqual(expected)
          if (step === 'owner change') expect(await p.locator('.chat-header .sub-topic').first().textContent()).toContain('After handoff')
          await topic.press('Control+Enter')
          await expect.poll(() => writes.length, { timeout: 3000 }).toBe(2)
        }
        expected.push({ id: channel, replacement: false, body: { topic: next } })
      }
      const confirmed = newer ? next : first
      await expect.poll(() => p.locator('.chat-header .sub-topic').first().textContent()).toContain(confirmed)
      await expect.poll(() => save.count()).toBe(0)
      expect(await layer.getByRole('alert').count()).toBe(0)
      expect(await topic.inputValue()).toBe(confirmed)
      if (step === 'other field') expect(await name.inputValue()).toBe('independent')
      // A settled draft must not mask the next event for that field.
      f.hub.events.send('CHANNEL_UPDATE', { ...rows.get(target), topic: 'Later topic' })
      await expect.poll(() => topic.inputValue()).toBe('Later topic')
      await back()
      await open()
      expect(await topic.inputValue()).toBe('Later topic')
      expect(writes).toEqual(expected)
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
