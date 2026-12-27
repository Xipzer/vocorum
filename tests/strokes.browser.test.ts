// The stroke log (web/src/strokes.ts): what a list did under his wheel or finger, and what happened to it on the
// way, so a glide that ends short on an iPad names what came just before.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { WHYS, type TelemetryBatch, type TelemetryEvent } from '../src/telemetry.ts'
import { WHYS as PAGE_WHYS } from '../web/src/strokes.ts'
import { startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
let id: string
beforeAll(async () => {
  f = await startFold({ motion: true })
  await f.hub.telemetry.set(true)
  const thread = await f.demo.kimaki.threads.create({ name: 'Long one' })
  id = thread.id
  for (let i = 0; i < 40; i++) await thread.send(`Row ${i}. ${'words '.repeat(60)}`)
}, 120_000)
afterAll(() => f?.stop())
beforeEach(() => f.hub.telemetry.erase())

const dir = () => path.join(f.hub.options.paths.root, 'telemetry')
const events = (): TelemetryEvent[] => !fs.existsSync(dir()) ? [] : fs.readdirSync(dir(), { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.jsonl') && !n.endsWith('.hub.jsonl'))
  .flatMap((n) => fs.readFileSync(path.join(dir(), n), 'utf8').split('\n').filter(Boolean)).flatMap((l) => (JSON.parse(l) as TelemetryBatch).events)
const strokes = () => events().filter((e) => e.k === 'wheel-stroke' || e.k === 'touch-stroke')

async function open() {
  const p = await f.page('desktop')
  await f.go(p, `#/c/${id}`)
  const list = p.locator('.chat-history')
  await list.locator('.message').nth(5).waitFor()
  await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === 'on'))
  await p.waitForTimeout(800)
  await list.hover({ position: { x: 300, y: 300 } })
  const told = async (n: number) => {
    await p.waitForTimeout(600)
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await waitFor(() => strokes().length >= n)
    return strokes()
  }
  return { p, list, told }
}

test('the page and the hub have the same words for what can happen to a list', () => {
  expect([...PAGE_WHYS]).toEqual([...WHYS])
})

test('a stroke says what was asked and what the list did', async () => {
  const { p, told } = await open()
  try {
    for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, -60); await p.waitForTimeout(20) }
    const [s, ...more] = await told(1)
    expect(more).toEqual([])
    expect(s).toMatchObject({ k: 'wheel-stroke', v: 'thread', c: 4, ask: -240, dx: 0, dy: -240 })
    expect(s!.n).toMatch(/div\.messages\.chat-history$/)
    expect(s!.down).toBeGreaterThanOrEqual(230)
    expect(s!.moves).toBeGreaterThan(0)
    // The app writes no place under his hand.
    expect(s!.by!.map((b) => b.w)).not.toContain('write')
  } finally { await p.context().close() }
})

// An iPad's strokes came turned by 90 degrees: the list stood still, and the log had no word of why.
test('a stroke that asks only for sideways is kept too', async () => {
  const { p, told } = await open()
  try {
    for (let i = 0; i < 4; i++) { await p.mouse.wheel(90, 0); await p.waitForTimeout(20) }
    const [s, ...more] = await told(1)
    expect(more).toEqual([])
    expect(s).toMatchObject({ k: 'wheel-stroke', c: 4, ask: 0, dx: 360, dy: 0, moves: 0 })
  } finally { await p.context().close() }
})

test("what the iPad's own app says iOS did with a stroke is kept beside it", async () => {
  const { p } = await open()
  try {
    const said = { fine: 1, s: 'end', c: 3, ask: -36, ms: 40, sp: -1.2, dy: -590, tail: 1300, up: 4000, down: 20, sets: 2 }, at = Date.now() - 1500
    await p.evaluate((detail) => void window.dispatchEvent(new CustomEvent('vocorum:native-glide', { detail })), { ...said, at })
    await p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    await waitFor(() => events().some((e) => e.k === 'native-glide'))
    expect(events().find((e) => e.k === 'native-glide')).toMatchObject({ v: 'thread', t: at, ...said })
  } finally { await p.context().close() }
})

test('a stroke he made before he erased is not kept when its glide ends after', async () => {
  const { p } = await open()
  try {
    const say = (ago: number, c: number) => p.evaluate(({ ago, c }) => void window.dispatchEvent(new CustomEvent('vocorum:native-glide', { detail: { at: Date.now() - ago, fine: 1, s: 'end', c, ms: 40, tail: ago - 40 } })), { ago, c })
    const leave = () => p.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
    const heard = p.waitForResponse((r) => r.url().endsWith('/client/telemetry') && r.request().method() === 'POST')
    await say(100, 1)
    await leave()
    await heard
    await f.hub.telemetry.erase()
    await p.waitForTimeout(600)
    await say(1500, 2)
    await say(100, 3)
    await leave()
    await waitFor(() => events().some((e) => e.k === 'native-glide' && e.c === 3))
    expect(events().filter((e) => e.k === 'native-glide').map((e) => e.c)).toEqual([3])
  } finally { await p.context().close() }
})

