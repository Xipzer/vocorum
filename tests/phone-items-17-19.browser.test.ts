// On his iPhone (9 Dec): the Overview opened by itself each time the app started with a session
// waiting on him, and his own profile sheet stood off the screen's foot and sides. A start goes
// where it is sent, as Discord's; a sheet is placed on the screen whatever it was opened from.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { engine, MODES, ready, safeArea, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold, waiting: string

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Waits on him' })
  waiting = t.id
  await t.send('Started.\n-# *kimaki ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5-5*')
  await t.send('**Question:** Should the docs move too?')
  await f.hub.sessions.recompute(t.id)
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const [mode, app] of MODES) {
  test.skipIf(!ready)(`phone as ${mode}: a cold start shows the list and the first selected thread stays open`, async () => {
    for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
      const p = await f.page('phone', { theme }, app)
      try {
        await p.emulateMedia({ reducedMotion: 'no-preference' })
        await f.go(p, '')
        const list = p.locator('.sidebar.open')
        const row = list.locator(`[data-nav="${waiting}"]`)
        await row.waitFor()
        // Leave a cold start alone through the first session refresh as well.
        await p.waitForTimeout(1500)
        expect(await p.evaluate(() => location.hash)).toBe('')
        expect(await p.locator('.overview').count()).toBe(0)
        await row.tap()
        const message = p.locator('.chat-history .message', { hasText: 'Should the docs move too?' })
        await message.waitFor()
        // The reported failure returned to the list about a second after opening.
        await p.waitForTimeout(1500)
        expect(await p.evaluate(() => location.hash)).toBe(`#/c/${waiting}`)
        expect(await p.locator('.overview, .sidebar.open').count()).toBe(0)
        expect(await p.locator('.chat-header:visible').count()).toBe(1)
        expect(await message.evaluate(el => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        })).toBe(true)
        if (stage) await p.screenshot({ path: `${shots}/${stage}-cold-${app.ios ? 'app' : 'browser'}-${theme}.png` })
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await row.waitFor()
      } finally { await p.context().close() }
    }
  }, 60_000)

  test.skipIf(!ready)(`phone as ${mode}: the profile sheet reaches the foot and its controls clear the home indicator`, async () => {
    for (const theme of stage ? ['vocorum', 'dark'] : ['vocorum']) {
      const p = await f.page('phone', { theme }, app)
      try {
        const bottom = engine === 'chromium' ? 34 : 0
        if (bottom) await safeArea(p, { top: 47, bottom })
        await f.go(p, `#/c/${f.demo.kimaki.id}`)
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await p.locator('.sidebar.open').waitFor()
        await p.locator('.user-panel-me').tap()
        const sheet = p.locator('.self-sheet')
        await sheet.waitFor()
        await sheet.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
        if (stage) await p.screenshot({ path: `${shots}/${stage}-profile-${app.ios ? 'app' : 'browser'}-${theme}.png` })
        const r = (await sheet.boundingBox())!
        expect([r.x, Math.round(r.x + r.width), Math.round(r.y + r.height)]).toEqual([0, 390, 844])
        const settings = sheet.locator('.profile-dock button')
        // The dock's foot where Discord's is: 24 above the edge with a home bar (10 into its 34), else 16 (PROF-003).
        const dock = (await sheet.locator('.profile-dock').boundingBox())!
        expect(Math.round(844 - (dock.y + dock.height))).toBe(Math.max(16, bottom - 10))
      await settings.tap()
      await p.locator('.settings-phone-list').waitFor()
      expect(await sheet.evaluate(el => !!el.closest('[inert], [aria-hidden="true"]'))).toBe(true)
      await p.keyboard.press('Escape')
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      expect(await settings.evaluate(el => {
        const r = el.getBoundingClientRect()
        return !el.closest('[inert], [aria-hidden="true"]') && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })).toBe(true)
      } finally { await p.context().close() }
    }
  }, 60_000)
}
