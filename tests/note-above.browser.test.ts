// What was known stands there again, and the hub gives no new answer: the note that says so comes above it in one glide,
// stays while it is asked again, and goes in one glide. It came and went at each try, and moved the whole page each time.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { await f?.stop() })

type Way = { url: RegExp; json: (r: Route) => unknown; /** What stands above it, still. */ above?: (p: Page) => Promise<unknown>; hash: () => string; open: (p: Page) => Promise<unknown>; close: (p: Page) => Promise<unknown>; row: string }
const onPhone = (p: Page) => p.locator('.settings-layer.phone').count()
const back = (p: Page) => p.getByRole('button', { name: 'Back' }).last().click()
const page = (p: Page, name: string) => p.locator('.settings-nav-item, .settings-phone-row').filter({ hasText: name }).first().click()
const header = (p: Page) => p.locator('.chat-header')
const settingsAt = (name: string): Pick<Way, 'open' | 'close'> => ({
  open: async (p) => { if (!(await p.locator('.settings-layer').count())) { await p.evaluate(() => { location.hash = '#/settings/backup' }); await p.locator('.settings-layer .settings-content .settings-group').first().waitFor(); if (await onPhone(p)) await back(p) } await page(p, name) },
  close: async (p) => ((await onPhone(p)) ? back(p) : page(p, 'Backup')),
})
const PLACES: Record<string, Way> = {
  'the backup': {
    url: /\/client\/backup(\?|$)/, json: () => ({ choice: 'off', running: false, looking: true, found: [] }), hash: () => `#/c/${f.demo.website.id}`,
    open: (p) => p.evaluate(() => { location.hash = '#/settings/backup' }), close: (p) => p.evaluate(() => history.back()), row: '.settings-layer .settings-item',
  },
  // On a phone the note stood over the groups, in none of them.
  'his devices': { url: /\/client\/devices(\?|$)/, json: () => null, hash: () => `#/c/${f.demo.website.id}`, ...settingsAt('Devices'), row: '.settings-layer .settings-device' },
  'his devices in Updates': {
    url: /\/client\/devices(\?|$)/, json: () => ({ devices: ['Attic', 'Kitchen iPad'].map((name) => ({ id: name, name, kind: 'app', current: false, online: false, push: true, created_at: 0, last_seen_at: Date.now() })) }), hash: () => `#/c/${f.demo.website.id}`,
    above: (p) => p.route('**/client/hub/update', (r) => r.fulfill({ json: { supported: true, mode: 'notify', checked: null, checked_at: Date.now(), current: null, available: [], blocked: null, run: null } })),
    ...settingsAt('Updates'), row: '.updates-page .device-sign',
  },
  'linked sessions': {
    url: /\/client\/channels\/\d+\/links/, json: () => ({ links: [{ id: f.demo.thread.id, name: 'Harbour lights', count: 3, last: new Date().toISOString() }] }), hash: () => `#/c/${f.demo.website.id}`,
    open: async (p) => { await header(p).getByRole('button', { name: 'More', exact: true }).click(); await p.getByRole('menuitem', { name: /^Linked sessions/i }).click() },
    close: (p) => p.locator('.side-panel').getByRole('button', { name: 'Close' }).click(), row: '.link-item',
  },
  'mentions of one chat': {
    url: /\/client\/inbox\?channel_id/, json: () => null, hash: () => `#/c/${f.demo.website.id}`,
    open: async (p) => { await header(p).getByRole('button', { name: 'Notification Settings', exact: true }).click(); await p.getByRole('menuitem', { name: 'Mentions in this chat' }).click() },
    close: (p) => p.locator('.side-panel').getByRole('button', { name: 'Close' }).click(), row: '.mention-row',
  },
  // One tab, drawn in two ways: as cards nothing was said, and as lines it was the red pill of what somebody did that failed.
  'mentions, as cards': {
    url: /\/client\/inbox(\?|$)/, json: () => null, hash: () => `#/c/${f.demo.website.id}`,
    open: async (p) => { await p.locator('.inbox-button').click(); await p.locator('.inbox-panel').getByRole('tab', { name: 'Mentions' }).click() },
    close: (p) => p.keyboard.press('Escape'), row: '.inbox-panel .cm-group',
  },
  'mentions, as lines': {
    url: /\/client\/inbox(\?|$)/, json: () => null, hash: () => `#/c/${f.demo.website.id}`,
    open: async (p) => { await p.locator('.inbox-button').click(); await p.locator('.inbox-panel').getByRole('tab', { name: 'Mentions' }).click(); await p.getByRole('button', { name: 'Group mentions' }).click() },
    close: (p) => p.keyboard.press('Escape'), row: '.mentions-page :is(.cm-row, .mention-row)',
  },
}

for (const [name, at] of Object.entries(PLACES)) for (const size of /^(the backup|his devices.*)$/.test(name) ? ['desktop', 'phone'] as const : ['desktop'] as const) test.skipIf(!behaviour)(`${name}, ${size}: a note above what is known comes, stays and goes with no leap`, async () => {
  if (name.startsWith('mentions')) await f.demo.website.send(`<@${f.hub.options.config.ownerUserId}> Look at the harbour lights, please: ${name}?`)
  const p = await f.page(size)
  try {
    let down = false
    await p.route(at.url, (r) => (down ? r.fulfill({ status: 500, json: { error: 'x' } }) : at.json(r) ? r.fulfill({ json: at.json(r) }) : r.continue()))
    await at.above?.(p)
    await f.go(p, at.hash())
    await at.open(p)
    const row = p.locator(at.row).first(), note = p.locator('.not-loaded.line')
    await row.waitFor()
    await at.close(p)
    await row.waitFor({ state: 'detached' })
    down = true
    // Late enough that the page has come before its answer.
    await p.route(at.url, async (r) => { await new Promise((done) => setTimeout(done, 900)); await r.fallback() })
    await at.open(p)
    await row.waitFor()
    await p.waitForTimeout(500)
    await watchLeaps(p)
    await p.evaluate(() => {
      const w = window as unknown as { goes: number }
      w.goes = 0
      new MutationObserver((all) => { for (const m of all) for (const gone of m.removedNodes) if (gone instanceof Element && (gone.matches('.not-loaded') || gone.querySelector('.not-loaded'))) w.goes++ }).observe(document.body, { childList: true, subtree: true })
    })
    await note.waitFor()
    // Three tries of a page that asks every two seconds.
    await p.waitForTimeout(name === 'the backup' ? 7000 : 700)
    expect(await p.evaluate(() => (window as unknown as { goes: number }).goes)).toBe(0)
    expect(await p.locator('.error-pill').count(), 'nothing he did failed').toBe(0)
    // A try he asks for is under way until its answer, which takes longer here than a press is lit at the least.
    if (!name.startsWith('mentions')) {
      await note.getByRole('button', { name: 'Retry' }).click()
      await p.waitForTimeout(650)
      expect(await note.locator('.send-mark.pending').count()).toBe(1)
      await p.waitForTimeout(900)
    }
    down = false
    if (name !== 'the backup') await note.getByRole('button', { name: 'Retry' }).click()
    await note.waitFor({ state: 'detached' })
    await p.waitForTimeout(700)
    expect((await leaps(p)).found.filter((l) => !/send-mark|waits/.test(l.what))).toEqual([])
  } finally { await p.context().close() }
}, 90_000)
