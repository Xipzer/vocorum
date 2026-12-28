// What is said about a row he put away (Dismissed, Undo) in a panel, a sheet or a page: whole, on room of its own at the
// foot, in one look. In the Inbox it was a bare line under the tabs, at the very edge.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, type Fold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'
import { seedVoiceRoom } from './voice-room-seed.ts'
import { allOfIt } from './thread-menu.ts'
import { inTurn } from './helpers.ts'

const check = test.skipIf(!ready)
let f: Fold, room = ''
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  room = (await seedVoiceRoom(f.hub, f.demo)).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const NOW = new Date().toISOString()
const sessions = Array.from({ length: 14 }, (_, i) => ({ id: `12345678901234567${String(i).padStart(2, '0')}`, title: `Check ${i + 1} of the nightly run`, machine: 'Studio', state: 'failed', since: NOW, error: 'The lantern test did not answer.' }))
/** Whole: inside its panel and the window with air at each side, nothing over it, no word cut, and no row under it. */
const whole = (bar: Locator, panel: string) => bar.evaluate((el, panel) => {
  const r = el.getBoundingClientRect(), p = el.closest(panel)!.getBoundingClientRect(), words = el.querySelector('span')!
  const w = words.getBoundingClientRect(), on = (x: number, y: number) => el.contains(document.elementFromPoint(x, y))
  const row = [...el.closest(panel)!.querySelectorAll('.panel-body')].at(-1)!.getBoundingClientRect()
  return {
    air: Math.min(r.left - p.left, p.right - r.right, r.top - p.top, p.bottom - r.bottom, w.left - r.left) >= 8,
    inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    onTop: on(r.left + 4, r.top + r.height / 2) && on(r.right - 4, r.top + r.height / 2) && on(r.left + r.width / 2, r.top + 4) && on(r.left + r.width / 2, r.bottom - 4),
    uncut: words.scrollWidth <= words.clientWidth && w.top >= r.top && w.bottom <= r.bottom,
    clear: row.bottom <= r.top,
  }
}, panel)
const WHOLE = { air: true, inWindow: true, onTop: true, uncut: true, clear: true }

