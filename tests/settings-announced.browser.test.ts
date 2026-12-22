// What a screen reader is told in Settings, read from the browser's own accessibility answers: a
// control's words with the control, "Saved" as it comes, a refusal, a form's error, a theme's name.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const settings = async (page: string, accept = true) => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  await p.route('**/client/me', (r) => (r.request().method() !== 'PATCH' || accept ? r.continue() : r.fulfill({ status: 403, json: { error: 'Edit refused' } })))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Open settings' }).first().click()
  await p.locator('.settings-nav-item', { hasText: new RegExp(`^${page}$`) }).click()
  await p.locator('h2:visible').filter({ hasText: page }).first().waitFor()
  return p
}

test.skipIf(!behaviour)('every switch, slider and choice with a note is described by it', async () => {
  for (const page of ['Privacy', 'Accessibility', 'Appearance', 'Notifications', 'Advanced', 'Voice & Video']) {
    const p = await settings(page)
    try {
      const silent = await p.locator('.settings-item').evaluateAll((items) => items.flatMap((item) => {
        const note = item.querySelector('.settings-item-note'), control = item.querySelector('[role=switch], [role=radiogroup], input[type=range]')
        if (!note || !control) return []
        const told = (control.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
        return told.includes(note.textContent!) ? [] : [control.getAttribute('aria-label')]
      }))
      expect(silent, page).toEqual([])
    } finally {
      await p.context().close()
    }
  }
}, 90_000)

test.skipIf(!behaviour)('Saved is said in a status that was there before it; a refusal is an alert', async () => {
  for (const accept of [true, false]) {
    const p = await settings('My Account', accept)
    try {
      const name = p.getByRole('textbox', { name: 'Display name' })
      const field = p.locator('.settings-field').filter({ has: name })
      await field.getByRole('status').evaluate((el) => { (window as unknown as { said: Element }).said = el })
      await name.fill(accept ? 'Another name' : 'A third name')
      await field.getByRole('button', { name: 'Save' }).click()
      if (accept) {
        await expect.poll(() => p.evaluate(() => (window as unknown as { said: Element }).said.isConnected && (window as unknown as { said: Element }).said.textContent)).toMatch(/\S/)
        expect(await field.getByRole('alert').count()).toBe(0)
      } else {
        await field.getByRole('alert').filter({ hasText: 'Edit refused' }).waitFor()
        expect(await field.getByRole('status').textContent()).toBe('')
      }
    } finally {
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }
}, 60_000)

test.skipIf(!behaviour)("a theme's name shows when the keyboard is on its square, as under the pointer", async () => {
  const p = await settings('Appearance')
  try {
    const group = p.getByRole('radiogroup', { name: 'Theme', exact: true })
    await group.getByRole('radio', { checked: true }).focus()
    await p.keyboard.press('ArrowRight')
    const on = await p.evaluate(() => document.activeElement!.getAttribute('aria-label'))
    expect(on).toBeTruthy()
    await expect.poll(() => p.getByRole('tooltip').textContent()).toBe(on)
    const other = group.locator('label').first()
    await other.hover()
    await expect.poll(() => p.getByRole('tooltip').textContent()).toBe(await other.locator('input').getAttribute('aria-label'))
  } finally {
    await p.context().close()
  }
}, 60_000)

// A form's error comes after a press, away from where the focus is: it has to say itself.
test("no form shows an error without saying it", () => {
  const dir = path.resolve(import.meta.dirname, '../web/src')
  const silent = fs.readdirSync(dir).filter((f) => f.endsWith('.tsx')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/<div className="error"(?! role="alert")/g)].map(() => f))
  expect(silent).toEqual([])
})
