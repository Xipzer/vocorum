// A finger that holds the mic, and a browser that loses it. On his iPhone (22 Dec, 19:08) the page heard the
// finger leave and the button did not: the padlock and "Release to Lock" stood over a recording nobody held.
// With no finger on the glass a hold is never shown, whatever the browser loses: let go on the lock it goes on
// hands-free, let go on the bar it is sent, on the bin dropped, and an end nobody heard sends and drops nothing.
//
// The touches are made by hand, for both engines: each goes to what lies under the finger, as a browser sends it
// once the button has lost its capture. The app's microphone is a stand-in that opens when told.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { TelemetryBatch } from '../src/telemetry.ts'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Way = { live: number; deaf?: boolean }
type Thumb = { way: Way; calls: string[]; taps: string[]; asked: number[]; down: () => void; to: (dx: number, dy: number) => void; up: (dx?: number, dy?: number) => void; app: (ms: number) => void }
declare global { interface Window { thumb: Thumb } }

function standIn() {
  const calls: string[] = [], taps: string[] = [], asked: number[] = [], tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: any) => Promise<unknown>; transformCallback: (cb: (m: unknown) => void, once?: boolean) => number } }).__TAURI_INTERNALS__
  const base = tauri.invoke, transform = tauri.transformCallback, heard = new Map<number, (m: unknown) => void>()
  tauri.transformCallback = (cb, once) => { const id = transform(cb, once); heard.set(id, cb); return id }
  tauri.invoke = async (cmd, args) => {
    if (cmd === 'haptic') {
      taps.push(args.kind)
      asked.push(Math.round(performance.now()))
      return new Promise((played) => setTimeout(played, 150))
    }
    if (!cmd.startsWith('mic_')) return base(cmd, args)
    calls.push(cmd)
    if (cmd === 'mic_start') setTimeout(() => heard.get(args.news.id)?.({ index: 0, message: { t: 'live' } }), window.thumb.way.live)
    return cmd === 'mic_stop' ? { bytes: 0 } : cmd === 'mic_left' ? { takes: [] } : undefined
  }
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.hasPointerCapture = () => false
  let id = 1, from = { x: 0, y: 0 }, at = from
  const say = (type: string) => {
    const target = document.elementFromPoint(at.x, at.y) ?? document.documentElement
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: 'touch', isPrimary: true, button: type === 'pointermove' ? -1 : 0, clientX: at.x, clientY: at.y }))
  }
  window.thumb = {
    way: { live: 60 }, calls, taps, asked,
    down: () => {
      const b = document.querySelector('.composer .mic')!.getBoundingClientRect()
      id++
      at = from = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      say('pointerdown')
    },
    to: (dx, dy) => { at = { x: from.x + dx, y: from.y + dy }; say('pointermove') },
    // `dx`, `dy`: let go there, with no move told before.
    up: (dx, dy) => { if (dx !== undefined) at = { x: from.x + dx, y: from.y + dy! }; if (!window.thumb.way.deaf) say('pointerup') },
    app: (ms) => window.dispatchEvent(new CustomEvent('vocorum:native-move', { detail: { kind: 'touch', ms, frames: 10, late: 0, longestMs: 8, hz: 120 } })),
  }
}

async function scene(way: Way) {
  const p = await f.page('phone', { theme: 'dark' }, { ios: [...IOS_APP_FEATURES, 'mic', 'haptics'], touch: true })
  await p.addInitScript(standIn)
  await p.addInitScript((w) => { window.thumb.way = w }, way)
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
  return p
}
const slide = async (p: Page, dx: number, dy: number, ms: number) => {
  await p.evaluate(() => window.thumb.down())
  for (let i = 1; i <= 4; i++) {
    await p.waitForTimeout(ms / 4)
    await p.evaluate(([x, y]) => window.thumb.to(x!, y!), [dx * i / 4, dy * i / 4])
  }
}
const shown = (p: Page) => p.evaluate(() => ({ padlock: !!document.querySelector('.rec-lock'), tip: document.querySelector('.rec-tip')?.textContent ?? null, recording: !!document.querySelector('.recording-label') }))
const FREE = { padlock: false, tip: null, recording: true }
const calls = (p: Page) => p.evaluate(() => window.thumb.calls.filter((c) => c === 'mic_stop' || c === 'mic_cancel'))
const locks = (p: Page) => p.evaluate(() => (window as unknown as { perfLog(): { feel: Array<{ kind: string }> } }).perfLog().feel.filter((r) => r.kind === 'mic-lock').length)
const bin = (p: Page) => p.locator('.rec-trash').click()
const live = (p: Page) => p.locator('.recording-label[aria-busy=false]').waitFor({ timeout: 5000 })

