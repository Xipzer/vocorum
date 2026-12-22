// batch510 N1, N2, N3 and N6. On an iPad a panel is a whole page, a form sheet or a popover over the
// app (ipad-forms holds where each is drawn). A form sheet and a popover are each a dialog to a keyboard
// and a screen reader as to a finger; a whole page is no dialog (as a phone's page) but holds what is
// under it all the same: it has the dialog role and a name, the app behind takes no focus, focus comes in and
// Tab stays in, and it keeps a named way out where no X is drawn. Escape, the named way out and a tap
// outside all give focus back to what opened it, and Back closes it alone, on the same page. A panel
// opened while its button was off the screen hangs from that button once it is there.
// Synthetic channels on a test hub; the iPad opened as the app, Discord Dark, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('Line of the deploy')
  await f.hub.events.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const IPAD = { width: 1376, height: 1032 }
const tap = (p: Page, sel: string) => p.locator(sel).filter({ visible: true }).first().tap()
type Surface = { name: string; host: string; from: string; open: (p: Page) => Promise<void>; page?: boolean }
const SURFACES: Surface[] = [
  { name: "a channel's page (a whole page)", host: '.side-panel.channel-panel', from: '.chat-header .chat-title', open: p => tap(p, '.chat-header .chat-title'), page: true },
  { name: 'Search (a whole page)', host: '.side-panel.search-panel', from: '.chat-header [aria-label="Search messages"]', open: p => tap(p, '.chat-header [aria-label="Search messages"]'), page: true },
  { name: 'Notifications (a whole page)', host: '.side-panel.inbox-panel', from: '.user-panel > .inbox-button', open: p => tap(p, '.user-panel > .inbox-button'), page: true },
  { name: 'Agents (a popover)', host: '.side-panel.agents-panel', from: '.user-panel > .agents-button', open: p => tap(p, '.user-panel > .agents-button') },
]

// What a keyboard or a screen reader meets.
const met = (p: Page, host: string, from: string) => p.evaluate(([host, from]) => {
  const el = [...document.querySelectorAll<HTMLElement>(host!)].find(e => e.getBoundingClientRect().width > 0)
  const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].find(e => e.getBoundingClientRect().width > 0)
  const active = document.activeElement
  return {
    open: Boolean(el),
    role: el?.getAttribute('role') ?? null,
    modal: el?.getAttribute('aria-modal') ?? null,
    named: Boolean(el?.getAttribute('aria-label')),
    behind: Boolean(shown('.app > .chat')?.closest('[inert], [aria-hidden="true"]')) && Boolean(shown('.sidebar')?.closest('[inert], [aria-hidden="true"]')),
    itself: Boolean(el?.closest('[inert]')),
    inside: Boolean(el && active && el.contains(active)),
    opener: Boolean(active && active === shown(from!)),
    drawnX: el ? [...el.querySelectorAll<HTMLElement>('.sheet-dismiss[data-mode=modal]')].filter(b => b.getBoundingClientRect().width > 0).length : 0,
  }
}, [host, from] as const)

async function page(at = f.demo.website.id) {
  const p = await f.page(IPAD, { theme: 'dark' }, { touch: true, ios: true })
  await f.go(p, `#/c/${at}`)
  await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(400)
  return p
}
const opened = async (p: Page, s: Surface) => {
  await s.open(p)
  await p.locator(s.host).filter({ visible: true }).first().waitFor()
  await p.waitForTimeout(500)
}
const gone = (p: Page, s: Surface) => expect.poll(() => p.locator(s.host).filter({ visible: true }).count(), { timeout: 5000 }).toBe(0)

for (const s of SURFACES) {
  test.skipIf(!ready)(`an iPad: ${s.name} is ${s.page ? 'a page' : 'a dialog'}: named, the app behind held, focus and Tab inside, a named way out`, async () => {
    const p = await page()
    try {
      await opened(p, s)
      expect(await met(p, s.host, s.from)).toMatchObject({ ...(s.page ? { role: 'complementary', modal: null } : { role: 'dialog', modal: 'true' }), named: true, behind: true, itself: false, inside: true, drawnX: 0 })
      // Tab never walks out into the app behind.
      for (let i = 0; i < 25; i++) {
        await p.keyboard.press('Tab')
        expect((await met(p, s.host, s.from)).inside, `Tab ${i + 1}`).toBe(true)
      }
      // The way out has a name, and leaving by it gives focus back to what opened the panel.
      const out = p.locator(s.host).filter({ visible: true }).first().getByRole('button', { name: /^Close/ })
      expect(await out.count()).toBe(1)
      await out.focus()
      await p.keyboard.press('Enter')
      await gone(p, s)
      expect(await met(p, s.host, s.from)).toMatchObject({ open: false, opener: true })
      expect(await p.locator('.app > .chat').filter({ visible: true }).first().evaluate(el => Boolean(el.closest('[inert], [aria-hidden="true"]')))).toBe(false)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`an iPad: Escape from ${s.name} gives focus back to what opened it, and Back closes it alone`, async () => {
    const p = await page()
    try {
      await opened(p, s)
      await p.keyboard.press('Escape')
      await gone(p, s)
      expect(await met(p, s.host, s.from)).toMatchObject({ open: false, opener: true })
      // Back: the panel goes, the page stays.
      await opened(p, s)
      const here = await p.evaluate(() => location.hash)
      await p.goBack()
      await gone(p, s)
      await p.waitForTimeout(400)
      expect(await p.evaluate(() => location.hash)).toBe(here)
      expect((await met(p, s.host, s.from)).opener).toBe(true)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('an iPad: Notifications opened while its button is folded away is the whole page, as with its button there', async () => {
  const p = await page()
  try {
    const fold = (on: boolean) => p.evaluate((on) => {
      for (const key of ['sideCollapsed', 'railCollapsed'] as const) {
        if (on) document.documentElement.dataset[key] = 'true'
        else delete document.documentElement.dataset[key]
      }
    }, on)
    await fold(true)
    await expect.poll(() => p.locator('.user-panel > .inbox-button').filter({ visible: true }).count()).toBe(0)
    await p.evaluate(() => { location.hash = '#/inbox' })
    const inbox = p.locator('.side-panel.inbox-panel').filter({ visible: true }).first()
    await inbox.waitFor()
    await expect.poll(() => inbox.evaluate(el => [el.classList.contains('whole-page'), el.classList.contains('popout')])).toEqual([true, false])
    await fold(false)
    await p.waitForTimeout(400)
    expect(await inbox.evaluate(el => [el.classList.contains('whole-page'), el.classList.contains('popout')])).toEqual([true, false])
  } finally { await p.context().close() }
}, 60_000)
