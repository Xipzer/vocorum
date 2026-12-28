import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

for (const label of ['Display Name', 'Device name']) for (const result of ['accepted', 'refused', 'edit after refusal']) {
  test.skipIf(!behaviour)(`${label}: ${result} feedback belongs to the submitted edit`, async () => {
    const p = await f.page()
    const device = label === 'Device name'
    const field = p.getByRole('textbox', { name: label, exact: true })
    const row = p.locator('.settings-field', { has: field })
    const alert = row.getByRole('alert')
    const held = Promise.withResolvers<void>()
    const writes: unknown[] = []
    const path = device ? '/client/devices/desk' : '/client/me'
    let user = '', saved = 'Original'
    const frames = () => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    try {
      await rewriteState(p, s => {
        user = s.me.id
        Object.assign(s.users.find(u => u.id === user)!, { global_name: device ? 'Reader' : saved })
        return { ...s, device: { id: 'desk', name: device ? saved : 'Desktop' } }
      })
      await p.route(/\/client\/(?:devices\/[^/]+|me)$/, async route => {
        const req = route.request()
        if (req.method() !== 'PATCH') return route.fallback()
        writes.push([new URL(req.url()).pathname, req.postDataJSON()])
        await held.promise
        if (result !== 'accepted') return route.fulfill({ status: 403, json: { error: 'First refused' } })
        saved = 'First'
        const item = { id: 'desk', name: saved, current: true, online: true, push: false, created_at: 100, last_seen_at: 100 }
        return route.fulfill({ json: device ? { devices: [item] } : { user: { id: user, global_name: saved } } })
      })
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
      await field.fill('First')
      await field.press('Enter')
      await expect.poll(() => writes.length).toBe(1)
      const finish = async () => {
        const response = p.waitForResponse(r => r.request().method() === 'PATCH')
        held.resolve()
        await (await response).finished()
        // His own name stands on his card, the device's at the foot of the list of channels.
        if (result === 'accepted') await p.locator(device ? '.user-panel-me small' : '.settings-profile-name', { hasText: 'First' }).waitFor()
        await frames()
      }
      if (result === 'edit after refusal') {
        await finish()
        await alert.waitFor()
      }
      // Even typing back to the same trimmed value is a newer edit.
      const next = result === 'accepted' ? ' First ' : 'Second'
      await field.fill(next)
      await field.evaluate(el => (el as HTMLInputElement).setSelectionRange(1, 4))
      if (result !== 'edit after refusal') await finish()
      await frames()
      expect(await field.inputValue()).toBe(next)
      expect(await field.evaluate(el => [el === document.activeElement, (el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd])).toEqual([true, 1, 4])
      expect(await alert.count()).toBe(0)
      expect(await row.getByRole('status').innerText()).toBe('')
      if (result !== 'accepted') expect(await row.getByRole('button', { name: 'Save' }).count()).toBe(1)
      expect(writes).toEqual([[path, device ? { name: 'First' } : { global_name: 'First' }]])
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
