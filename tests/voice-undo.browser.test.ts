// A voice message thrown away by a wrong press comes back. The bin, a slide left and Escape end it at once and ask
// nothing, as before; from two seconds on the notice offers Undo, which puts it into the box as an unsent note.
// The iPhone's microphone is a stand-in here (app-mic.ts), so both engines record; the page's own is Chromium's.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import { MessageFlags } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, IOS_APP_FEATURES, soundless, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Hand = { calls: string[]; given: Record<string, number>; down: () => void; to: (dx: number, dy: number) => void; up: () => void }
declare global { interface Window { spoken: Hand; sizes: Map<string, number> } }

function app() {
  const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: any) => Promise<unknown>; transformCallback: (cb: (m: unknown) => void, once?: boolean) => number } }).__TAURI_INTERNALS__
  const base = tauri.invoke, transform = tauri.transformCallback, heard = new Map<number, (m: unknown) => void>(), calls: string[] = [], given: Record<string, number> = {}, ends = new Map<string, () => void>()
  tauri.transformCallback = (cb, once) => { const id = transform(cb, once); heard.set(id, cb); return id }
  tauri.invoke = async (cmd, args) => {
    if (!cmd.startsWith('mic_')) return base(cmd, args)
    calls.push(cmd)
    const nonce = args?.nonce as string
    if (cmd === 'mic_start') {
      let i = 0
      const say = (message: unknown) => heard.get(args.news.id)?.({ index: i++, message })
      setTimeout(() => say({ t: 'live' }), 40)
      const pieces = setInterval(() => {
        const at = given[nonce] ?? 0
        given[nonce] = at + 2000
        say({ t: 'data', seq: i, at, bytes: btoa(String.fromCharCode(...Array.from({ length: 2000 }, (_, k) => (at + k) % 251))) })
        say({ t: 'level', v: .2 })
      }, 100)
      ends.set(nonce, () => clearInterval(pieces))
      return
    }
    if (cmd === 'mic_stop' || cmd === 'mic_cancel') ends.get(nonce)?.()
    return cmd === 'mic_stop' ? { bytes: given[nonce] } : cmd === 'mic_left' ? { takes: [] } : undefined
  }
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.hasPointerCapture = () => false
  let id = 1, from = { x: 0, y: 0 }, at = from
  const say = (type: string) => (document.elementFromPoint(at.x, at.y) ?? document.documentElement)
    .dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: 'touch', isPrimary: true, button: type === 'pointermove' ? -1 : 0, clientX: at.x, clientY: at.y }))
  window.spoken = {
    calls, given,
    down: () => {
      const b = document.querySelector('.composer .mic')!.getBoundingClientRect()
      id++
      at = from = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      say('pointerdown')
    },
    to: (dx, dy) => { at = { x: from.x + dx, y: from.y + dy }; say('pointermove') },
    up: () => { say('pointerup') },
  }
}

