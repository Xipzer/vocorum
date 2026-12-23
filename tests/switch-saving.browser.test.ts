// A switch while the hub saves what he chose: it goes where he put it at once, keeps its look and the keyboard, takes no
// second press, and is quieted only when the answer takes long. Its neighbours that wait with it keep theirs too.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const look = (e: Element) => ({ on: e.getAttribute('aria-checked'), quiet: Number(getComputedStyle(e).opacity) < 1, focus: document.activeElement === e })

test.skipIf(!ready)('Automatic updates: the pressed switch moves at once, none of the group goes to half strength', async () => {
  const p = await f.page('desktop')
  const answers: Array<() => void> = []
  let mode = 'auto', writes = 0
  const hub = () => ({ mode, checked: { supported: true, current: { commit: 'a'.repeat(40), date: '2026-12-01T10:00:00Z', title: 'Notes', notes: [] }, checked_at: Date.now(), available: [], blocked: null }, run: null, whileBusy: true, kept_until: null })
  try {
    await p.route('**/client/hub/update**', async (r) => {
      if (r.request().method() === 'GET') return r.fulfill({ json: hub() })
      writes++
      await new Promise<void>((ok) => answers.push(ok))
      if (mode === 'refused') { mode = 'notify'; return r.fulfill({ status: 409, json: { error: 'Not saved' } }) }
      mode = (r.request().postDataJSON() as { mode?: string }).mode ?? mode
      await r.fulfill({ json: hub() })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Updates$/ }).click()
    await p.locator('.update-auto summary').click()
    const main = p.getByRole('switch', { name: 'Update the hub automatically' }), beside = p.getByRole('switch', { name: /^Wait until no agent/ })
    await main.waitFor()
    await main.focus()
    await main.press('Space')
    await expect.poll(() => writes).toBe(1)
    expect(await main.evaluate(look)).toEqual({ on: 'false', quiet: false, focus: true })
    expect(await beside.evaluate(look)).toEqual({ on: 'false', quiet: false, focus: false })
    // Neither takes a press meanwhile.
    await main.press('Space')
    await beside.evaluate((e) => (e as HTMLElement).click())
    expect(writes).toBe(1)
    // An answer that takes long: both say so.
    await expect.poll(async () => [(await main.evaluate(look)).quiet, (await beside.evaluate(look)).quiet]).toEqual([true, true])
    answers.shift()!()
    await expect.poll(() => main.evaluate(look)).toEqual({ on: 'false', quiet: false, focus: true })
    // Refused: it goes back, with why.
    mode = 'refused'
    await main.press('Space')
    await expect.poll(() => answers.length).toBe(1)
    expect(await main.getAttribute('aria-checked')).toBe('true')
    answers.shift()!()
    await p.locator('.update-auto .error-note').waitFor()
    expect(await main.getAttribute('aria-checked')).toBe('false')
  } finally { for (const a of answers) a(); await p.context().close() }
}, 60_000)
