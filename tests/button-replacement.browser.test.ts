import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold, type Size } from './fold-kit.ts'

let f: Fold, channel: string, id: string
const shots = process.env['BUTTON_PAIRS']
const draft = 'Keep my notes\n  and their spaces'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.website.threads.create({ name: 'Draft review' })
  channel = t.id
  id = (await t.send('Review the draft')).id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const sizes: Size[] = shots ? ['desktop', 'phone', { width: 834, height: 1194 }] : ['phone']
for (const theme of ['vocorum', 'dark']) for (const size of sizes) {
  const touch = size !== 'desktop'
  for (const change of ['live', 'history', 'modal', 'unchanged'] as const) {
    test.skipIf(!behaviour)(`an ordinary answer belongs to its controls across reconnect: ${change} ${theme} ${typeof size === 'string' ? size : 'tablet'}`, async () => {
      const p = await f.page(size, { theme }, { ios: touch, touch, windows: !touch })
      const calls: Array<{ type: string; channelId: string; messageId: string; customId: string; attempt: string }> = []
      const errors: string[] = []
      p.on('pageerror', e => errors.push(e.message))
      const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>()
      const next = change === 'history' ? 'revised' : 'review'
      const label = change === 'unchanged' ? 'Review first' : 'Review revision'
      const controls = (label: string, custom_id: string) => [{ type: 1, components: [
        { type: 2, label, custom_id, style: 3 }, { type: 2, label: 'Later', custom_id: 'later', style: 2 },
      ] }]
      let components = controls('Review first', 'review'), original!: object
      let frame!: (t: string, d?: object) => void
      await p.routeWebSocket('**/client/events', socket => {
        frame = (t, d = {}) => socket.send(JSON.stringify({ t, d }))
        frame('HELLO')
      })
      await p.route(`**/client/channels/${channel}/messages?*`, async r => {
        const data = await (await r.fetch()).json()
        for (const m of data.messages) if (m.id === id) original = Object.assign(m, { components })
        await r.fulfill({ json: data })
      })
      await p.route('**/client/interactions', async r => {
        const n = calls.push(r.request().postDataJSON())
        if (n === 1) {
          await first.promise
          if (change === 'history') return r.fulfill({ status: 409, json: { error: 'Retired action failed' } })
          if (change === 'modal') return r.fulfill({ json: { acknowledged: true, type: 9, interactionId: '701',
            data: { title: 'Review first draft', custom_id: 'first', components: [] } } })
          return r.fulfill({ json: { acknowledged: false } })
        }
        await second.promise
        await r.fulfill({ json: { acknowledged: true, type: 6, interactionId: '702' } })
      })
      const row = p.locator(`#m-${id}`), box = p.locator('.composer textarea').first()
      const sibling = row.getByRole('button', { name: 'Later', exact: true })
      const target = row.locator('button').filter({ hasText: 'Review' })
      const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const shot = async (step: string) => {
        if (!shots) return
        const out = path.join(shots, `${change}-${step}-${theme}-${p.viewportSize()!.width}`)
        await p.screenshot({ path: `${out}.png` })
        fs.writeFileSync(`${out}.json`, JSON.stringify({ calls: calls.map(x => x.customId),
          busy: await row.locator('[aria-busy=true]').count(), disabled: await sibling.isDisabled(),
          marked: await row.locator('.clicked-marker').count(), errors: await row.getByRole('alert').count(),
          oldError: await p.getByText('Retired action failed', { exact: true }).count(), oldModal: await p.getByText('Review first draft', { exact: true }).count() }))
      }
      const release = async (gate: typeof first) => {
        const response = p.waitForResponse('**/client/interactions')
        gate.resolve(); await (await response).finished(); await settle()
      }
      const press = async () => {
        if (touch) await target.tap(); else await target.click()
        await target.evaluate((b: HTMLButtonElement) => b.click())
        await sibling.evaluate((b: HTMLButtonElement) => b.click())
      }
      try {
        await f.go(p, `#/c/${channel}`)
        await target.waitFor(); await box.fill(draft); await box.blur()
        await press()
        await expect.poll(() => calls.length).toBe(1)
        expect(await target.getAttribute('aria-busy')).toBe('true')
        expect(await sibling.isDisabled()).toBe(true)
        if (change !== 'unchanged') components = controls(label, next)
        if (change === 'live') {
          frame('MESSAGE_UPDATE', { ...original, components })
          await row.getByText(label, { exact: true }).waitFor({ state: 'attached' })
        }
        const read = p.waitForResponse(r => new URL(r.url()).pathname === `/client/channels/${channel}/messages`)
        frame('CLOSED'); frame('HELLO')
        await (await read).finished(); await settle()
        await row.getByText(label, { exact: true }).waitFor({ state: 'attached' })
        expect(calls.map(c => c.customId)).toEqual(['review'])
        await shot('reconnect')
        const unchanged = change === 'unchanged'
        expect.soft(await target.isDisabled()).toBe(unchanged)
        expect.soft(await sibling.isDisabled()).toBe(unchanged)
        expect.soft(await target.getAttribute('aria-busy')).toBe(unchanged ? 'true' : null)
        expect(await row.locator('.clicked-marker').count()).toBe(0)
        // If the replacement is ready, hold its answer too. The first reply
        // must neither unlock this choice nor put an error under it.
        const overlap = change === 'live' && await target.isEnabled()
        if (overlap) { await press(); await expect.poll(() => calls.length).toBe(2) }
        await release(first)
        await shot('late')
        const oldModal = p.getByText('Review first draft', { exact: true })
        expect.soft(await oldModal.count()).toBe(0)
        if (await oldModal.count()) { await p.keyboard.press('Escape'); await oldModal.waitFor({ state: 'detached' }) }
        expect.soft(await p.locator('.snackbar.bad:not([data-gone])').count()).toBe(unchanged ? 1 : 0)
        expect.soft(await p.getByText('Retired action failed', { exact: true }).count()).toBe(0)
        expect(await row.locator('.clicked-marker').count()).toBe(0)
        if (!overlap) await press()
        await expect.poll(() => calls.length).toBe(2)
        expect(await target.getAttribute('aria-busy')).toBe('true')
        expect(await sibling.isDisabled()).toBe(true)
        await release(second)
        await expect.poll(() => target.isEnabled()).toBe(true)
        frame('MESSAGE_UPDATE', { ...original, content: `-# clicked "${label}"`, components: [] })
        await row.locator('.clicked-marker').waitFor()
        expect(await row.locator('.clicked-marker').innerText()).toContain(label)
        expect(await row.locator('[aria-busy=true]').count() + await p.locator('.snackbar.bad:not([data-gone])').count()).toBe(0)
        expect(calls).toEqual(['review', next].map(customId => ({ type: 'button', channelId: channel, messageId: id, customId, attempt: expect.any(String) })))
        expect(new Set(calls.map((c) => c.attempt)).size).toBe(2)
        expect(await box.inputValue()).toBe(draft)
        expect(errors).toEqual([])
      } finally { first.resolve(); second.resolve(); await p.context().close() }
    }, 30_000)
  }
}
