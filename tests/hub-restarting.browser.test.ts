// A planned hub restart (film 1, X129): an update restarted the hub while he had a thread open on
// his phone, and the app said "Can't reach the hub. Retrying." for a hub that was back two seconds
// later. Now the hub says HUB_RESTARTING before it closes the sockets; the page shows no alarm for
// that gap, after 10 s only a quiet "Restarting the hub" (or "Updating the hub"), and a browser
// tries again every 300 ms until the hub's hello. A close the hub did not announce, or a restart
// that takes longer than a minute, is still the alarm after 3 s.
// HUB_RESTARTING_STILLS=before|after takes the stills of the pill instead (phone as the app, both themes).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, ready, safeArea, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { waitFor } from './helpers.ts'

const stage = process.env['HUB_RESTARTING_STILLS']
let f: Fold
beforeAll(async () => {
  if (ready) f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const APP = { touch: true, ios: true }
type Mode = { name: string; size: 'desktop' | 'phone'; options: { touch?: boolean; ios?: boolean } }
const MODES: Mode[] = [{ name: 'desktop', size: 'desktop', options: {} }, { name: 'iPhone app', size: 'phone', options: APP }]

// A thread open in a window whose hub can go away and come back; every look of the offline pill
// (its text, and whether it is the alarm) is written down as it changes, with when.
async function open(mode: Mode, storage: Record<string, string> = {}, virtualClock = false) {
  const p = await f.page(mode.size, storage, mode.options)
  if (virtualClock) await p.clock.install()
  const gap = await hubGap(f, p, mode.options.ios, { refuse: true })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await waitFor(() => gap.hellos() > 0)
  await p.evaluate(() => {
    const seen: { at: number; text: string; alarm: boolean }[] = ((window as any).__pills = [])
    let last = ''
    const look = () => {
      const pill = document.querySelector('.offline-notice')
      const now = pill ? `${pill.classList.contains('restarting') ? 'quiet' : 'alarm'}:${pill.textContent}` : ''
      if (now === last) return
      last = now
      seen.push({ at: Date.now(), text: pill?.textContent ?? '', alarm: Boolean(pill && !pill.classList.contains('restarting')) })
    }
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  return { p, ...gap }
}
const pills = (p: Page) => p.evaluate(() => (window as any).__pills as { at: number; text: string; alarm: boolean }[])
// Its words, without its buttons.
const pillText = (p: Page) => p.evaluate(() => { const el = document.querySelector('.offline-notice'); return (el?.querySelector('.offline-words') ?? el)?.textContent ?? '' })

// Full-width phone pages place the same notice under the same header, including the status bar.
for (const notifications of [false, true]) test.skipIf(!behaviour || Boolean(stage))(notifications ? 'phone notice waits at the foot of Notifications' : 'phone notice clears the chat header', async () => {
  const { p, away, back } = await open({ name: 'iPhone app', size: 'phone', options: APP })
  try {
    const header = notifications ? '.inbox-panel > .panel-head' : '.chat > .chat-header'
    if (notifications) {
      await p.evaluate(() => { location.hash = '#/inbox' })
      await p.locator(header).getByText('Notifications', { exact: true }).waitFor()
    }
    const head = p.locator(header)
    await head.waitFor()
    await away({ update: true })
    const notice = p.locator('.offline-notice.restarting')
    await notice.waitFor({ timeout: 20_000 })
    // Under a chat's header; over a page at its foot, where none of its controls are (notice-spot.ts).
    const position = () => notice.evaluate((el, selector) => {
      const bar = document.querySelector(selector)!.getBoundingClientRect(), at = el.getBoundingClientRect()
      return [bar.bottom, el.dataset['spot'] === 'foot' ? innerHeight - at.bottom : at.top - bar.bottom]
    }, header)
    expect(await position()).toEqual([56, notifications ? 24 : 8])
    // The ring stands clear of the words, which are bare text beside it.
    expect(await notice.locator('.wait-line').evaluate((el) => {
      const words = document.createRange()
      words.selectNodeContents([...el.childNodes].find((n) => n.nodeType === 3)!)
      return Math.round(words.getBoundingClientRect().left - el.querySelector('.send-mark')!.getBoundingClientRect().right)
    })).toBe(6)
    if (engine === 'chromium') {
      await safeArea(p, { top: 62, bottom: 34 })
      await expect.poll(position).toEqual([118, notifications ? 58 : 8])
    }
    await back()
    await notice.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 45_000)

for (const mode of MODES) {
  test.skipIf(!behaviour || Boolean(stage))(`a restart the hub announced and that is back in 2.5 s shows nothing (${mode.name})`, async () => {
    const { p, away, back } = await open(mode)
    await away({ update: false })
    await p.waitForTimeout(2500)
    await back()
    await p.waitForTimeout(3500)
    expect(await pills(p)).toEqual([])
    await p.context().close()
  }, 60_000)

  test.skipIf(!behaviour || Boolean(stage))(`a restart the hub announced that takes 12 s says so quietly after 10 s, never the alarm, and goes on its hello (${mode.name})`, async () => {
    const { p, away, back, tries } = await open(mode)
    const update = mode.options.ios === true
    const started = Date.now()
    await away({ update })
    await p.waitForTimeout(9000)
    expect(await pills(p)).toEqual([])
    await p.waitForTimeout(3000)
    expect(await pillText(p)).toBe(update ? 'Updating the hub' : 'Restarting the hub')
    await back()
    await expect.poll(() => pillText(p)).toBe('')
    const seen = await pills(p)
    expect(seen.map(({ text, alarm }) => ({ text, alarm }))).toEqual([{ text: update ? 'Updating the hub' : 'Restarting the hub', alarm: false }, { text: '', alarm: false }])
    expect(seen[0]!.at - started).toBeGreaterThanOrEqual(9900)
    if (!mode.options.ios) {
      // The browser's own socket tries again every 300 ms (the app's shell has its own retry).
      const gaps = tries().slice(1).map((at, i) => at - tries()[i]!)
      // A doubling delay makes 5 tries in 12 s; a busy machine may hold one try back a little.
      const median = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]!
      expect(gaps.length).toBeGreaterThanOrEqual(24)
      for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(250)
      expect(median).toBeLessThan(450)
    }
    await p.context().close()
  }, 60_000)

  test.skipIf(!behaviour || Boolean(stage))(`a close the hub did not announce is the alarm after 3 s, as before (${mode.name})`, async () => {
    const { p, away, back } = await open(mode)
    await away()
    await expect.poll(() => pillText(p), { timeout: 5000 }).toBe('Couldn’t connect to the hub.')
    expect((await pills(p))[0]!.alarm).toBe(true)
    await back()
    await expect.poll(() => pillText(p), { timeout: 20_000 }).toBe('')
    await p.context().close()
  }, 60_000)
}

// A time sync that sets the wall clock forward is not the minute gone by (clock-step.test.ts).
test.skipIf(!behaviour || Boolean(stage))('a restart the hub announced keeps its quiet minute and its quick tries when the wall clock is set forward (desktop)', async () => {
  const { p, away, back, tries } = await open(MODES[0]!)
  await away({ update: false })
  await p.waitForTimeout(500)
  await p.evaluate(() => {
    const real = Date.now
    Date.now = () => real.call(Date) + 120_000
  })
  const stepped = tries().length
  await p.waitForTimeout(11_000)
  expect(await pillText(p)).toBe('Restarting the hub')
  expect((await pills(p)).filter((s) => s.alarm)).toEqual([])
  // Still every 300 ms: a doubling delay would make 4 in 11 s.
  expect(tries().length - stepped).toBeGreaterThanOrEqual(22)
  await back()
  await expect.poll(() => pillText(p)).toBe('')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour || Boolean(stage))('a restart that is not back after a minute is the alarm (iPhone app)', async () => {
  const { p, away, back } = await open(MODES[1]!, {}, true)
  const started = await p.evaluate(() => Date.now())
  await away({ update: false })
  await p.clock.fastForward(8_000)
  await expect.poll(() => pillText(p), { timeout: 8000 }).toBe('Restarting the hub')
  // Skip the quiet stretch, keeping the real close, expiry and recovery callbacks.
  await p.clock.fastForward(48_000)
  await expect.poll(() => pillText(p), { timeout: 5000 }).toBe('Couldn’t connect to the hub.')
  const seen = await pills(p)
  expect(seen.map((s) => s.alarm)).toEqual([false, true])
  expect(seen[1]!.at - started).toBeGreaterThanOrEqual(60_000)
  await back()
  await expect.poll(() => pillText(p)).toBe('')
  await p.context().close()
}, 90_000)

// Stills: the pill 4 s into a restart the hub announced, phone as the app, in the Vocorum and Dark themes.
test.skipIf(!ready || !stage)('stills: the pill while the hub restarts', async () => {
  const dir = path.join(os.homedir(), '.cache/chat-touch/stills')
  fs.mkdirSync(dir, { recursive: true })
  for (const [theme, storage] of [['vocorum', {}], ['dark', { theme: 'dark' }]] as const) {
    const { p, away, back } = await open(MODES[1]!, storage)
    await away({ update: true })
    await expect.poll(() => pillText(p), { timeout: 6000 }).not.toBe('')
    await p.waitForTimeout(400)
    await p.screenshot({ path: path.join(dir, `22-hub-restarting-${stage}-${theme}.png`) })
    await back()
    await p.context().close()
  }
}, 90_000)