test('a place written, a height changed and a row taken away on the way are named, with when', async () => {
  const { p, list, told } = await open()
  try {
    const changed = list.evaluate(async (el) => {
      await new Promise<void>((done) => el.addEventListener('scroll', () => done(), { once: true }))
      const room = document.createElement('div')
      room.style.height = '90px'
      el.firstElementChild!.append(room)
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      el.scrollTop = el.scrollTop - 5
    })
    await p.waitForTimeout(100)
    await p.mouse.wheel(0, -200)
    await changed
    const [s] = await told(1)
    const by = Object.fromEntries(s!.by!.map((b) => [b.w, b]))
    for (const why of ['write', 'height', 'rows'] as const) {
      expect(by[why], why).toMatchObject({ c: expect.any(Number) })
      expect(Math.abs(by[why]!.a), why).toBeLessThan(400)
    }
  } finally { await p.context().close() }
})

test('a write of the app names the place in its own scripts that wrote', async () => {
  const { p, list, told } = await open()
  try {
    await p.mouse.wheel(0, -1500)
    const jump = p.getByRole('button', { name: /Jump to present/i }).first()
    await jump.waitFor()
    await p.waitForTimeout(400)
    await f.hub.telemetry.erase()
    await list.hover({ position: { x: 300, y: 300 } })
    // Pressed by the page as the wheel arrives: on a busy computer a press sent from here comes after the stroke has ended.
    await jump.evaluate((el: HTMLElement) => document.addEventListener('wheel', () => el.click(), { once: true, passive: true }))
    await p.mouse.wheel(0, -20)
    const s = (await told(1)).find((e) => e.by?.some((b) => b.w === 'write'))
    const at = s?.by?.find((b) => b.w === 'write')?.at?.[0]
    expect(at?.f).toMatch(/\.js$/)
    const script = fs.readFileSync(path.join(import.meta.dirname, '../web/dist/assets', at!.f!), 'utf8').split('\n')[at!.l - 1]!
    expect(script.slice(at!.c - 40, at!.c + 40)).toMatch(/\.scroll(?:Top|To|By|IntoView)?\b/)
  } finally { await p.context().close() }
})

test.skipIf(process.env['FOLD_ENGINE'] === 'webkit')('a finger that stops a glide and does not move is named', async () => {
  const { p, list, told } = await open()
  try {
    await list.evaluate(async (el) => {
      const row = el.querySelector('.message')!
      const touch = (type: string, y: number) => {
        const touches = type === 'touchend' ? [] : [new Touch({ identifier: 1, target: row, clientX: 300, clientY: y })]
        row.dispatchEvent(new TouchEvent(type, { bubbles: true, touches, changedTouches: touches }))
      }
      const frame = () => new Promise((done) => requestAnimationFrame(done))
      touch('touchstart', 300)
      touch('touchmove', 340)
      touch('touchend', 340)
      for (let n = 0; n < 4; n++) { el.scrollTop -= 20; await frame() }
      touch('touchstart', 300)
      touch('touchend', 300)
    })
    const [s, ...more] = await told(1)
    expect(more).toEqual([])
    expect(s).toMatchObject({ k: 'touch-stroke', c: 1 })
    expect(s!.by!.find((b) => b.w === 'next')).toMatchObject({ c: 1 })
  } finally { await p.context().close() }
})

test('strokes in quick succession are told apart, and the page scrolls as before once recording is off', async () => {
  const { p, list, told } = await open()
  try {
    for (let i = 0; i < 3; i++) { await p.mouse.wheel(0, -80); await p.waitForTimeout(130) }
    expect((await told(3)).map((s) => s.dy)).toEqual([-80, -80, -80])
    await f.hub.telemetry.set(false)
    await waitFor(() => p.evaluate(() => document.documentElement.dataset['recording'] === undefined))
    expect(await list.evaluate((el) => { el.scrollTop = 40; const a = el.scrollTop; el.scrollTo({ top: 70 }); return [a, el.scrollTop, /native code/.test(String(Element.prototype.scrollTo))] })).toEqual([40, 70, true])
  } finally {
    await p.context().close()
    await f.hub.telemetry.set(true)
  }
})
