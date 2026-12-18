// Phones, as the app: a layer that slides over another (a chat over the list, a panel over the
// chat, the member list) casts a shadow from its edge, and that shadow belongs to it. Filmed
// frame by frame (every animation frame, read in the page) while it leaves: in no frame is the
// shadow stronger than what is left of the layer on the screen allows, and once the layer has
// gone off the screen there is no shadow at all. On his iPhone the chat's shadow stayed on the
// right edge for a moment after the chat had gone (Xipz, item 127): it was worn for the whole
// slide and taken off only once the page had caught up with it.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

// How far the edge shadow reaches past the layer's edge (-12px 0 32px): it may be whole only
// while at least that much of the layer is on the screen.
const REACH = 44

let f: Fold
let chat = ''

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const ch = await f.demo.kimaki.guild.channels.create({ name: 'shadows', parent: f.demo.kimaki.parentId })
  for (let i = 0; i < 14; i++) await ch.send(`Note ${i}\nA second line, so the chat fills the screen.`)
  await ch.send('The last note, a plain place to start a swipe.')
  chat = ch.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function phone(storage: Record<string, string> = {}) {
  const p = await f.page('phone', storage, { touch: true, ios: true })
  // On his phone things move: their motion is what is filmed.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await f.go(p, `#/c/${chat}`)
  await p.locator('.chat-history .message', { hasText: 'The last note' }).waitFor()
  await p.waitForTimeout(600)
  return p
}

type Seen = { name: string; x: number; shadow: number }
type Frame = { t: number; seen: Seen[] }

// Every frame while `act` runs and until nothing has moved for a while: where each layer that can
// cast the edge shadow stands, and how strong a shadow it casts there (its own box-shadow or its
// ::after's, cast to the left, by its colour's alpha against the shadow's own 0.6 and the opacity
// it is drawn at).
async function film(p: Page, act: () => Promise<unknown>): Promise<Frame[]> {
  await p.evaluate(() => {
    const w = window as unknown as { film?: Promise<Frame[]>; acted?: boolean }
    w.acted = false
    w.film = new Promise((done) => {
      const frames: Frame[] = []
      const t0 = performance.now()
      let still = 0
      const cast = (style: CSSStyleDeclaration) => {
        let most = 0
        for (const m of style.boxShadow.matchAll(/rgba?\(([^)]*)\)\s+(-?[\d.]+)px/g)) {
          const alpha = Number(m[1]!.split(',')[3] ?? 1)
          if (Number(m[2]) < 0) most = Math.max(most, alpha / 0.6)
        }
        return most
      }
      const tick = (now: number) => {
        const seen: Seen[] = []
        for (const el of document.querySelectorAll<HTMLElement>('.app > .chat, .app > .side-panel')) {
          const r = el.getBoundingClientRect()
          const after = getComputedStyle(el, '::after')
          seen.push({ name: el.matches('.chat') ? 'chat' : el.matches('.members-panel') ? 'members' : 'panel', x: Math.round(r.left * 10) / 10, shadow: Math.max(cast(getComputedStyle(el)), cast(after) * Number(after.opacity)) })
        }
        const last = frames.at(-1)
        still = last && JSON.stringify(last.seen) === JSON.stringify(seen) ? still + 1 : 0
        frames.push({ t: Math.round(now - t0), seen })
        if ((w.acted && still > 30) || now - t0 > 8000) done(frames)
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  })
  await act()
  await p.evaluate(() => { (window as unknown as { acted: boolean }).acted = true })
  return p.evaluate(() => (window as unknown as { film: Promise<Frame[]> }).film)
}

// What a frame shows that it should not: a shadow stronger than the layer's place allows, which is
// none once the layer is off the screen.
const faults = (frames: Frame[], width: number) =>
  frames.flatMap((fr) => fr.seen.filter((s) => s.shadow > Math.min(1, Math.max(0, width - s.x) / REACH) + 0.02).map((s) => `${fr.t} ms: ${s.name} at x ${s.x} casts ${s.shadow.toFixed(2)}`))

// A finger, as the phone sends it (CDP touch: the page's own touch pipeline).
async function finger(p: Page, from: [number, number]) {
  const cdp = await p.context().newCDPSession(p)
  let at = from
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at[0], y: at[1] }] })
  return {
    async to(next: [number, number], { steps = 10, ms = 300 } = {}) {
      const [x0, y0] = at
      for (let i = 1; i <= steps; i++) {
        await p.waitForTimeout(ms / steps)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((next[0] - x0) * i) / steps, y: y0 + ((next[1] - y0) * i) / steps }] })
      }
      at = next
    },
    lift: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
  }
}
const lastNote = async (p: Page) => {
  const r = (await p.locator('.message', { hasText: 'The last note' }).boundingBox())!
  return Math.round(r.y + r.height / 2)
}
const atList = (p: Page) => p.waitForFunction(() => document.querySelector('.sidebar.open') && document.documentElement.dataset['stack'] === undefined)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!behaviour)(`phone, as the app (${theme}): a chat, a panel and the member list take their edge shadow away with them, in every frame`, async () => {
    const p = await phone(theme === 'dark' ? { theme: 'dark' } : {})
    try {
      const W = await p.evaluate(() => innerWidth)
      const report: string[] = []
      // A swipe back, let go past a third: the rest of the way on the navigation curve.
      const y = await lastNote(p)
      const swipe = await finger(p, [24, y])
      await swipe.to([200, y])
      report.push(...faults(await film(p, async () => { await swipe.to([260, y], { steps: 2, ms: 30 }); await swipe.lift(); await atList(p) }), W).map((s) => `swipe back: ${s}`))
      // Back, tapped.
      await p.locator('.sidebar .channel', { hasText: 'shadows' }).first().tap()
      await p.waitForFunction(() => !document.querySelector('.sidebar.open') && document.documentElement.dataset['stack'] === undefined)
      await p.waitForTimeout(400)
      report.push(...faults(await film(p, async () => { await p.locator('.chat-header .menu').first().tap(); await atList(p) }), W).map((s) => `Back: ${s}`))
      await p.locator('.sidebar .channel', { hasText: 'shadows' }).first().tap()
      await p.waitForFunction(() => !document.querySelector('.sidebar.open') && document.documentElement.dataset['stack'] === undefined)
      await p.waitForTimeout(400)
      // A panel pushed over the chat (Search): Back takes it off, and so does a swipe.
      const search = p.locator('.chat-header [aria-label="Search messages"]:visible').first()
      await search.tap()
      await p.locator('.side-panel').waitFor()
      await p.waitForTimeout(500)
      report.push(...faults(await film(p, async () => { await p.locator('.side-panel .panel-back').tap(); await p.locator('.side-panel').waitFor({ state: 'detached' }) }), W).map((s) => `panel Back: ${s}`))
      await search.tap()
      await p.locator('.side-panel').waitFor()
      await p.waitForTimeout(500)
      const off = await finger(p, [30, 500])
      await off.to([200, 500])
      report.push(...faults(await film(p, async () => { await off.to([260, 500], { steps: 2, ms: 30 }); await off.lift(); await p.locator('.side-panel').waitFor({ state: 'detached' }) }), W).map((s) => `panel swipe: ${s}`))
      await p.waitForTimeout(400)
      // The member list: drawn in from the right, then put away by a swipe right.
      const pull = await finger(p, [340, y])
      await pull.to([60, y])
      await pull.lift()
      await p.waitForFunction(() => document.documentElement.dataset['pull'] === undefined && document.querySelector('.app > .members-panel'))
      await p.waitForTimeout(300)
      const shut = await finger(p, [60, y])
      await shut.to([260, y])
      report.push(...faults(await film(p, async () => { await shut.lift(); await p.locator('.app > .members-panel').waitFor({ state: 'detached' }) }), W).map((s) => `members: ${s}`))
      expect(report).toEqual([])
    } finally { await p.context().close() }
  }, 90_000)

