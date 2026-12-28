// The app opened with the hub out of reach (R154): every surface shows what was held last, or the outlines of what comes
// as the hub is back, under the one notice that says so. None says "nothing here" of what it could not read, and none waits
// without that notice.
// LOOK=<folder> keeps a picture of each.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready && behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 }, ipad: { width: 1180, height: 820 } } as const
type Kind = keyof typeof SIZES

function surfaces(p: Page, kind: Kind): Record<string, () => Promise<void>> {
  const touch = kind !== 'desktop'
  const press = async (at: ReturnType<Page['locator']>) => { const one = at.filter({ visible: true }).first(); await (touch ? one.tap() : one.click()) }
  const button = (name: RegExp | string, within = 'body') => p.locator(within).getByRole('button', { name })
  const list = async () => { if (kind === 'phone') { await press(p.locator('.chat-header .menu')); await p.waitForTimeout(500) } }
  const tab = async (name: RegExp) => { await p.waitForTimeout(400); await press(p.getByRole('tab', { name })) }
  const foot = (name: RegExp) => async () => { await list(); await press(button(name)) }
  const settings = (name: string) => async () => {
    await list()
    if (touch) { await press(p.locator('.user-panel-me')); await p.waitForTimeout(500); await press(p.locator('.sheet-layer').getByRole('button', { name: /^Settings/ })) } else await press(button('Open settings'))
    await p.waitForTimeout(700)
    await press(p.locator('.settings, [role=dialog]').getByRole('button', { name, exact: true }))
  }
  const info = (name: RegExp) => async () => { await press(p.locator('.chat-header .chat-title')); await tab(name) }
  return {
    inbox: foot(/^Inbox/),
    scheduled: async () => { await foot(/^Agents/)(); await tab(/^Scheduled/) },
    services: async () => { await foot(/^Machines/)(); await tab(/^Services/) },
    usage: async () => { await foot(/^Machines/)(); await tab(/^Usage/) },
    stats: async () => { await foot(/^Machines/)(); await tab(/^Stats/) },
    logs: async () => { await foot(/^Machines/)(); await tab(/^Logs/) },
    ...Object.fromEntries(['Today', 'Running', 'Waiting', 'Failed'].map((n) => [`agents ${n}`, async () => { await foot(/^Agents/)(); await tab(new RegExp(`^${n}`)) }])),
    updates: settings('Updates'), devices: settings('Devices'), health: settings('Setup and health'), secrets: settings('Secrets'),
    ...(touch ? { members: info(/^Members/), media: info(/^Media/), pins: info(/^Pins/), links: info(/^Links/), files: info(/^Files/), threads: info(/^Threads/) } : {
      members: () => press(button('Members', '.chat-header')), pins: () => press(button('Pinned Messages', '.chat-header')),
      threads: () => press(button('Threads', '.chat-header')), workspace: () => press(button('Workspace', '.chat-header')),
    }),
  }
}

for (const kind of Object.keys(SIZES) as Kind[]) test.skipIf(!behaviour)(`${kind}: opened without the hub, each surface waits for it under the one notice, and none says it is empty`, async () => {
  const p = await f.page(SIZES[kind], { theme: 'dark' }, { touch: kind !== 'desktop' })
  let away = false
  await p.routeWebSocket('**/client/events', (client) => { if (away) void client.close(); else client.connectToServer() })
  await f.go(p, `#/c/${f.demo.website.id}`)
  // Its last entry stands once all of it is written.
  await expect.poll(() => p.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'vocorum-start') && new Promise((done) => {
    const open = indexedDB.open('vocorum-start')
    open.onsuccess = () => {
      const last = open.result.transaction('start').objectStore('start').getKey('last')
      last.onsuccess = () => { open.result.close(); done(last.result !== undefined) }
    }
  })), { timeout: 30_000 }).toBe(true)
  await p.waitForTimeout(1800)
  away = true
  await p.route((u) => u.origin === f.origin && u.pathname !== '/' && !/^\/(assets|emoji|fonts)\//.test(u.pathname), (r) => r.abort())
  for (const [name, open] of Object.entries(surfaces(p, kind))) {
    await p.evaluate(() => sessionStorage.clear())
    await p.goto('about:blank')
    await p.goto(`${f.origin}/#/c/${f.demo.website.id}`)
    await p.locator('.composer textarea').first().waitFor()
    await p.waitForTimeout(400)
    await open()
    await p.waitForTimeout(1200)
    // It stands on what it kept at once; that the hub is away is said from two seconds on.
    await p.waitForFunction(() => performance.now() > 2500)
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/${kind}-${name}.png` })
    const seen = await p.evaluate(() => {
      const shown = (at: string) => [...document.querySelectorAll<HTMLElement>(at)].filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0)
      return { away: shown('.offline-notice').length > 0, waits: shown('.outlines, .loading-mark, .history-skeleton, .to-come').map((e) => e.getAttribute('aria-label')), empty: shown('.empty:not(.not-loaded) b, .member-empty').map((e) => e.innerText), notes: shown('.error-note, .not-loaded').filter((e) => !e.closest('.history-edge') /* the chat behind it */).map((e) => e.innerText.replace(/\s+/g, ' ')) }
    })
    if (seen.waits.length) expect.soft(seen.away, `${kind} ${name} waits, and nothing says for what`).toBe(true)
    if (seen.notes.length || seen.waits.length) expect.soft(seen.empty, `${kind} ${name} says it is empty beside what is missing`).toEqual([])
    // The agents may have been kept by then: what waits for him stands there in place of the outlines.
    if (name === 'inbox') expect.soft([seen.waits.length > 0 || await p.getByText('Which strategy should I use for the migration?').filter({ visible: true }).count() > 0, seen.notes.length], `${kind}: outlines or what was kept, notes`).toEqual([true, 0])
    if (name !== 'inbox') expect.soft(seen.waits, `${kind} ${name} waits as the Inbox does`).not.toContain('Loading inbox')
    expect.soft(seen.notes.filter((n) => /(reach|connect to) the hub/i.test(n)), `${kind} ${name} says again what the bar above says`).toEqual([])
    if (name === 'logs') expect.soft(await p.getByText('No machine logs available').count(), 'not known: it could not be read').toBe(0)
    if (name === 'updates') expect.soft(await p.getByText('Update unsuccessful').count(), 'no update was tried').toBe(0)
  }
  await p.context().close()
}, 240_000)