const SIZES = [['a computer', { width: 1440, height: 900 }, false], ['a small window', { width: 800, height: 620 }, false], ['a narrow window', { width: 480, height: 800 }, false], ['an iPad', { width: 1180, height: 820 }, true], ['an iPad on its end', { width: 820, height: 1180 }, true], ['a phone', { width: 390, height: 844 }, true]] as const
const open = async (size: { width: number; height: number }, touch: boolean, button: string, rows = sessions) => {
  const p: Page = await f.page(size, process.env['FOLD_LIGHT'] ? { theme: 'light' } : {}, touch ? { touch: true, ios: true } : {})
  await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 0, waiting: 0, failed: rows.length }], sessions: rows } }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const press = (l: Locator) => (touch ? l.tap() : l.click())
  if (size.width < 768) await press(p.getByRole('button', { name: 'Channels' }).first())
  await press(p.locator(button).filter({ visible: true }).first())
  return { p, press }
}
const INBOX = SIZES.flatMap(([name, size, touch]) => [sessions, sessions.slice(0, 2)].map((rows) => ({ name, size, touch, rows })))
for (const { name, size, touch, rows } of inTurn(INBOX, 4)) check(`the Inbox, ${rows.length} alerts, ${name}: dismissed is said whole at its foot, and Undo brings the alert back`, async () => {
  const { p, press } = await open(size, touch, '.inbox-button', rows)
  const panel = p.locator('.inbox-panel'), row = panel.locator('.need-card, .notif', { hasText: 'Check 2 of' })
  await row.first().waitFor()
  await p.waitForTimeout(400)
  if (await row.locator('.ov-dismiss').filter({ visible: true }).count()) await press(row.locator('.ov-dismiss').first())
  else {
    await holdRow(row.first().locator('.hold-row[data-hold]').or(row.first().locator('xpath=self::*[@data-hold]')).first())
    await press(p.locator('.sheet-layer .sheet-item').filter({ hasText: /Dismiss|Remove/ }).first())
  }
  const bar = panel.locator('.cm-toast, .inbox-feedback')
  await bar.waitFor()
  await p.waitForTimeout(500)
  await still(p, `inbox-${name.replaceAll(' ', '-')}-${rows.length}`)
  expect((await bar.innerText()).trim()).toMatch(/^(Alert dismissed|Notification removed)\s*Undo$/)
  if (behaviour) expect(await whole(bar, '.inbox-panel')).toEqual(WHOLE)
  await press(bar.getByRole('button', { name: 'Undo' }))
  await row.first().waitFor()
  await bar.waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)

for (const [name, size, touch] of inTurn(SIZES, 2)) check(`Agents, ${name}: the same`, async () => {
  const { p, press } = await open(size, touch, '.agents-button')
  const panel = p.locator('.agents-panel')
  await press(panel.getByRole('tab', { name: /^Failed/ }))
  const row = panel.locator(':is(.ov-item, .run-row)', { hasText: 'Check 2 of' })
  await row.waitFor()
  if (!touch) await row.hover()
  await press(touch ? row.locator('[data-action="dismiss"]').first() : row.getByRole('button', { name: 'Dismiss' }))
  const bar = panel.locator('.cm-toast, .ov-feedback')
  await bar.waitFor()
  await p.waitForTimeout(500)
  await still(p, `agents-${name.replaceAll(' ', '-')}`)
  expect((await bar.innerText()).trim()).toMatch(/^Row dismissed\s*Undo$/)
  if (behaviour) expect(await whole(bar, '.agents-panel')).toEqual(WHOLE)
  await press(bar.getByRole('button', { name: 'Undo' }))
  await row.waitFor()
  await p.context().close()
}, 60_000)

// The app's own word for a moment (notices.tsx), said while he is on any page with a head of its own: a failure whose
// words are short or long, and what offers something to press.
const LONG = 'The list of favourites could not be changed just now, because the hub is being updated. It will be back in about a minute; what you chose is kept, and you can try it again then.'
type Way = (p: Page, press: (l: Locator) => Promise<void>, phone: boolean) => Promise<unknown>
const PLACES: Record<string, Way> = {
  'a chat': async () => {},
  'the Inbox': async (p, press, phone) => { if (phone) await press(p.getByRole('button', { name: 'Channels' }).first()); await press(p.locator('.inbox-button').filter({ visible: true }).first()); await p.locator('.inbox-panel').waitFor() },
  'Mentions': async (p) => { await p.evaluate(() => { location.hash = '#/inbox' }); await p.locator('.mentions-page, .inbox-panel').first().waitFor() },
  'Agents': async (p, press, phone) => { if (phone) await press(p.getByRole('button', { name: 'Channels' }).first()); await press(p.locator('.agents-button').filter({ visible: true }).first()); await p.locator('.agents-panel').waitFor() },
  'Search': async (p) => { await p.keyboard.press('Control+f'); await p.locator('.search-panel').first().waitFor() },
  'Settings': async (p, press, phone) => {
    const gear = p.getByRole('button', { name: 'Open settings' })
    if (await gear.filter({ visible: true }).count()) await press(gear.first())
    else {
      if (phone) await press(p.getByRole('button', { name: 'Channels' }).first())
      await press(p.locator('.user-panel-me').filter({ visible: true }).first())
      await press(p.locator('.profile-dock button').or(p.locator('.sheet-layer').getByRole('button', { name: /settings/i })).filter({ visible: true }).first())
    }
    await p.locator('.settings-layer').waitFor()
  },
  'the Workspace': async (p) => { await p.evaluate((id) => { location.hash = `#/c/${id}?w=` }, f.demo.thread.id); await p.waitForTimeout(800) },
  'a thread beside the chat': async (p) => { await p.locator('.thread-card', { hasText: 'Fix footer on short turns' }).filter({ visible: true }).first().click(); await p.waitForTimeout(800) },
  'a call': async (p) => { await p.evaluate((id) => { location.hash = `#/c/${id}` }, room); await p.locator('.voice-view').first().waitFor() },
  'the members': async (p, press, phone) => { if (phone || !(await p.getByRole('button', { name: 'Members', exact: true }).count())) await press(p.locator('.chat-header .chat-title').first()); else await press(p.getByRole('button', { name: 'Members', exact: true }).first()); await p.waitForTimeout(500) },
}
for (const [name, size, touch] of inTurn(SIZES, 2)) check(`the app's own word is whole over every page: ${name}`, async () => {
  const wrong: string[] = []
  for (const [place, go] of Object.entries(PLACES)) for (const text of place === 'a chat' || place === 'the Inbox' ? ['Not saved.', LONG] : [LONG]) {
    const p = await f.page(size, {}, touch ? { touch: true, ios: true } : {})
    const said = Promise.withResolvers<void>()
    await p.route('**/client/favourites/*', async (r) => { await said.promise; await r.fulfill({ status: 403, json: { error: text } }) })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size.width < 768) await p.evaluate(() => { location.hash = '#/channels' })
    await p.waitForTimeout(500)
    await p.locator('[data-thread-row][data-nav]').filter({ visible: true }).first().dispatchEvent('contextmenu', { clientX: 200, clientY: 300 })
    await allOfIt(p)
    await p.getByRole('menuitem', { name: 'Add to Favorites' }).dispatchEvent('click')
    // The menu goes by a step back, which would take the chat with it.
    await p.locator('.sheet-layer').waitFor({ state: 'detached' })
    await p.waitForTimeout(400)
    if (size.width < 768) await p.evaluate((id) => { location.hash = `#/c/${id}` }, f.demo.kimaki.id)
    await p.waitForTimeout(600)
    try {
      await go(p, (l) => (touch ? l.tap() : l.click()), size.width < 768)
      await p.waitForTimeout(500)
      said.resolve()
      const bar = p.locator('.snackbar')
      await bar.waitFor()
      await p.waitForTimeout(500)
      const now = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect(), words = el.querySelector('span')!, w = words.getBoundingClientRect(), on = (x: number, y: number) => el.contains(document.elementFromPoint(x, y))
        return [r.left >= 4 && r.top >= 0 && r.right <= innerWidth - 4 && r.bottom <= innerHeight || 'out of the window', on(r.left + 5, r.top + r.height / 2) && on(r.right - 5, r.top + r.height / 2) && on(r.left + r.width / 2, r.top + 5) && on(r.left + r.width / 2, r.bottom - 5) || 'covered', words.scrollWidth <= words.clientWidth && w.top >= r.top && w.bottom <= r.bottom && w.right <= r.right || 'cut'].filter((x) => x !== true)
      })
      if (now.length) wrong.push(`${place}, ${text === LONG ? 'long' : 'short'}: ${now.join(', ')}`)
      if (now.length && process.env['PN']) await p.screenshot({ path: `${process.env['PN']}/${name}-${place}-${text === LONG ? 'long' : 'short'}.png`.replaceAll(' ', '-') })
    } catch (e) { wrong.push(`${place}, ${text === LONG ? 'long' : 'short'}: ${String((e as Error).message).slice(0, 160)}`) }
    await p.context().close()
  }
  expect(wrong).toEqual([])
}, 240_000)
