// A Settings row reads as one line: what it says and its switch share a middle, with a note under it or without.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a switch stands level with its row's words: ${size}`, async () => {
  const p = await f.page(size, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (size === 'phone') {
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
    } else await p.getByRole('button', { name: 'Open settings' }).first().click()
    await p.locator('.settings-nav-item, .settings-phone-row', { hasText: /^Voice & Video$/ }).first().click()
    await p.getByRole('switch', { name: 'Mute microphone' }).waitFor()
    const off = await p.locator('.settings-item:has(.settings-switch)').evaluateAll((rows) => rows.map((row) => {
      const middle = (el: Element) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 }
      return Math.abs(middle(row.querySelector('.settings-item-text')!) - middle(row.querySelector('.settings-switch')!))
    }))
    expect(off.length).toBeGreaterThan(1)
    for (const d of off) expect(d).toBeLessThanOrEqual(0.5)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)("Secrets says in words what each machine's switch gives", async () => {
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Secrets$/ }).tap()
    await p.getByRole('button', { name: 'Add a secret' }).tap()
    const rows = p.locator('.settings-behind .settings-item')
    await rows.first().waitFor()
    const said = await rows.evaluateAll((all) => all.map((row) => [row.querySelector('.settings-label')!.textContent, row.querySelector('[role="switch"]')!.getAttribute('aria-label')]))
    expect(said.length).toBeGreaterThan(0)
    for (const [machine, name] of said) expect(name).toBe(`Agents on ${machine} may use it`)
  } finally { await p.context().close() }
}, 60_000)
