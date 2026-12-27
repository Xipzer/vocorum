// Voice notes on a phone and a tablet, with Chromium's made-up microphone.
// Phones record as Discord does on iPhone: hold the mic, release to send, slide up
// onto the lock to keep recording hands-free, the bin to drop it.

import path from 'node:path'
import { expect, test } from 'vitest'
import { LOGIN, inTurn, sharedFile, tips, visit } from './helpers.ts'
import { browser, demo, frames, media, noteArrives, origin, pageWait, pair, ready, released, shots, SLOW, timerAt, voiceBrowser, voiceHub, voiceNotes, watchMedia, watchTimer } from './voice-kit.ts'

voiceHub()

const phone = (asApp = false) => touchRecorder('phone', asApp)

async function touchRecorder(device: 'phone' | 'tablet', asApp: boolean, host = browser) {
  const tablet = device === 'tablet'
  const viewport = tablet ? { width: 1024, height: 768 } : { width: 393, height: 852 }
  const context = await host.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport, deviceScaleFactor: tablet ? 2 : 3, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  await context.addInitScript(watchMedia)
  const page = await context.newPage()
  const cdp = await pair(page)
  if (asApp) await (await import('./fold-kit.ts')).iosApp(context, origin, device)
  page.setDefaultTimeout(8000)
  // A fresh load on the thread: on phones the session list covers it otherwise.
  await visit(page, `${origin}/#/c/${demo.thread.id}`)
  await page.reload()
  await page.locator('.message').last().waitFor()
  // Until the mic has stopped moving (the composer settles after the load).
  await page.waitForFunction(() => {
    const w = window as unknown as { micAt?: string[] }, r = document.querySelector('[aria-label="Record a voice message"]')?.getBoundingClientRect()
    const at = r ? `${r.x},${r.y},${r.width}` : ''
    w.micAt = [...(w.micAt ?? []), at].slice(-10)
    return at !== '' && w.micAt.length === 10 && w.micAt.every((x) => x === at)
  }, null, { polling: 'raf', ...SLOW })
  const box = (await page.getByRole('button', { name: 'Record a voice message' }).boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p = at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [p] })
  // Slide in small steps, as a finger does.
  const slide = async (to: { x: number; y: number }) => {
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', { x: at.x + ((to.x - at.x) * i) / 8, y: at.y + ((to.y - at.y) * i) / 8 })
      await frames(page, 1)
    }
    // The finger comes to rest before it lifts. Lifted while still moving, the browser starts a
    // fling, and a tap during a fling only stops it (no click), however soon the next tap comes.
    for (let i = 0; i < 6; i++) { await touch('touchMove', to); await frames(page, 1) }
  }
  return { context, page, at, touch, slide }
}

for (const [theme, device] of inTurn([['vocorum', 'phone'], ['dark', 'tablet'], ['dark', 'phone'], ['vocorum', 'tablet']] as const, 1)) {
  test.skipIf(!ready)(`drawer Voice interrupted by navigation keeps its caption and recording in the original chat ${theme} ${device}`, async () => {
    const { context, page } = await touchRecorder(device, true)
    try {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
      const writes: string[] = []
      page.on('request', r => { if (r.method() === 'POST' && /\/(uploads|parts\?.*|messages|when-uploaded)$/.test(r.url())) writes.push(r.url()) })
      const box = page.locator('.composer textarea').first()
      const saved = page.getByRole('group', { name: 'Voice recording' }).getByRole('link', { name: 'Save audio' })
      const shot = async (step: string) => {
        const dir = process.env['HUB_SCREENSHOTS']
        if (dir) await page.screenshot({ path: `${dir}/voice-${step}-${theme}-${device}.png` })
      }
      await box.fill('Keep this caption')
      await page.locator('.composer .attach').tap()
      await page.locator('.attach-bar').getByText('Voice', { exact: true }).tap()
      await page.locator('.recording-label').waitFor()
      await timerAt(page, 1)
      await page.waitForFunction(() => window.mediaWatch.heard() >= 4096, undefined, SLOW)
      await shot('recording')
      await page.evaluate(id => { location.hash = `#/c/${id}` }, demo.website.id)
      await page.locator('.chat-title', { hasText: 'website' }).waitFor()
      await released(page)
      expect(await saved.count()).toBe(0)
      expect(await box.inputValue()).toBe('')
      await box.fill('Other chat')
      await page.evaluate(id => { location.hash = `#/c/${id}` }, demo.thread.id)
      await saved.waitFor()
      await shot('returned')
      const bytes = () => sharedFile(page, () => saved.click())
      const original = await bytes()
      expect(original.length).toBeGreaterThan(0)
      expect(await box.inputValue()).toBe('Keep this caption')
      await page.reload()
      await saved.waitFor()
      expect(await bytes()).toEqual(original)
      expect(await box.inputValue()).toBe('Keep this caption')
      expect(await page.locator('.attach-sheet, .sheet-layer, .recording-label').count()).toBe(0)
      expect(writes).toEqual([])
    } finally { await context.close() }
  }, 45_000)
}