const SIZES = { phone: 'phone', 'an iPad': { width: 1180, height: 820 } } as const
async function open(size: keyof typeof SIZES) {
  const p = await f.page(SIZES[size], { theme: 'dark' }, { ios: [...IOS_APP_FEATURES, 'mic'], touch: true })
  await soundless(p.context())
  await p.addInitScript(app)
  await p.addInitScript(sized)
  const sent: Array<{ voice?: boolean; nonce?: string; message_reference?: { message_id: string } }> = []
  await p.route(/\/channels\/\d+\/messages(\/when-uploaded)?$/, async (r) => {
    const said = r.request().method() === 'POST' ? r.request().postDataJSON() : null
    if (said && !sent.some((s) => s.nonce === said.nonce)) sent.push(said)
    await r.continue()
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await mic(p).waitFor()
  return { p, sent }
}
const mic = (p: Page) => p.getByRole('button', { name: 'Record a voice message' })
const bar = (p: Page) => p.locator('.recording-label')
const bin = (p: Page) => p.getByRole('button', { name: 'Discard voice message' })
const undo = (p: Page) => p.locator('.snackbar', { hasText: 'Recording discarded' }).getByRole('button', { name: 'Undo' })
const kept = (p: Page) => p.locator('.voice-recovery', { hasText: 'Voice note not sent' })
const spoke = async (p: Page, seconds: number) => {
  await expect.poll(() => bar(p).locator('.num').innerText(), { timeout: 20_000 }).toBe(`0:0${seconds}`)
  await p.waitForTimeout(150)
}
const handsFree = async (p: Page) => { await mic(p).focus(); await p.keyboard.press('Enter'); await bar(p).waitFor() }
/** What Save Audio would give. The app's own rules let no page read a blob's address. */
const sized = () => { const made = URL.createObjectURL, sizes = window.sizes = new Map<string, number>(); URL.createObjectURL = (o) => { const url = made(o); if (o instanceof Blob) sizes.set(url, o.size); return url } }
const bytes = (p: Page) => p.locator('.voice-recovery a[download]').evaluate((a) => window.sizes.get((a as HTMLAnchorElement).href))
const still = async (p: Page, name: string) => {
  const dir = process.env['HUB_SCREENSHOTS']
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await p.waitForTimeout(400)
  await p.screenshot({ path: path.join(dir, `${engine}-${name}.png`) })
}
/** The notice lies over nothing he is about to press. */
const clear = (p: Page) => p.evaluate(() => {
  const n = document.querySelector('.snackbar')!.getBoundingClientRect(), b = document.querySelector('.composer')!.getBoundingClientRect()
  return n.bottom <= b.top + 1 || n.top >= b.bottom - 1
})

for (const size of ['phone', 'an iPad'] as const) for (const way of ['the bin', 'a slide left'] as const) test.skipIf(!behaviour)(`${size}, ${way}: Undo puts the whole recording into the box, and it goes from there`, async () => {
  const { p, sent } = await open(size)
  try {
    // What it answers is beside it still.
    const row = p.locator('.message', { hasText: 'Fix the footer that goes missing' }).first(), answers = (await row.getAttribute('id'))!.replace('m-', '')
    await row.evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })))
    await p.getByRole('menuitem', { name: 'Reply' }).or(p.locator('.sheet').getByRole('button', { name: 'Reply' })).first().tap()
    await p.locator('.reply-bar').waitFor()
    if (way === 'the bin') {
      await handsFree(p)
      await spoke(p, 3)
      await bin(p).tap()
    } else {
      await p.evaluate(() => window.spoken.down())
      await spoke(p, 3)
      const far = await p.evaluate(() => { const m = document.querySelector('.composer .mic, .composer .send')!.getBoundingClientRect(), b = document.querySelector('.rec-trash')!.getBoundingClientRect(); return b.x - m.x })
      for (let i = 1; i <= 6; i++) { await p.evaluate((dx) => window.spoken.to(dx, 0), far * i / 6); await p.waitForTimeout(16) }
      await p.evaluate(() => window.spoken.up())
    }
    // At once, and with no question.
    await bar(p).waitFor({ state: 'detached' })
    expect(await p.locator('.sheet, [role=dialog]').count()).toBe(0)
    await undo(p).waitFor()
    await p.waitForTimeout(400)
    expect(await clear(p)).toBe(true)
    await still(p, `${size}-${way}-notice`)
    await undo(p).tap()
    await kept(p).waitFor()
    await still(p, `${size}-${way}-back`)
    const given = await p.evaluate(() => Object.values(window.spoken.given)[0]!)
    expect(await bytes(p)).toBe(given)
    expect(sent).toEqual([])
    // It is on the device again: the app ended now takes nothing.
    await p.reload()
    await kept(p).waitFor()
    await p.locator('.reply-bar').waitFor()
    expect(await bytes(p)).toBe(given)
    await kept(p).getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toMatchObject({ voice: true, message_reference: { message_id: answers } })
    await kept(p).waitFor({ state: 'detached' })
    await p.locator('.reply-bar').waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('without Undo it is gone: from the device, from the app and after a start; a slip of the finger offers none', async () => {
  const { p, sent } = await open('phone')
  try {
    await handsFree(p)
    await spoke(p, 1)
    await bin(p).tap()
    await bar(p).waitFor({ state: 'detached' })
    await p.waitForTimeout(700)
    expect(await undo(p).count()).toBe(0)
    expect(await p.evaluate(() => window.spoken.calls.filter((c) => c !== 'mic_left'))).toEqual(['mic_start', 'mic_cancel', 'mic_have'])
    await handsFree(p)
    await spoke(p, 2)
    await bin(p).tap()
    await undo(p).waitFor()
    await expect.poll(() => p.evaluate(() => window.spoken.calls.filter((c) => c !== 'mic_left').slice(3))).toEqual(['mic_start', 'mic_stop', 'mic_have'])
    await undo(p).waitFor({ state: 'detached', timeout: 12_000 })
    await p.reload()
    await mic(p).waitFor()
    await p.waitForTimeout(800)
    expect(await kept(p).count()).toBe(0)
    expect(sent).toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('he records again at once: Undo gives the first back under the second, and each goes as one message', async () => {
  const { p, sent } = await open('phone')
  try {
    await handsFree(p)
    await spoke(p, 2)
    await bin(p).tap()
    await handsFree(p)
    await undo(p).tap()
    await p.waitForTimeout(500)
    await spoke(p, 2)
    await still(p, 'phone-second')
    await p.getByRole('button', { name: 'Send voice message' }).tap()
    await expect.poll(() => sent.length).toBe(1)
    await kept(p).waitFor()
    await kept(p).getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => sent.length).toBe(2)
    expect(sent.map((s) => s.voice)).toEqual([true, true])
    await kept(p).waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 90_000)

for (const files of [false, true]) test.skipIf(!behaviour)(`Delete on a voice message that was not sent${files ? ', with a picture' : ''}: Undo puts it into the box, whole, and it goes once`, async () => {
  const { p, sent } = await open('phone')
  try {
    let refuse = true
    await p.route(/\/channels\/\d+\/messages(\/when-uploaded)?$/, (r) => (refuse && r.request().method() === 'POST' ? r.fulfill({ status: 500, json: { error: 'Not now' } }) : r.fallback()))
    if (files) {
      await p.locator('.composer > input[type=file]').first().setInputFiles(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
      await p.locator('.upload-thumb:not(.busy)').waitFor()
    }
    await handsFree(p)
    await spoke(p, 2)
    await p.getByRole('button', { name: 'Send voice message' }).tap()
    const row = p.locator('.message.unsent')
    await row.locator('.error-row').waitFor({ timeout: 20_000 })
    const given = await p.evaluate(() => Object.values(window.spoken.given)[0]!)
    await row.getByRole('button', { name: 'Delete' }).tap()
    await row.waitFor({ state: 'detached' })
    await p.locator('.snackbar', { hasText: 'Message deleted' }).getByRole('button', { name: 'Undo' }).tap()
    await kept(p).waitFor()
    expect(await bytes(p)).toBe(given)
    expect(await p.locator('.upload-thumb:not(.leaving)').count()).toBe(files ? 1 : 0)
    await p.waitForTimeout(1000)
    expect([sent.length, await row.count()]).toEqual([0, 0])
    refuse = false
    await p.reload()
    await kept(p).waitFor()
    expect(await bytes(p)).toBe(given)
    await kept(p).getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]!.voice).toBe(true)
    await kept(p).waitFor({ state: 'detached' })
    await p.waitForTimeout(1000)
    expect([sent.length, await p.locator('.upload-thumb:not(.leaving)').count()]).toEqual([1, 0])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('Delete on a voice message the hub had, its answer lost: he hears so once it can be asked, and none waits in the box to go a second time', async () => {
  const { p } = await open('phone')
  try {
    // The hub takes it, and is away before its answer is here. One who sends himself what waits has Delete at such a row.
    await p.evaluate(() => localStorage.setItem('send:hold', '1'))
    let away = false
    const lines = new Set<() => Promise<void>>()
    await p.routeWebSocket(/./, (line) => {
      if (away) return void line.close()
      line.connectToServer()
      lines.add(() => line.close())
    })
    await p.route(/\/client\//, async (r) => {
      if (away) return r.abort('connectionreset')
      if (r.request().method() !== 'POST' || !/\/channels\/\d+\/messages(\/when-uploaded)?$/.test(r.request().url())) return r.fallback()
      away = true
      for (const close of lines) await close()
      expect((await r.fetch()).ok()).toBe(true)
      await r.abort('connectionreset')
    })
    await p.reload()
    await mic(p).waitFor()
    const voices = async () => (await f.demo.thread.messages.fetch({ limit: 50, cache: false })).filter((m) => m.flags.has(MessageFlags.IsVoiceMessage)).size
    const before = await voices()
    await handsFree(p)
    await spoke(p, 2)
    await p.getByRole('button', { name: 'Send voice message' }).tap()
    const row = p.locator('.message:is(.unsent, .waiting)'), again = p.locator('.snackbar', { hasText: 'Message deleted' }).getByRole('button', { name: 'Undo' })
    // On a phone the row says that it waits, and held it offers the rest.
    await row.locator('.send-waiting').waitFor({ timeout: 30_000 })
    await p.waitForTimeout(1500)
    await row.evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })))
    await p.locator('.sheet').getByRole('button', { name: 'Delete' }).or(p.getByRole('menuitem', { name: 'Delete' })).first().tap()
    await again.waitFor()
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(voices).toBe(before + 1)
    // Said as soon as the hub can say it, in place of the Undo.
    await p.getByText('It was already sent').first().waitFor()
    expect(await again.count()).toBe(0)
    await p.waitForTimeout(500)
    expect([await kept(p).count(), await voices()]).toEqual([0, before + 1])
  } finally { await p.context().close() }
}, 60_000)

for (const act of ['Delete', 'Retry'] as const) test.skipIf(!behaviour)(`a voice message that waits for the hub: ${act} in a menu that stood open over a few tries does it at the first press`, async () => {
  const { p } = await open('phone')
  try {
    let away = false, posts = 0
    const lines = new Set<() => Promise<void>>()
    await p.routeWebSocket(/./, (line) => {
      if (away) return void line.close()
      line.connectToServer()
      lines.add(() => line.close())
    })
    await p.route(/\/client\//, async (r) => {
      if (away && r.request().method() === 'POST') posts++
      await (away ? r.abort('connectionreset') : r.fallback())
    })
    await p.reload()
    await mic(p).waitFor()
    away = true
    for (const close of lines) await close()
    await handsFree(p)
    await spoke(p, 2)
    await p.getByRole('button', { name: 'Send voice message' }).tap()
    const row = p.locator('.message.waiting')
    await row.locator('.send-waiting').waitFor({ timeout: 30_000 })
    await row.evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 })))
    const item = p.locator('.sheet').getByRole('button', { name: act }).or(p.getByRole('menuitem', { name: act })).first()
    await item.waitFor()
    // It goes again by itself meanwhile, and is written anew each time.
    await p.waitForTimeout(6000)
    const before = posts
    await item.tap()
    if (act === 'Delete') {
      await row.waitFor({ state: 'detached' })
      await p.locator('.snackbar', { hasText: 'Message deleted' }).getByRole('button', { name: 'Undo' }).waitFor()
    } else await expect.poll(() => posts, { timeout: 2000 }).toBeGreaterThan(before)
    expect(await p.getByText('changed since it was shown').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'an iPad'] as const) test.skipIf(!behaviour)(`${size}: the microphone held again under "Recording discarded" shows its hint and lock whole, and Undo is there after it`, async () => {
  const { p } = await open(size)
  try {
    await handsFree(p)
    await spoke(p, 2)
    await bin(p).tap()
    await undo(p).waitFor()
    // It has slid in, off the microphone.
    await expect.poll(() => clear(p)).toBe(true)
    await p.evaluate(() => window.spoken.down())
    await p.locator('.rec-tip').waitFor()
    const over = () => p.evaluate(() => {
      const n = document.querySelector('.snackbar')
      if (!n?.checkVisibility({ visibilityProperty: true })) return []
      const b = n.getBoundingClientRect()
      return ['.rec-tip', '.rec-pill'].filter((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return r.top < b.bottom && r.bottom > b.top })
    })
    expect(await over()).toEqual([])
    // Longer than a notice stays: its time waits with it.
    await p.waitForTimeout(9000)
    expect(await over()).toEqual([])
    await p.evaluate(() => { window.spoken.to(0, -120); window.spoken.up() })
    await p.locator('.rec-tip').waitFor({ state: 'detached' })
    await undo(p).waitFor({ timeout: 1000 })
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['phone', 'an iPad'] as const) test.skipIf(!behaviour)(`${size}: a notice that slides in over the microphone takes no press meant for it, and Undo works once it stands`, async () => {
  const { p } = await open(size)
  try {
    await handsFree(p)
    await spoke(p, 2)
    // Held at its first moment, when it lies over the microphone.
    await p.evaluate(() => new MutationObserver((_, seen) => {
      const slide = document.querySelector('.snackbar')?.getAnimations()[0]
      if (!slide) return
      seen.disconnect()
      slide.pause()
      slide.currentTime = 1
    }).observe(document.body, { childList: true, subtree: true }))
    await bin(p).tap()
    await mic(p).waitFor()
    await p.locator('.snackbar').waitFor()
    const at = await p.evaluate(() => {
      const m = document.querySelector('.composer .mic')!.getBoundingClientRect(), n = document.querySelector('.snackbar')!.getBoundingClientRect()
      const x = m.left + m.width / 2, y = Math.max(m.top, n.top) + 3
      return { over: n.top < y && n.bottom > y, mic: Boolean(document.elementFromPoint(x, y)?.closest('.mic')) }
    })
    expect(at).toEqual({ over: true, mic: true })
    await p.evaluate(() => document.querySelector('.snackbar')!.getAnimations()[0]!.finish())
    await undo(p).tap()
    await kept(p).waitFor()
  } finally { await p.context().close() }
}, 60_000)

// This WebKit has no microphone for the page.
test.skipIf(!behaviour || engine === 'webkit')('on a computer: Escape, Undo, and the note stands in its own chat also when he has gone on', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.context().addInitScript(sized)
    await p.context().addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext(), sound = audio.createOscillator(), out = audio.createMediaStreamDestination()
        sound.connect(out)
        sound.start()
        await audio.resume()
        return out.stream
      }
    })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await handsFree(p)
    await spoke(p, 3)
    await p.keyboard.press('Escape')
    await undo(p).waitFor()
    await still(p, 'desktop-notice')
    // It comes from below: where it has come to rest.
    await expect.poll(() => clear(p)).toBe(true)
    await undo(p).click()
    await kept(p).waitFor()
    expect(await bytes(p)).toBeGreaterThan(5000)
    await kept(p).getByRole('button', { name: 'Discard' }).click()
    await p.getByRole('menuitem', { name: 'Discard' }).or(p.locator('.sheet button', { hasText: 'Discard' })).first().click()
    await kept(p).waitFor({ state: 'detached' })

    await handsFree(p)
    await spoke(p, 2)
    await p.keyboard.press('Escape')
    await undo(p).waitFor()
    await f.go(p, `#/c/${f.demo.website.id}`)
    await undo(p).click()
    await p.waitForTimeout(500)
    expect(await kept(p).count()).toBe(0)
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await kept(p).waitFor()
  } finally { await p.context().close() }
}, 90_000)
