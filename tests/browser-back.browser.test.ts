import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

// The browser's own Back (Alt and an arrow, a mouse's side button) from a chat to the one before is the move of the app's
// Back: the chat goes off to the right, and the one before stands under it. It came in from the right, as a new one does.
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

type Seen = { copies: string[] }
// The copy of the chat he leaves lies over the one before as he goes back (40), and under the one that comes in (30).
const watch = (p: Page) => p.evaluate(() => {
  const seen = ((window as unknown as Seen).copies = [] as string[])
  new MutationObserver((all) => {
    for (const el of all.flatMap((m) => [...m.addedNodes])) if (el instanceof HTMLElement && el.classList.contains('chat-ghost')) seen.push(el.style.zIndex)
  }).observe(document.body, { childList: true })
})
const copies = (p: Page) => p.evaluate(() => (window as unknown as Seen).copies.splice(0))
const at = async (p: Page, id: string) => {
  await p.waitForFunction((h) => location.hash === h, `#/c/${id}`)
  await p.waitForFunction(() => !document.querySelector('.chat-ghost') && document.documentElement.dataset['stack'] === undefined)
}
const open = async (p: Page, id: string) => {
  await p.evaluate((h) => { location.hash = h }, `#/c/${id}`)
  await at(p, id)
}

for (const [name, size, how] of [
  ['a phone', { width: 390, height: 844 }, { touch: true, ios: true }],
  ['a narrow window', { width: 600, height: 800 }, {}],
] as const) test.skipIf(!behaviour)(`${name}: the browser's Back moves as the app's own`, async () => {
  const p = await f.page(size, {}, how)
  try {
    const a = f.demo.kimaki.id, b = f.demo.website.id
    await f.go(p, `#/c/${a}`)
    await p.locator('.app > .chat .message').first().waitFor()
    await watch(p)
    await open(p, b)
    expect(await copies(p)).toEqual(['30'])
    await p.goBack()
    await at(p, a)
    expect(await copies(p)).toEqual(['40'])
    // Forward again is a chat that comes in.
    await p.goForward()
    await at(p, b)
    expect(await copies(p)).toEqual(['30'])
    // Gone back to it either way, there is nothing more behind the first chat but the list.
    await p.goBack()
    await at(p, a)
    const arrow = p.locator('.chat-header .menu').filter({ visible: true }).first()
    if ('touch' in how) await arrow.tap()
    else await arrow.click()
    await p.locator('.sidebar.open').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a swipe back the browser has shown itself is not shown a second time', async () => {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true })
  try {
    await p.addInitScript(() => addEventListener('popstate', (e) => Object.defineProperty(e, 'hasUAVisualTransition', { value: Boolean((window as unknown as { swiped?: boolean }).swiped) }), true))
    const a = f.demo.kimaki.id, b = f.demo.website.id
    await f.go(p, `#/c/${a}`)
    await p.locator('.app > .chat .message').first().waitFor()
    await watch(p)
    await open(p, b)
    await p.evaluate(() => { (window as unknown as { swiped?: boolean }).swiped = true })
    await copies(p)
    await p.goBack()
    await at(p, a)
    await p.goForward()
    await at(p, b)
    expect(await copies(p)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// What stood open as he went on, and a link to a message of the same chat, leave an entry of the chat that is no page: Back and
// Forward go over it, each its own way.
for (const [left, leave] of [
  ['a menu left open', async (p: Page) => { await p.getByRole('button', { name: 'Add to message' }).first().press('Enter'); await p.getByRole('menuitem', { name: 'Upload a File', exact: true }).waitFor() }],
  ['a link to a message of the chat', async (p: Page, a: string) => { const id = await p.locator('.app > .chat .message[id^="m-"]').first().evaluate((el) => el.id.slice(2)); await p.evaluate((h) => { location.hash = h }, `#/c/${a}/${id}`); await p.waitForFunction((h) => location.hash === h, `#/c/${a}`); await p.waitForTimeout(300) }],
] as const) test.skipIf(!behaviour)(`Back and Forward are one step each over ${left}`, async () => {
  const p = await f.page('desktop')
  try {
    const a = f.demo.kimaki.id, b = f.demo.website.id, entries = () => p.evaluate(() => history.length)
    await f.go(p, `#/c/${a}`)
    await p.locator('.app > .chat .message').first().waitFor()
    const began = await entries()
    await leave(p, a)
    await open(p, b)
    expect(await entries(), 'the entry that is no page').toBe(began + 2)
    for (const [way, to] of [['back', a], ['forward', b], ['back', a], ['forward', b]] as const) {
      await p.evaluate((one) => history[one](), way)
      await at(p, to)
      await p.waitForTimeout(400)
      expect(await p.evaluate(() => location.hash), `${way}, and it stays there`).toBe(`#/c/${to}`)
      expect(await p.evaluate((id) => document.querySelector('.composer-input, .composer textarea')?.getAttribute('placeholder') ?? id, b), way).toContain(to === a ? 'kimaki' : 'website')
    }
  } finally { await p.context().close() }
}, 60_000)
