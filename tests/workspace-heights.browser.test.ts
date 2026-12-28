// A phone's Workspace goes from one of its heights to another (Full screen, Smaller, web/src/size-glide.ts): what is in it is
// laid out once, and the browser moves the sheet by itself. So nothing in it leaps, neither as it sets out nor as it comes to
// stand: not what stands at its foot or in its middle, not a document he has read to its end, and not its head, which comes
// under the clock at the top of the screen. And it goes on while the page has no time for it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import type { ThreadChannel } from 'discord.js'
import { behaviour, engine, screenBars, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { whileBusy } from './painted-frames.ts'
import { pairedEvents } from './paired-events.ts'
import { liftOff, moveOn, stroke } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { await f?.stop() })

/** An agent has put it in the Workspace of its thread, and he opens it there on a phone. */
async function opens(kind: 'doc' | 'email', body: string, address: string, type = kind === 'doc' ? 'text/markdown' : 'application/json') {
  const thread = await f.demo.kimaki.threads.create({ name: 'Harbour books' }) as ThreadChannel
  await thread.send('Published')
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.machine)
  const headers = { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': kind }
  expect((await fetch(`${f.hub.localUrl}/hub/workspace/${thread.id}/items/order`, { method: 'PUT', headers, body })).status).toBeLessThan(300)
  const p = await f.page('phone', { theme: 'dark' }, { ios: true, motion: true })
  await screenBars(p, { top: 59, bottom: 34 })
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${thread.id}?w=${address}`)
  return p
}
/** A document of so many lines. */
const charts = (lines: number, address = 'order') => opens('doc', `# Charts\n\n${Array.from({ length: lines }, (_, i) => `Sounding ${i + 1}: sand and shell.`).join('\n\n')}`, address)
/** A table of so many rows: its filter is over it, and its own head stays in sight. */
const table = (rows: number) => opens('doc', `Place,Depth\n${Array.from({ length: rows }, (_, i) => `Buoy ${i + 1},${i + 3}`).join('\n')}`, 'order', 'text/csv')
/** An email to check: its decision stands at the foot. */
const email = () => opens('email', JSON.stringify({
  hash: 'b'.repeat(64), mailbox: 'outlook', from: 'sam@example.test', to: [{ address: 'orders@harbour-books.example', name: 'Harbour Books' }], cc: [], subject: 'Order 4417', text: 'The parcel came this morning.\n\n'.repeat(20), attachments: [],
}), 'order')
const press = async (p: Page, name: 'Full screen' | 'Smaller') => { await p.locator('.workspace-pop').getByRole('button', { name, exact: true }).tap() }

const SCENES = {
  'a document that has room to spare in the whole screen, read to its end': [() => charts(9), '.look-doc'],
  'a longer one': [() => charts(60), '.look-doc'],
  'an email, its decision at the foot': [email, '.wsm-foot'],
  'a version that is no longer there': [() => charts(9, 'order@7'), '.wsp-empty'],
} as const
for (const [name, [open, shows]] of Object.entries(SCENES)) test.skipIf(!behaviour)(`nothing leaps as the sheet goes to another height: ${name}`, async () => {
  const p = await open()
  try {
    await p.locator('.workspace-pop').locator(shows).waitFor()
    await p.waitForTimeout(900)
    // Long enough that a busy computer draws some of it.
    await p.evaluate(() => document.documentElement.style.setProperty('--nav', '500ms'))
    const tops = () => p.locator('.workspace-pop').evaluate((el) => Math.round(el.getBoundingClientRect().top)), seen: string[] = []
    for (const way of ['Full screen', 'Smaller'] as const) {
      await p.locator('.look-body').evaluateAll((all) => { for (const el of all) el.scrollTop = 1e6 })
      await watchLeaps(p, '.workspace-pop', true)
      await press(p, way)
      await p.waitForTimeout(900)
      const { found, frames } = await leaps(p, 5)
      expect(frames).toBeGreaterThan(4)
      seen.push(...found.map((l) => `${way}: ${l.y} px, ${l.what}`))
      expect(await tops(), way).toBe(way === 'Smaller' ? Math.round(p.viewportSize()!.height * 0.6) : 0)
    }
    expect(seen.join('\n')).toBe('')
    expect(await p.locator('.workspace-pop').evaluate((el: HTMLElement) => [el.getAnimations({ subtree: true }).length, el.style.minHeight])).toEqual([0, ''])
  } finally { await p.context().close() }
}, 60_000)

const READ = {
  'a document': [() => charts(9), '.look-body', '.look-doc .paragraph', '.wsp-grab-area'],
  'a table': [() => table(40), '.ws-table-wrap', '.ws-table td', '.ws-table th'],
} as const
for (const [name, [open, scrolls, words, over]] of Object.entries(READ)) test.skipIf(!behaviour)(`what he has read to its end comes out from under what stands over it, as the sheet goes up: ${name}`, async () => {
  const p = await open()
  try {
    await p.locator(words).first().waitFor()
    await p.waitForTimeout(900)
    await p.addStyleTag({ content: `${words} { background: #0f0 !important; color: #0f0 !important; border-color: #0f0 !important }` })
    await p.locator(scrolls).evaluate((el) => { el.scrollTop = 1e6 })
    /** How far under the sheet's own edge that ends which stands over them, and the topmost green in the picture. */
    const look = async () => {
      const [edge, foot] = await p.locator('.workspace-pop').evaluate((el, over) => [el.getBoundingClientRect().top, el.querySelector(over)!.getBoundingClientRect().bottom], over), { width } = p.viewportSize()!
      const { data, info } = await sharp(await p.screenshot({ animations: 'allow' })).resize({ width, kernel: 'nearest' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      let green = 0
      while (green * info.width * 3 < data.length && !Array.from({ length: info.width }, (_, x) => (green * info.width + x) * 3).some((i) => data[i + 1]! > 200 && data[i]! < 60 && data[i + 2]! < 60)) green++
      return { under: Math.round(foot! - edge!), green, foot: foot! }
    }
    const rests = await look()
    await p.evaluate(() => {
      const w = window as unknown as { third?: boolean }, hold = () => {
        const all = document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target?.closest('.wsp-sheet'))
        if (!all.length) return void requestAnimationFrame(hold)
        for (const a of all) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) / 3 }
        w.third = true
      }
      document.documentElement.style.setProperty('--nav', '3000ms')
      requestAnimationFrame(hold)
    })
    await press(p, 'Full screen')
    await expect.poll(() => p.evaluate(() => (window as unknown as { third?: boolean }).third)).toBe(true)
    const goes = await look()
    expect(goes.foot, 'on its way up').toBeLessThan(rests.foot - 20)
    expect(goes.green, 'where the first of it shows').toBeGreaterThanOrEqual(Math.floor(goes.foot))
    expect(goes.green, 'where the first of it shows').toBeLessThan(goes.foot + 40)
    // Meanwhile the head of the sheet comes under the clock, and no further.
    expect(goes.under - rests.under, 'its place in the sheet').toBeGreaterThanOrEqual(0)
    expect(goes.under - rests.under, 'its place in the sheet').toBeLessThanOrEqual(59)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the sheet goes up and down while the page has no time for it, and nothing opens under its foot', async () => {
  const p = await charts(9)
  try {
    await p.locator('.look-doc').waitFor()
    await p.waitForTimeout(900)
    await p.addStyleTag({ content: ':root { --nav: 1200ms !important } .workspace-pop, .workspace-pop * { background: #f00 !important; color: #f00 !important; box-shadow: none !important; border-color: #f00 !important } .app > .chat, .app > .chat * { background: #0f0 !important }' })
    const { width, height } = p.viewportSize()!
    for (const way of ['Full screen', 'Smaller'] as const) {
      const { places, open } = await whileBusy(p, { x: width / 2, y: 0, width: 20, height }, '.wsp-sheet', () => press(p, way))
      expect(places, way).toBeGreaterThan(5)
      expect(open, way).toBe(0)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('drawn down from the whole screen its head stays under the clock until the edge of the sheet is there', async () => {
  const p = await charts(60)
  try {
    await p.locator('.look-doc').waitFor()
    await press(p, 'Full screen')
    await p.waitForTimeout(900)
    const at = () => p.locator('.workspace-pop').evaluate((el) => [el, el.querySelector('.wsp-title')!].map((part) => Math.round(part.getBoundingClientRect().top)) as [edge: number, head: number])
    const [, under] = await at(), name = (await p.locator('.wsp-title').boundingBox())!, seen: Array<[edge: number, off: number]> = []
    await stroke(p, { x: name.x + 20, y: name.y + name.height / 2 }, 'down', [[14, 16]], true)
    for (const to of [20, 34, 50, 70, 120, 40, 16]) {
      await moveOn(p, to)
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      const [edge, head] = await at()
      seen.push([edge, head - under - Math.max(0, edge - 59)])
    }
    // Its edge has a rule of a px there, and none at the top of the screen.
    expect(seen.map(([, off]) => Math.abs(off) <= 1), JSON.stringify(seen)).toEqual(seen.map(() => true))
    expect(Math.min(...seen.map(([edge]) => edge)), JSON.stringify(seen)).toBeLessThan(40)
    expect(Math.max(...seen.map(([edge]) => edge)), JSON.stringify(seen)).toBeGreaterThan(80)
    await liftOff(p)
  } finally { await p.context().close() }
}, 60_000)
