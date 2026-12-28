// Timeline on the Usage page (web/src/usage/timeline.tsx): thirty days, the lanes of one, and what was done in a stretch.
// FOLD_SHOTS takes the page in three themes and four widths.
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'
import { pairedDevice, rewriteState } from './helpers.ts'
import { levels } from './level-kit.ts'
import { hued, inked } from './scale-page-kit.ts'

const MIN = 60_000, HOUR = 60 * MIN
let f: Fold
const day = (back: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime() }
const CHAT = 'div.channel-list > div.category > div.tree > button.channel', SEND = 'div.composer-box > div.composer > button.icon-button.send', LIST = 'section.chat[role=main] > div.messages.chat-history', COPY = 'div.codeblock > div.codeblock-tools > button.codeblock-copy', TILE = 'div.attach-photos > ul.attach-grid > button.attach-tile', MENU = 'div.settings-content > section.settings-group > button.button'
type E = Record<string, unknown>
function keep(device: string, events: E[], more: E = {}) {
  const at = Math.max(...events.map((e) => e['t'] as number)), dir = path.join(f.hub.options.paths.root, 'telemetry', device)
  fs.mkdirSync(dir, { recursive: true })
  fs.appendFileSync(path.join(dir, `${new Date(at).toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ at, sent: at, session: 'one', size: [390, 844], app: 'app', dropped: 0, events, ...more }) + '\n')
}
/** `minutes` of use from `from`: something every ten seconds. */
function used(device: string, from: number, minutes: number) {
  const names = [CHAT, SEND, LIST, CHAT, COPY, TILE, CHAT, SEND, MENU]
  keep(device, [{ k: 'app', t: from, m: 1, s: 'front' }, ...Array.from({ length: minutes * 6 }, (_, i) => {
    const n = names[(i * 7 + minutes) % names.length]!, t = from + (i + 1) * 10_000 - 1000
    return n === LIST ? { k: 'scroll', t, m: 1, n, dy: 300 } : { k: 'tap', t, m: 1, n, x: (i % 9) / 10, y: 0.5 }
  }), { k: 'app', t: from + minutes * MIN, m: 1, s: 'back' }])
}
beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  await f.hub.telemetry.set(true)
  const ids: string[] = []
  for (const name of ['pocket phone', 'kitchen tablet', 'desk computer in the upstairs room']) { await pairedDevice(f.hub, name); ids.push((await f.hub.store.listDevices()).find((d) => d.name === name)!.id) }
  const [phone, tablet, desk] = ids as [string, string, string]
  for (let back = 2; back < 28; back++) if (back % 6 !== 4) used(phone, day(back) + 9 * HOUR, 12 + ((back * 37) % 90))
  const y = day(1)
  used(phone, y + 7.2 * HOUR, 22); used(phone, y + 9 * HOUR, 6); used(phone, y + 12.4 * HOUR, 35); used(phone, y + 18 * HOUR, 48); used(phone, y + 22 * HOUR, 14)
  used(tablet, y + 8 * HOUR, 40); used(tablet, y + 20 * HOUR, 75)
  used(desk, y + 9.5 * HOUR, 110); used(desk, y + 14 * HOUR, 160)
  used('gone', y + 16 * HOUR, 25)
  const slow = (t: number) => ({ k: 'native-touch', t, m: 1, ms: 300, longestMs: 140 })
  keep(phone, [slow(y + 12.5 * HOUR), slow(y + 18.2 * HOUR), slow(y + 18.4 * HOUR)])
  keep(phone, [{ k: 'network', t: y + 18.5 * HOUR, m: 1, s: 'offline' }, { k: 'network', t: y + 18.6 * HOUR, m: 1, s: 'online' }])
  keep(phone, [{ k: 'list-scroll', t: y + 12.8 * HOUR, m: 1, ms: 20 }], { felt: 'wrong' })
  keep(phone, [{ k: 'tap', t: y + 22.1 * HOUR + 500, m: 1, n: COPY, x: 0.5, y: 0.5 }, { k: 'tap', t: y + 22.1 * HOUR + 1400, m: 1, n: COPY, x: 0.5, y: 0.5 }])
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const press = (touch: boolean, at: ReturnType<Page['locator']>) => (touch ? at.tap() : at.click())
const tab = (p: Page) => p.locator('.usage').getByRole('tab', { name: 'Timeline' })
/** Settings, Privacy: where the switch that records it is. */
async function privacy(p: Page, touch: boolean) {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (touch) {
    await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.locator('.user-panel-me').tap(); await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Privacy$/ }).tap()
  } else {
    await p.locator('.user-panel-me').click(); await p.locator('.menu-item', { hasText: 'User Settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Privacy$/ }).click()
  }
}
async function open(p: Page, touch: boolean) {
  await f.go(p, '#/x/usage')
  await press(touch, tab(p))
  await p.locator('.tl-strip').waitFor()
}
const yesterday = async (p: Page, touch: boolean) => { await press(touch, p.getByRole('button', { name: 'Day before' })); await p.locator('.tl-lane').first().waitFor() }

for (const [size, touch] of [['desktop', false], ['phone', true]] as const) test.skipIf(!behaviour)(`${size}: a day is picked, its devices have lanes, and a stretch tells what was done`, async () => {
  const p = await f.page(size, {}, { ios: touch })
  try {
    // From the switch that records it.
    await privacy(p, touch)
    await press(touch, p.getByRole('button', { name: 'See the timeline' }))
    await p.locator('.settings-layer:not(.pushes-here)').waitFor({ state: 'detached' })
    await p.locator('.tl-strip').waitFor()
    expect(await tab(p).getAttribute('aria-selected')).toBe('true')
    // Nothing of a list or a sheet is left over it, once they have slid away.
    await expect.poll(() => p.locator('.tl-head h3').evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + 5, r.top + 8)) })).toBe(true)
    expect(await p.locator('.tl-head h3').innerText()).toMatch(/^Today/)

    await yesterday(p, touch)
    expect(await p.locator('.tl-name > span').allTextContents()).toEqual(['Desk computer in the upstairs room', 'Kitchen tablet', 'Pocket phone', 'Removed device'])
    expect(await p.locator('.tl-key').innerText()).toMatch(/Felt wrong\s*Slow\s*Offline/)
    const phone = p.getByRole('group', { name: 'Pocket phone' })
    expect(await phone.locator('.tl-used').count()).toBe(5)
    // The days and hours are drawn in one colour, the accent: the one that is picked whole, the others dimmer.
    const drawn = (all: Locator) => all.evaluateAll((all) => [...new Set(all.map((el) => { const own = getComputedStyle(el), made = (name: string) => { const probe = el.parentElement!.appendChild(document.createElement('i')); probe.style.background = own.getPropertyValue(name); const is = getComputedStyle(probe).backgroundColor; probe.remove(); return is }; return ['--hue', '--dim'].find((name) => made(name) === own.backgroundColor) ?? own.backgroundColor }))])
    expect(await drawn(p.locator('.tl-strip [aria-checked=true] i'))).toEqual(['--hue'])
    expect(await drawn(p.locator('.tl-strip [aria-checked=false] i'))).toEqual(['--dim'])
    expect(await drawn(phone.locator('.tl-used'))).toEqual(['--dim'])
    // A stretch of six minutes is thinner than a finger: beside it is on it.
    const six = (await phone.locator('.tl-used').nth(1).boundingBox())!
    if (touch) await p.touchscreen.tap(six.x + six.width + 8, six.y + 12)
    else await p.mouse.click(six.x + six.width + 8, six.y + 12)
    const did = p.getByRole('region', { name: 'What happened' })
    await did.locator('li').first().waitFor()
    expect(await did.locator('h3').innerText()).toContain('09:00 to 09:06')
    expect(await did.locator('li').count()).toBeLessThan(60)
    expect(await phone.locator('.tl-used').nth(1).getAttribute('aria-pressed')).toBe('true')
    expect(await drawn(phone.locator('.tl-used').nth(1))).toEqual(['--hue'])
    expect(await levels(p)).toEqual([])
    // A long one, sixty lines and the rest.
    await press(touch, phone.locator('.tl-used').nth(3))
    await expect.poll(() => did.locator('li').count()).toBe(60)
    await press(touch, did.getByRole('button', { name: 'Show more' }))
    await expect.poll(() => did.locator('li').count()).toBeGreaterThan(60)
    expect(await did.innerText()).toMatch(/Tapped a chat/)
    // The mark over a stretch, and under it the stretch.
    await press(touch, phone.locator('.tl-used').nth(2))
    await expect.poll(() => did.locator('h3').innerText()).toContain('12:24 to 12:59')
    // What was slow is grey, all else white; red is what he said was wrong, and nothing has another colour.
    const quiet = async () => (await inked(did.locator('.tl-lines > li > span'))).filter(([, colour]) => colour !== '--text')
    await expect.poll(quiet).toEqual([['Slow, 140 ms', '--text-muted']])
    expect(await hued(p.locator('.tl'))).toEqual([])
    await press(touch, phone.locator('.tl-wrong'))
    await expect.poll(() => did.locator('h3').innerText()).toContain('Felt wrong at 12:48')
    await expect.poll(() => did.locator('li').last().innerText()).toContain('Felt wrong')
    expect(await quiet()).toEqual([['Felt wrong', '--danger-text']])
    const said = await p.locator('.tl').innerText()
    expect(said).toMatch(/Most used this day\s*A chat/)
    expect(said).toMatch(/Pressed twice, nothing happened\s*Copy code\s*1/)
    expect(said).not.toMatch(/ > |button\.|div/)
    expect(await p.locator('.usage .messages').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    if (touch) for (const name of ['Day before', 'Day after']) expect(await p.getByRole('button', { name }).evaluate((el) => parseFloat(getComputedStyle(el, '::before').height))).toBeGreaterThanOrEqual(44)

    // By the keys: the day before that, and from stretch to stretch.
    await p.locator('.tl-strip [aria-checked=true]').focus()
    await p.keyboard.press('ArrowLeft')
    await expect.poll(() => p.locator('.tl-lane').count()).toBe(1)
    await p.keyboard.press('ArrowRight')
    await expect.poll(() => p.locator('.tl-lane').count()).toBe(4)
    await phone.locator('.tl-used').first().focus()
    await p.keyboard.press('ArrowRight'); await p.keyboard.press('Enter')
    await expect.poll(() => did.locator('h3').innerText()).toContain('09:00 to 09:06')
    // A day with nothing.
    await press(touch, p.locator('.tl-strip button').first())
    await p.getByText('Nothing recorded', { exact: true }).waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('it cannot be read: Retry; read once, it stays; off, and on an older hub', async () => {
  const p = await f.page('desktop')
  let broken = true
  await p.route('**/client/telemetry/timeline*', (r) => (broken ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fallback()))
  await p.route('**/client/telemetry/timeline/**', (r) => (broken ? r.fulfill({ status: 500, json: { error: 'no' } }) : r.fallback()))
  try {
    await f.go(p, '#/x/usage'); await tab(p).click()
    await p.locator('.tl').getByRole('alert').waitFor()
    expect(await p.locator('.tl-strip').count()).toBe(0)
    broken = false
    await p.locator('.tl').getByRole('button', { name: 'Retry' }).click()
    await yesterday(p, false)
    broken = true
    await p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await p.locator('.tl').getByRole('alert').waitFor()
    expect(await p.locator('.tl-lane').count()).toBe(4)
    broken = false
    await f.hub.telemetry.set(false)
    await p.getByText('Recording is off.').waitFor()
    await p.locator('.tl-off').getByRole('button', { name: 'Open Settings' }).click()
    await p.getByRole('switch', { name: 'Record how I use the app' }).waitFor()
  } finally { await f.hub.telemetry.set(true); await p.context().close() }
  const old = await f.page('desktop')
  try {
    await rewriteState(old, (s) => ({ ...s, features: (s.features ?? []).filter((x) => x !== 'telemetry-timeline') }))
    await f.go(old, '#/x/usage')
    await old.locator('.usage').getByRole('tab', { name: 'Activity' }).waitFor()
    expect(await tab(old).count()).toBe(0)
  } finally { await old.context().close() }
}, 60_000)

test.skipIf(!stills)('stills', async () => {
  const sizes: Array<[string, Size, boolean, string[]]> = [['desktop', 'desktop', false, ['dark', 'light', 'vocorum']], ['ipad', { width: 834, height: 1194 }, true, ['dark']], ['phone', 'phone', true, ['dark', 'light', 'vocorum']], ['narrow', { width: 320, height: 640 }, true, ['dark']]]
  for (const [name, size, touch, themes] of sizes) for (const theme of themes) {
    const p = await f.page(size, { theme }, { ios: touch, touch })
    if (theme === 'dark' && name !== 'ipad') { await privacy(p, touch); await p.getByRole('button', { name: 'See the timeline' }).scrollIntoViewIfNeeded(); await still(p, `timeline-${name}-settings`) }
    await open(p, touch); await yesterday(p, touch); await still(p, `timeline-${name}-${theme}`)
    await press(touch, p.getByRole('group', { name: 'Pocket phone' }).locator('.tl-used').nth(2)); await p.locator('.tl-lines li').first().waitFor()
    await p.locator('.tl-did').scrollIntoViewIfNeeded(); await still(p, `timeline-${name}-${theme}-open`)
    if (theme === 'dark') {
      await press(touch, p.getByRole('group', { name: 'Pocket phone' }).locator('.tl-wrong')); await p.locator('.tl-did .us-note').waitFor()
      await p.getByRole('region', { name: 'Pressed twice, nothing happened' }).scrollIntoViewIfNeeded(); await still(p, `timeline-${name}-foot`)
    }
    await p.context().close()
  }
}, 240_000)