test.skipIf(!ready)('tablet app: the draft scroller does not clip the voice hint or either lock position', async () => {
  const { context, page, at, touch, slide } = await touchRecorder('tablet', true)
  try {
    await (await import('./fold-kit.ts')).overlayOn(page)
    // A bounding box alone still exists outside the ancestor's scrollport.
    const visibleFraction = (selector: string) => page.locator(selector).evaluate((node) => new Promise<number>((resolve) => {
      const seen = new IntersectionObserver(([entry]) => { seen.disconnect(); resolve(entry!.intersectionRatio) })
      seen.observe(node)
    }))
    await touch('touchStart')
    await page.getByText('Release to Send', { exact: true }).waitFor()
    expect(await Promise.all(['.rec-tip', '.rec-pill'].map(visibleFraction))).toEqual([1, 1])
    await slide({ x: at.x, y: at.y - 100 })
    await page.locator('.rec-lock.on').waitFor()
    await expect.poll(() => visibleFraction('.rec-shut')).toBeCloseTo(1, 3)
    await touch('touchEnd')
    // A second touch must reach Send throughout its return trip, not
    // the chat or a status control underneath the moving button.
    expect(await page.locator('.composer .mic.send').evaluate(async send => {
      do {
        await new Promise(requestAnimationFrame)
        const r = send.getBoundingClientRect()
        if (!send.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return false
      } while (send.getAnimations().some(a => a.playState === 'running'))
      return true
    })).toBe(true)
    await page.getByRole('button', { name: 'Discard voice message' }).tap()
    await released(page)
    const input = page.locator('.composer textarea')
    await input.fill('A long draft\n'.repeat(70))
    await expect.poll(() => page.locator('.composer').evaluate((el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')).toBe(true)
  } finally { await context.close() }
}, 45_000)

test.skipIf(!ready)('app: the first frame acknowledges touch and a slow microphone cannot hide the locked bar', async () => {
  // After ten rapid opens, later contexts sometimes waited indefinitely for Chromium's
  // fake microphone. Give the stress case its own browser and device lifetime.
  const host = await voiceBrowser()
  try {
    const { page, at, touch, slide } = await touchRecorder('phone', true, host)
    await (await import('./fold-kit.ts')).overlayOn(page)
    const label = page.locator('.recording-label')
    const samples = []
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => {
        window.mediaWatch.hold()
        const result = { frames: 0, ms: 0 }
        Object.assign(window, { onset: result })
        addEventListener('pointerdown', () => {
          const start = performance.now()
          const tick = () => {
            result.frames++
            if (document.querySelector('.recording-label')?.getBoundingClientRect().height) result.ms = performance.now() - start
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }, { once: true, capture: true })
      })
      await touch('touchStart')
      await label.waitFor()
      await frames(page, 2)
      samples.push(await page.evaluate(() => (window as unknown as { onset: { frames: number; ms: number } }).onset))
      // The first paint confirms the touch. Microphone acquisition is
      // asynchronous: release only after this take has reached its gate.
      await page.waitForFunction(n => window.mediaWatch.read().asked >= n, i + 1)
      if (i === 9) break
      await touch('touchEnd')
      await page.evaluate(() => window.mediaWatch.open())
      await label.waitFor({ state: 'detached' })
      await released(page)
      await frames(page, 2)
    }
    console.log('Voice onset ms', samples.map((s) => Math.round(s.ms)).join(','))
    expect(samples.map((s) => s.frames)).toEqual(Array(10).fill(1))
    expect((await media(page)).asked).toBe(10)
    await slide({ x: at.x, y: at.y - 100 })
    await page.getByText('Release to Lock', { exact: true }).waitFor()
    await touch('touchEnd')
    await frames(page, 3)
    expect(await label.isVisible()).toBe(true)
    expect(await page.locator('.rec-lock').count()).toBe(0)
    await page.evaluate(() => window.mediaWatch.open())
    await page.waitForFunction(() => window.mediaWatch.heard() > 4096, undefined, SLOW)
    await page.getByRole('button', { name: 'Discard voice message' }).tap()
    await released(page)
  } finally { await host.close() }
}, 60_000)

test.skipIf(!ready)('phone: hold the mic to record, release to send', async () => {
  const { context, page, touch } = await phone()
  try {
    const before = await voiceNotes(page).count()
    const timer = await watchTimer(page, 'pointerdown')
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await page.getByText('Release to Send', { exact: true }).waitFor()
    // Discord's bar: the bin where the + was, the timer, the waveform and a 36pt green Send square under the finger.
    expect(await page.getByRole('button', { name: 'Add to message' }).count()).toBe(0)
    await page.getByRole('button', { name: 'Discard voice message' }).waitFor()
    const send = page.getByRole('button', { name: 'Send voice message' })
    const [box, bg, accent] = [(await send.boundingBox())!, await send.evaluate((e) => getComputedStyle(e).backgroundColor), await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())]
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([36, 36])
    expect(box.x + box.width).toBeLessThanOrEqual(393)
    expect(bg).not.toBe('rgba(0, 0, 0, 0)')
    expect(accent).not.toBe('')
    // The bar sits inside the floating message box, 16pt in from each side.
    const inside = await page.evaluate(() => {
      const pill = document.querySelector('.composer-box')!.getBoundingClientRect()
      return ['.rec-trash', '.recording-label', '.composer .send'].map((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return r.left >= pill.left && r.right <= pill.right && r.top >= pill.top && r.bottom <= pill.bottom })
        .concat([pill.left === 16, innerWidth - pill.right === 16, pill.height === 58])
    })
    expect(inside).toEqual([true, true, true, true, true, true])
    // Send takes the theme's accent with a white glyph, whichever the accent, cyan or pink.
    for (const tone of ['cyan', 'pink']) {
      const look = () => page.evaluate((tone) => {
        if (tone === 'pink') document.documentElement.dataset['accent'] = 'pink'
        else delete document.documentElement.dataset['accent']
        const probe = document.createElement('i')
        probe.style.cssText = 'background: var(--accent); color: #fff'
        document.body.append(probe)
        // As painted, however the style writes the colour (rgb(), or color() from a color-mix()).
        const ink = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        const painted = (c: string) => { ink.clearRect(0, 0, 1, 1); ink.fillStyle = c; ink.fillRect(0, 0, 1, 1); return `rgb(${[...ink.getImageData(0, 0, 1, 1).data].slice(0, 3).join(', ')})` }
        const want = [getComputedStyle(probe).backgroundColor, getComputedStyle(probe).color].map(painted)
        probe.remove()
        const send = getComputedStyle(document.querySelector('.composer .send')!)
        const got = [send.backgroundColor, send.color].map(painted)
        const lum = (c: string) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
        const [a, b] = got.map(lum).sort((x, y) => y - x)
        return { want, got, contrast: (a! + 0.05) / (b! + 0.05) }
      }, tone)
      // Polled: the fill eases between tones.
      await expect.poll(async () => { const l = await look(); return l.got.join() === l.want.join() }, SLOW).toBe(true)
    }
    await page.evaluate(() => { delete document.documentElement.dataset['accent'] })
    await page.locator('.rec-lock').waitFor()
    const [lock, sendNow] = [(await page.locator('.rec-lock').boundingBox())!, (await send.boundingBox())!]
    expect(lock.x + lock.width).toBe(sendNow.x + sendNow.width)
    // The timer counts real seconds of capture, including any recorded during the checks above.
    await timerAt(page, 1)
    await pageWait(page, 500)
    expect(await timer()).toBeGreaterThanOrEqual(1)
    expect(await page.locator('.rec-wave i').count()).toBeGreaterThan(5)
    await page.screenshot({ path: path.join(shots, 'voice-phone-recording.png') })
    await touch('touchEnd')
    await noteArrives(page, before)
    expect(await voiceNotes(page).count()).toBe(before + 1)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await released(page)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: slide up onto the lock, recording carries on after release, Send sends', async () => {
  const { context, page, at, touch, slide } = await phone()
  try {
    const before = await voiceNotes(page).count()
    const timer = await watchTimer(page, 'pointerdown')
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await slide({ x: at.x, y: at.y - 100 })
    await page.getByText('Release to Lock', { exact: true }).waitFor()
    await page.locator('.rec-lock.on').waitFor()
    // The shut lock: the accent square with its ink, centred over Send.
    // (Shut: the accent square that pops in over the pill, the pill fading under it.)
    const [on, send] = await Promise.all(['.rec-lock.on .rec-shut', '.composer .send'].map((s) => page.locator(s).evaluate((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return { mid: r.left + r.width / 2, bg: c.backgroundColor, ink: c.color } })))
    expect(Math.abs(on!.mid - send!.mid)).toBeLessThan(0.5)
    expect(on!.bg).toBe(await page.evaluate(() => { const i = document.createElement('i'); i.style.background = 'var(--accent)'; document.body.append(i); const c = getComputedStyle(i).backgroundColor; i.remove(); return c }))
    await page.screenshot({ path: path.join(shots, 'voice-phone-lock.png') })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    // Locked: the hint and the lock go, the timer keeps counting, nothing is sent yet.
    await page.locator('.rec-lock').waitFor({ state: 'detached' })
    expect(await page.locator('.rec-tip').count()).toBe(0)
    const atRelease = Number((await page.locator('.recording-label .num').textContent())!.slice(2))
    await timerAt(page, atRelease + 1)
    expect(await timer()).toBeGreaterThan(atRelease)
    expect(await voiceNotes(page).count()).toBe(before)
    await page.screenshot({ path: path.join(shots, 'voice-phone-locked.png') })
    await page.getByRole('button', { name: 'Send voice message' }).tap()
    await noteArrives(page, before)
    expect(await voiceNotes(page).count()).toBe(before + 1)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: while held, what the finger moves follows it, as on Discord, and springs back when let go', async () => {
  const { context, page, at, touch, slide } = await phone()
  try {
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await pageWait(page, 350)
    const read = () => page.evaluate(() => {
      const s = (q: string) => document.querySelector<HTMLElement>(q)
      const num = (v: string | undefined) => (v ?? '').split(' ').map((x) => Math.round(parseFloat(x) || 0))
      return { send: num(s('.composer .send')?.style.translate), lock: num(s('.rec-lock')?.style.translate), up: Number(getComputedStyle(s('.rec-up')!).opacity), bin: Number(s('.rec-trash')?.style.scale || 1), label: Number(getComputedStyle(s('.recording-label')!).opacity), lockShown: Number(getComputedStyle(s('.rec-lock')!).opacity) }
    })
    // Up, short of the lock: Send stays put, the lock rises to meet the finger, its chevron fades.
    await slide({ x: at.x, y: at.y - 36 })
    let now = await read()
    expect(now.send.every(v => v === 0)).toBe(true)
    expect(now.lock[1]).toBeLessThan(-6)
    expect(now.up).toBeLessThan(0.7)
    expect(await page.locator('.rec-lock.on').count()).toBe(0)
    await page.screenshot({ path: path.join(shots, 'voice-phone-follow-up.png') })
    // Back down and left, halfway to the bin, as Discord's (X007): Send stays in its place, the
    // timer and waveform stay, the bin grows and the lock gives way.
    const bin = (await page.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const half = { x: (at.x + bin.x + bin.width / 2) / 2, y: at.y }
    await slide(half)
    now = await read()
    expect(now.send.every((v) => v === 0)).toBe(true)
    expect(now.bin).toBeGreaterThan(1.1)
    expect(now.label).toBe(1)
    expect(now.lockShown).toBeLessThan(0.5)
    await page.screenshot({ path: path.join(shots, 'voice-phone-follow-left.png') })
    // Let go there: sent, and everything back where it rests.
    await touch('touchEnd', half)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
    expect(await page.evaluate(() => document.querySelector<HTMLElement>('.composer .mic')!.style.translate)).toBe('')
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: the bin drops a recording, locked or held; a quick tap only says how', async () => {
  const { context, page, at, touch, slide } = await phone()
  try {
    const before = await voiceNotes(page).count()
    // Locked, then the bin.
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    await slide({ x: at.x, y: at.y - 100 })
    await touch('touchEnd', { x: at.x, y: at.y - 100 })
    await page.locator('.rec-lock').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Discard voice message' }).tap()
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
    // Held, slid onto the bin, released.
    await touch('touchStart')
    await page.locator('.recording-label').waitFor()
    // Past the 300 ms the app takes for a tap, on its own clock.
    await pageWait(page, 350)
    const bin = (await page.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const over = { x: bin.x + bin.width / 2, y: bin.y + bin.height / 2 }
    await slide(over)
    await page.getByText('Release to Cancel', { exact: true }).waitFor()
    await touch('touchEnd', over)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    await released(page)
    // A tap records nothing and shows the hint. The app tells a tap from a hold by the time
    // between its own pointer events, so they are stamped in the page and the release follows
    // the touch at once.
    await page.evaluate(() => {
      const w = window as unknown as { tapAt?: number[] }
      w.tapAt = []
      for (const type of ['pointerdown', 'pointerup']) addEventListener(type, () => w.tapAt!.push(performance.now()), { capture: true, once: true })
    })
    await tips(page)
    await Promise.all([touch('touchStart'), touch('touchEnd')])
    await page.getByText('Hold to record, release to send', { exact: true }).waitFor()
    const [down, up] = await page.evaluate(() => (window as unknown as { tapAt: number[] }).tapAt)
    expect(up! - down!).toBeLessThan(300)
    // Long enough on the page's clock for a recording or a send to show, had there been one.
    await pageWait(page, 1500)
    expect(await page.locator('.recording-label').count()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before)
    // The tap's microphone, opened after the finger had gone, was closed too.
    await released(page)
  } finally { await context.close() }
}, 120_000)

// A tap is told from a hold, and a note's length counted, on the page's own clock. Read from the wall
// clock, a clock set forward under the finger (a network time correction; a machine here steps 2 s
// every 32 s) made a hold of a tap, and a minute of a second.
test.skipIf(!ready)('phone: a clock set forward under the finger makes no hold of a tap and no longer note', async () => {
  const { context, page, touch, slide } = await phone()
  try {
    const before = await voiceNotes(page).count()
    // The wall clock, which the test sets forward; the page's own time runs on as it did.
    await page.evaluate(() => {
      const real = Date.now.bind(Date)
      let ahead = 0
      Date.now = () => real() + ahead
      ;(window as unknown as { setForward: (ms: number) => void }).setForward = (ms) => { ahead += ms }
    })
    const setForward = (ms: number) => page.evaluate((ms) => (window as unknown as { setForward: (ms: number) => void }).setForward(ms), ms)
    // A tap, the clock set forward 2 s as the finger lifts (before the app hears the lift): the hint,
    // and nothing recorded.
    await page.evaluate(() => addEventListener('pointerup', () => (window as unknown as { setForward: (ms: number) => void }).setForward(2000), { capture: true, once: true }))
    await tips(page)
    await Promise.all([touch('touchStart'), touch('touchEnd')])
    await page.getByText('Hold to record, release to send', { exact: true }).waitFor({ timeout: 8000 })
    await pageWait(page, 1500)
    expect(await page.locator('.recording-label').count()).toBe(0)
    expect(await voiceNotes(page).count()).toBe(before)
    await released(page)
    // A take, the clock set forward a minute a moment in: its counter goes on from where it was.
    await touch('touchStart')
    await page.locator('.recording-label[aria-busy="false"]').waitFor(SLOW)
    await setForward(60_000)
    await pageWait(page, 700)
    expect(await page.locator('.recording-label .num').textContent()).toMatch(/^0:0\d$/)
    // Dropped in the bin: nothing of it is sent.
    const bin = (await page.getByRole('button', { name: 'Discard voice message' }).boundingBox())!
    const over = { x: bin.x + bin.width / 2, y: bin.y + bin.height / 2 }
    await slide(over)
    await page.getByText('Release to Cancel', { exact: true }).waitFor()
    await touch('touchEnd', over)
    await page.locator('.recording-label').waitFor({ state: 'detached' })
    expect(await voiceNotes(page).count()).toBe(before)
    await released(page)
  } finally { await context.close() }
}, 120_000)

test.skipIf(!ready)('phone: typed text shows the Send square in place of the mic', async () => {
  const { context, page } = await phone()
  try {
    const mic = page.getByRole('button', { name: 'Record a voice message' })
    await mic.waitFor()
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0)
    await page.locator('.composer textarea').fill('On my way')
    const send = page.getByRole('button', { name: 'Send', exact: true })
    await send.waitFor()
    expect(await mic.count()).toBe(0)
    const box = (await send.boundingBox())!
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([36, 36])
    await page.locator('.composer textarea').fill('')
    await mic.waitFor()
  } finally { await context.close() }
})