test.skipIf(!behaviour)('the button loses the finger: the lift still counts where it is, on the lock, the bar and the bin', async () => {
  const p = await scene({ live: 700 })
  try {
    // His three slides: up while the microphone opens, the bin, and up again at once, short and fast.
    await slide(p, -25, -300, 400)
    await p.evaluate(() => window.thumb.up())
    expect(await shown(p)).toEqual(FREE)
    await live(p)
    expect(await shown(p)).toEqual(FREE)
    await bin(p)
    await p.evaluate(() => { window.thumb.way.live = 40 })
    await slide(p, -7, -198, 200)
    await live(p)
    expect((await shown(p)).tip).toBe('Release to Lock')
    // The padlock follows the finger that is no longer the button's.
    expect(await p.locator('.rec-lock').evaluate((el: HTMLElement) => el.style.translate)).toBe('0px -24px')
    await p.evaluate(() => window.thumb.up())
    expect(await shown(p)).toEqual(FREE)
    expect(await p.locator('.composer .mic').getAttribute('data-rising')).toBeNull()
    // Each lock is in his device's log, the one let go before the microphone had opened too.
    await expect.poll(() => locks(p)).toBe(2)
    expect(await calls(p)).toEqual(['mic_cancel'])
    await bin(p)
    // Let go on the bar: sent. Slid past the bin's line: dropped.
    await slide(p, -4, -6, 500)
    await p.evaluate(() => window.thumb.up())
    await expect.poll(() => calls(p)).toEqual(['mic_cancel', 'mic_cancel', 'mic_stop'])
    await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
    await slide(p, -340, -4, 500)
    await p.evaluate(() => window.thumb.up())
    await expect.poll(() => calls(p)).toEqual(['mic_cancel', 'mic_cancel', 'mic_stop', 'mic_cancel'])
    expect(await shown(p)).toMatchObject({ padlock: false, recording: false })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('no word of the finger at all: the app saying it left, or the next finger, ends the hold and the recording goes on', async () => {
  const p = await scene({ live: 40, deaf: true })
  try {
    // On the lock, and on the bar: hands-free both times, neither sent nor dropped.
    for (const up of [-198, -4]) {
      await slide(p, -4, up, 400)
      await live(p)
      await p.evaluate(() => window.thumb.app(420))
      await expect.poll(() => shown(p), { timeout: 2000 }).toEqual(FREE)
      expect((await calls(p)).filter((c) => c === 'mic_stop')).toEqual([])
      await bin(p)
    }
    // The end of the touch before, told just after the next press, is not this finger's.
    await p.evaluate(() => { window.thumb.down(); window.thumb.app(30) })
    await p.waitForTimeout(700)
    expect((await shown(p)).tip).toBe('Release to Send')
    // The next finger, a real one on Send: the hold is over as it lands, and the tap sends.
    await p.locator('.composer .mic.send').tap()
    await expect.poll(async () => (await calls(p)).filter((c) => c === 'mic_stop').length).toBe(1)
    expect(await shown(p)).toMatchObject({ padlock: false, recording: false })
  } finally { await p.context().close() }
}, 60_000)

// Xipz, 23 Dec: "the voice memo haptics seem to stop after the first one". What the page asks for, each time; iOS's part
// (it mutes them while a microphone is open, unless told not to) is the app's (Mic.swift).
test.skipIf(!behaviour)('ten voice notes in a row: every hold, lock and bin asks for its tap, also one too fast to be seen on the lock', async () => {
  const p = await scene({ live: 40 })
  const taps = () => p.evaluate(() => window.thumb.taps.splice(0)), all: string[] = []
  try {
    await expect.poll(() => p.evaluate(() => document.documentElement.dataset['recording'])).toBe('on')
    await taps()
    await p.evaluate(() => { window.thumb.asked.length = 0 })
    for (let n = 0; n < 10; n++) {
      const how = (['fast', 'locked', 'binned', 'short'] as const)[n % 4]!, said = `${n + 1}: ${how}`
      if (how === 'short' || how === 'fast') {
        await p.evaluate(() => window.thumb.down())
        await p.waitForTimeout(80)
        await p.evaluate((fast) => fast ? window.thumb.up(-7, -198) : window.thumb.up(), how === 'fast')
      } else {
        await slide(p, how === 'binned' ? -340 : -7, how === 'binned' ? -4 : -198, 400)
        await p.evaluate(() => window.thumb.up())
      }
      if (how === 'locked' || how === 'fast') {
        await live(p)
        await bin(p)
      }
      await p.getByRole('button', { name: 'Record a voice message' }).waitFor()
      const want = { locked: ['medium', 'medium', 'light'], fast: ['medium', 'medium', 'light'], binned: ['medium', 'light'], short: ['medium'] }[how]
      expect(await taps(), said).toEqual(want)
      all.push(...want)
    }
    // Each is in his device's log, with how long the app took to play it.
    await p.waitForTimeout(400)
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    const dir = path.join(f.hub.options.paths.root, 'telemetry')
    const kept = () => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.jsonl')).flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean))
      .flatMap((line) => (JSON.parse(line) as TelemetryBatch).events).filter((e) => e.k === 'haptic')
    await expect.poll(() => kept().map((e) => e.s)).toEqual(all)
    expect(kept().every((e) => typeof e.ms === 'number')).toBe(true)
    // Kept at the moment it was asked for, not when it had been played.
    const asked = await p.evaluate(() => window.thumb.asked)
    expect(kept().filter((e, i) => Math.abs(e.m - asked[i]!) > 40)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