// The strip: every frame of the last 100 ms of a swipe back let go (and the frame after it), as
// drawn. The slide is held at each of those frames by its own clock, so a busy machine cannot
// skip one. Saved when PUSH_SHADOW_STILLS names a folder (the pair for item 127).
const strips = process.env['PUSH_SHADOW_STILLS']
for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!ready || !strips)(`strip of the last 100 ms of a swipe back (${theme})`, async () => {
    const p = await phone(theme === 'dark' ? { theme: 'dark' } : {})
    try {
      const y = await lastNote(p)
      const swipe = await finger(p, [24, y])
      await swipe.to([200, y])
      await swipe.to([260, y], { steps: 2, ms: 30 })
      // The slide that takes over from the finger, held as it starts.
      await p.evaluate(() => {
        const w = window as unknown as { slide?: Animation[] }
        const animate = Element.prototype.animate
        w.slide = []
        Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
          const a = animate.apply(this, args)
          w.slide!.push(a)
          a.pause()
          return a
        }
      })
      await swipe.lift()
      const end = await p.evaluate(() => Math.max(...(window as unknown as { slide: Animation[] }).slide.map((a) => Number(a.effect!.getComputedTiming().endTime))))
      const dir = path.join(strips!, `push-shadow-${theme}`)
      fs.mkdirSync(dir, { recursive: true })
      const files: string[] = []
      for (let t = Math.max(0, end - 100); t <= end + 1000 / 60; t += 1000 / 60) {
        await p.evaluate((t) => { for (const a of (window as unknown as { slide: Animation[] }).slide) a.currentTime = Math.min(t, Number(a.effect!.getComputedTiming().endTime)) }, t)
        const file = path.join(dir, `${String(files.length).padStart(2, '0')}.png`)
        await p.screenshot({ path: file, clip: { x: 0, y: 0, width: 390, height: 844 } })
        files.push(file)
      }
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify({ end, files }))
    } finally { await p.context().close() }
  }, 60_000)
