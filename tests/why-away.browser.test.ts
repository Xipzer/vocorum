// Why the hub does not answer. A hub on a laptop is gone each time that sleeps: said once and calmly, with when it was there
// last, and what is written meanwhile goes by itself. Apart from it stand a computer that is on without Vocorum, and a device
// with no network, both in red. Of a computer that always runs nobody says that it sleeps, nor of the one he sits at. One thing
// said has no full stop.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

const SHOTS = process.env['HUB_SCREENSHOTS']
let f: Fold, sleeps = true
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  f.hub.sleep.says = () => ({ kind: 'Mac', sleeps })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const line = (p: Page) => p.locator('.offline-notice')
const words = (p: Page) => line(p).locator('.offline-words').first().innerText().then((t) => t.replace(/\s+/g, ' ').trim(), () => '')
const look = async (p: Page, name: string) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png` }) }

type Away = 'silent' | 'refuses' | { said: string }
/** `silent`: nothing answers and nothing refuses, as a computer that sleeps. `refuses`: the line breaks off at once. Else the app's
 *  own answer in the hub's place. `hub`: the address the app knows its hub by; without one it is a browser, and at localhost that
 *  is on the hub's computer. `here`: the hub says that this device is that computer. */
async function open(size: 'phone' | 'desktop', hub: string | null = 'https://hub.example.test', here = false) {
  const phone = size === 'phone', p = await f.page(size, {}, hub === null ? {} : phone ? { ios: true } : { windows: true })
  if (hub !== null) await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.112', platform: phone ? 'ios' : 'windows', paired: true, signedOut: false, origin: hub, device: size, pendingLink: null, update: null, features: phone ? IOS_APP_FEATURES : [] } }))
  if (here) await rewriteState(p, (state) => ({ ...state, device: { ...state.device, here } }))
  let away = false, answers: Away = 'silent'
  const held = new Set<Route>()
  const gap = await hubGap(f, p, hub !== null, { answer: (r) => {
    if (!away) return r.fallback()
    if (answers === 'silent') return void held.add(r)
    if (answers === 'refuses') return r.abort()
    return r.fulfill({ status: 502, headers: { 'x-vocorum-app': 'no-connection', 'x-vocorum-why': answers.said }, json: { error: "Can't reach the hub." } })
  } })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.getByText('The reducer skipped turns with').waitFor()
  await p.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'))
    // Every look of the line, so that one that was up for a moment only is seen too.
    const seen: string[] = ((window as never as { seen: string[] }).seen = [])
    setInterval(() => { const el = document.querySelector('.offline-notice'); if (el) { const now = `${el.className.includes('restarting') ? 'calm' : 'loud'}`; if (seen.at(-1) !== now) seen.push(now) } }, 50)
  })
  const lose = async (why: Away) => {
    answers = why
    if (away) return
    away = true
    await gap.away()
  }
  const back = async () => {
    away = false
    // In WebKit a request that is held as its route goes is sent on without its session.
    for (const r of held) await r.abort().catch(() => {})
    held.clear()
    await gap.back()
  }
  return { p, lose, back, seen: () => p.evaluate(() => (window as never as { seen?: string[] }).seen ?? []) }
}
/** What the device keeps under these names: a start without the hub needs the app's state and the chat itself. */
const keys = (p: Page, name: string, store: string) => p.evaluate(async ([name, store]) => {
  if (!(await indexedDB.databases()).some((d) => d.name === name)) return []
  return new Promise<string[]>((done) => {
    const open = indexedDB.open(name!)
    open.onerror = () => done([])
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains(store!)) { db.close(); return done([]) }
      const all = db.transaction(store!).objectStore(store!).getAllKeys()
      all.onsuccess = () => { db.close(); done(all.result.map(String)) }
    }
  })
}, [name, store])
const write = async (p: Page, text: string) => {
  const box = p.getByRole('textbox', { name: /Message/ }).first()
  await box.click()
  await box.fill(text)
  await box.press('Enter')
  if (await box.innerText().then((t) => t.includes(text), () => false)) await p.getByRole('button', { name: 'Send', exact: true }).first().click()
}
const arrived = async (text: string) => (await f.hub.twin.prisma.message.findMany({ where: { channelId: f.demo.thread.id, content: text } })).length
const ASLEEP = /^Your Mac seems to be asleep or off, last seen (yesterday )?\d\d:\d\d$/

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: a laptop that sleeps is said calmly, and what was written goes once it is awake`, async () => {
  sleeps = true
  const { p, lose, back, seen } = await open(size)
  try {
    await lose('silent')
    await expect.poll(() => words(p), { timeout: 10_000 }).toMatch(/^Connecting to the hub/)
    await expect.poll(() => words(p), { timeout: 25_000 }).toMatch(ASLEEP)
    expect(await line(p).getByRole('button').count()).toBe(0)
    expect(await seen()).toEqual(['calm'])
    await look(p, `${size}-asleep`)
    // It is left in peace while it sleeps, and so is this device.
    let asks = 0
    const count = (r: { method(): string }) => void (r.method() === 'HEAD' && asks++)
    p.on('request', count)
    await p.waitForTimeout(9000)
    p.off('request', count)
    expect(asks).toBeLessThan(5)
    await write(p, `Water the beans, ${size}`)
    await p.locator('.chat').getByText(`Water the beans, ${size}`).first().waitFor()
    expect(await arrived(`Water the beans, ${size}`)).toBe(0)
    await look(p, `${size}-asleep-written`)
    await back()
    await expect.poll(() => arrived(`Water the beans, ${size}`), { timeout: 20_000 }).toBe(1)
    await expect.poll(() => line(p).filter({ hasText: 'asleep' }).count(), { timeout: 10_000 }).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('opened while the laptop sleeps, the chats are there with when it was last seen, and a message waits', async () => {
  sleeps = true
  const { p, lose, back } = await open('phone')
  try {
    await expect.poll(async () => (await keys(p, 'vocorum-start', 'start')).includes('last') && (await keys(p, 'vocorum-messages', 'pages')).some((k) => k.endsWith(`:${f.demo.thread.id}`)), { timeout: 20_000 }).toBe(true)
    await lose('silent')
    await p.reload()
    await p.getByText('The reducer skipped turns with').waitFor()
    await expect.poll(() => words(p), { timeout: 30_000 }).toMatch(ASLEEP)
    expect(await words(p)).not.toContain('Last updated')
    await look(p, 'phone-asleep-opened')
    await write(p, 'Prune the roses')
    await back()
    await expect.poll(() => arrived('Prune the roses'), { timeout: 30_000 }).toBe(1)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('Vocorum that stopped on a computer that is on, and a device with no network, each say so', async () => {
  sleeps = true
  const { p, lose, back } = await open('phone')
  try {
    await lose({ said: 'refused' })
    await expect.poll(() => words(p), { timeout: 15_000 }).toBe('Vocorum stopped on your Mac')
    expect(await line(p).getByRole('button', { name: 'Retry' }).count()).toBe(1)
    await look(p, 'phone-stopped-hub')
    await back()
    await expect.poll(() => line(p).filter({ hasText: 'stopped' }).count(), { timeout: 20_000 }).toBe(0)
    await lose({ said: 'offline' })
    await expect.poll(() => words(p), { timeout: 15_000 }).toBe('No internet')
    expect(await line(p).getAttribute('data-says')).toBe('failed')
    expect(await line(p).getByRole('button').count()).toBe(0)
    await look(p, 'phone-no-internet')
    // The app looked for its own way in: nothing is known of the Mac then. A word this page does not know is none.
    await lose({ said: 'off-tailnet' })
    await expect.poll(() => words(p), { timeout: 15_000 }).toBe('Tailscale is off on this device')
    expect(await line(p).getAttribute('data-says')).toBe('failed')
    await lose({ said: 'something-new' })
    await expect.poll(() => words(p), { timeout: 15_000 }).toBe('Couldn’t connect to the hub')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('of a computer that always runs nobody says that it sleeps', async () => {
  sleeps = false
  const { p, lose } = await open('phone')
  try {
    await lose('silent')
    await expect.poll(() => words(p), { timeout: 15_000 }).toBe('Couldn’t connect to the hub')
    await p.waitForTimeout(14_000)
    expect(await words(p)).toBe('Couldn’t connect to the hub')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('at the hub\'s own computer, in a browser and in the app, it never sleeps, and Vocorum that stopped did so there', async () => {
  sleeps = true
  // The app there knows its hub by either address: by the hub's name it is the hub that says where it is.
  const here = await Promise.all([open('desktop', null, true), open('desktop', 'https://localhost:47443'), open('desktop', undefined, true)])
  const all = (browser: Away, app: Away) => Promise.all(here.map(({ lose }, i) => lose(i ? app : browser)))
  try {
    await all('silent', { said: 'silent' })
    for (const { p } of here) await expect.poll(() => words(p), { timeout: 15_000 }).toBe('Couldn’t connect to the hub')
    await here[0]!.p.waitForTimeout(14_000)
    for (const { p } of here) expect(await words(p)).toBe('Couldn’t connect to the hub')
    await all('refuses', { said: 'refused' })
    for (const { p } of here) await expect.poll(() => words(p), { timeout: 15_000 }).toBe('Vocorum stopped on this computer')
    await look(here[0]!.p, 'desktop-stopped-here')
    await look(here[2]!.p, 'desktop-stopped-here-app')
  } finally { for (const { p } of here) await p.context().close() }
}, 90_000)
