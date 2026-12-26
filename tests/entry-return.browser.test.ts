// Returning to a chat the phone kept mounted under the list: by a link, a message link, or after the
// app was away. Synthetic threads on a test hub; the phone opened as the iPhone app (keyboard overlay).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, startFold, type Fold, engine } from './fold-kit.ts'
import { scrollRest } from './touch-kit.ts'

let f: Fold
let n = 0
const proof = process.env['ENTRY_PROOF']
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const line = (label: string) => `${label}\nThe second line of ${label}.`
type View = { first: string | null; offset: number; bottom: number; newest: boolean; present: number; hidden: boolean; reach: boolean; aim: boolean }
// `aim`: the message a link led to (none: the newest) is in view, wholly or in part.
const view = (p: Page, newest: string, aim = newest) => p.evaluate(([newest, aim]) => {
  const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')
  if (!el) return null
  const box = el.getBoundingClientRect()
  const rows = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
  const first = rows.find((r) => r.getBoundingClientRect().bottom > box.top + 1)
  const last = document.getElementById(`m-${newest}`)?.getBoundingClientRect()
  return {
    first: first?.id.slice(2) ?? null, offset: first ? Math.round(first.getBoundingClientRect().top - box.top) : 0,
    bottom: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
    newest: Boolean(last && last.top >= box.top - 1 && last.bottom <= box.bottom + 1),
    present: document.querySelectorAll('.app > .chat .present-button').length,
    hidden: el.closest('[aria-hidden="true"]') !== null,
    // What a finger at the middle of the history lands on: the chat, not a list or panel over it.
    reach: el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
    aim: (() => { const a = document.getElementById(`m-${aim}`)?.getBoundingClientRect(); return Boolean(a && a.top < box.bottom && a.bottom > box.top) })(),
  }
}, [newest, aim] as const) as Promise<View | null>

async function touch(p: Page, dy: number, steps = 1) {
  const box = await p.locator('.app > .chat .chat-history').boundingBox().catch(() => null)
  if (!box) return
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / steps }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}
const settle = (p: Page, ms = 500) => p.waitForTimeout(ms)
// What he sees once the list has stopped: a smooth scroll on a slow page outlasts any pause.
const rest = (p: Page) => scrollRest(p, '.app > .chat .chat-history')
async function visibility(p: Page, state: 'hidden' | 'visible') {
  await p.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    if (state === 'hidden') window.dispatchEvent(new Event('blur'))
    else window.dispatchEvent(new Event('focus'))
  }, state)
}
// Every frame from the entry until `ms` after: the first frame the chat is shown and what it shows.
async function film(p: Page, newest: string, ms: number) {
  await p.evaluate(([newest, ms]) => {
    const w = window as unknown as { filmed: Promise<unknown> }
    w.filmed = new Promise((done) => {
      const out: unknown[] = []
      let start = 0
      const tick = (t: number) => {
        start ||= t
        const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')
        if (el && !el.closest('[aria-hidden="true"]')) {
          const box = el.getBoundingClientRect()
          const first = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].find((r) => r.getBoundingClientRect().bottom > box.top + 1)
          const last = document.getElementById(`m-${newest}`)?.getBoundingClientRect()
          // The mark a link's message gets lasts two seconds of the clock (Chat.tsx), however slowly the
          // page draws: it is looked for in these frames, not at whatever moment the list comes to rest.
          const mark = el.querySelector('.highlight'), h = mark?.getBoundingClientRect()
          out.push({ t: Math.round(t - start), first: first?.id.slice(2), bottom: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), newest: Boolean(last && last.bottom <= box.bottom + 1 && last.top >= box.top - 1), marked: h && h.top < box.bottom && h.bottom > box.top ? mark!.id.slice(2) : null })
        }
        if (t - start > (ms as number)) return done(out)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }, [newest, ms] as const)
}
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { filmed: Promise<Array<{ t: number; first: string; bottom: number; newest: boolean; marked: string | null }>> }).filmed)

type Entry = 'notify-panel' | 'cold' | 'cold-message' | 'notify' | 'notify-message' | 'message' | 'resume' | 'row' | 'stay'
type Place = 'end' | 'moved'
async function journey(theme: string, place: Place, entry: Entry) {
  const th = await f.demo.kimaki.threads.create({ name: `Return ${++n}` })
  const sent = []
  for (let i = 0; i < 40; i++) sent.push(await th.send(line(`Before ${i}`)))
  const p = await f.page('phone', theme === 'dark' ? { theme: 'dark' } : {}, { ios: true })
  const log: Record<string, unknown> = { theme, place, entry }
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id], { timeout: 15_000 }).toBe(sent.at(-1)!.id)
    await settle(p)
    if (place === 'moved') {
      for (let i = 0; i < 3; i++) await touch(p, 260, 8)
      await settle(p, 800)
    }
    const left = await view(p, sent.at(-1)!.id)
    log['left'] = left
    if (entry !== 'stay') await p.locator('.chat-header .menu').tap()
    const row = p.locator(`.sidebar.open [data-nav="${th.id}"]`).first()
    if (entry !== 'stay') await row.waitFor()
    await settle(p, 400)
    if (entry === 'resume') await visibility(p, 'hidden')
    const away = []
    for (let i = 0; i < 6; i++) away.push(await th.send(line(`Away ${i}`)))
    const newest = away.at(-1)!.id
    // A page nobody sees has them, and draws them as he comes back (Store.endsLater).
    if (entry === 'resume') await p.waitForTimeout(1500)
    else await p.locator(`#m-${newest}`).waitFor({ state: 'attached' })
    await settle(p, 300)
    log['hidden'] = await view(p, newest)
    const errors: string[] = []
    p.on('pageerror', (e) => errors.push(e.message))
    if (entry.startsWith('cold')) {
      await p.goto(`${f.origin}/?channel=${th.id}${entry === 'cold-message' ? `&message=${sent[12]!.id}` : ''}`)
      await p.locator('.app > .chat .chat-history [id^="m-"]').first().waitFor({ state: 'attached' }).catch(() => {})
    }
    await film(p, newest, 900)
    const tapped = (m: string | null) => p.evaluate(([id, m]) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'notification-click', channel_id: id, message_id: m } })), [th.id, m] as const)
    if (entry === 'notify-panel') {
      await p.evaluate(() => { location.hash = '#/inbox' })
      await settle(p, 500)
      log['panel'] = await view(p, newest)
    }
    if (entry === 'notify' || entry === 'notify-panel') await tapped(null)
    else if (entry === 'notify-message') await tapped(sent[12]!.id)
    else if (entry === 'stay') await settle(p, 0)
    else if (entry === 'message') await p.evaluate(([id, m]) => { location.hash = `#/c/${id}/${m}` }, [th.id, sent[12]!.id])
    else if (entry === 'resume') { await visibility(p, 'visible'); await row.tap() }
    else if (!entry.startsWith('cold')) await row.tap()
    const frames = await filmed(p)
    await rest(p)
    log['scrollTop'] = await p.locator('.app > .chat .chat-history').evaluate((el) => el.scrollTop).catch(() => null)
    log['firstFrame'] = frames[0] ?? null
    log['moves'] = frames.filter((fr, i) => i && (fr.first !== frames[i - 1]!.first || fr.bottom !== frames[i - 1]!.bottom)).length
    const aim = entry.endsWith('message') ? sent[12]!.id : newest
    log['entered'] = await view(p, newest, aim)
    await touch(p, 0)
    await settle(p, 250)
    log['contact'] = await view(p, newest, aim)
    await touch(p, 6, 2)
    await settle(p, 400)
    await rest(p)
    log['swipe'] = await view(p, newest, aim)
    log['swipeTop'] = await p.locator('.app > .chat .chat-history').evaluate((el) => el.scrollTop).catch(() => null)
    const present = p.locator('.app > .chat .present-button')
    if (await present.count()) {
      // First: the box is tapped and the keyboard rises as he taps Jump to present.
      await p.locator('.app > .chat textarea').first().focus()
      const kb = appKeyboard(p, 336)
      await present.tap()
      await kb
      await settle(p, 900)
      await rest(p)
      log['present1'] = await view(p, newest)
      // He moves up by hand, then the second Jump to present while the window changes height.
      for (let i = 0; i < 2; i++) await touch(p, 260, 8)
      await settle(p, 700)
      await rest(p)
      // Further, up to four more, until the button shows: how far a raw swipe flings varies with how
      // slowly the page reads it.
      for (let i = 0; i < 4 && !(await present.count()); i++) {
        await touch(p, 260, 8)
        await settle(p, 700)
        await rest(p)
      }
      log['movedAgain'] = await view(p, newest)
      if (await present.count()) {
        await appKeyboard(p, 0)
        await p.setViewportSize({ width: 390, height: 760 })
        await present.tap()
        await p.setViewportSize({ width: 390, height: 844 })
        await settle(p, 900)
        await rest(p)
        log['present2'] = await view(p, newest)
      } else log['present2'] = 'no button'
    }
    log['errors'] = errors
    log['readAt'] = (await f.hub.store.readState(f.owner))[th.id] === newest ? 'newest' : (await f.hub.store.readState(f.owner))[th.id] === sent.at(-1)!.id ? 'before' : 'other'
    console.log('ENTRY ' + JSON.stringify(log))
    if (proof) fs.writeFileSync(path.join(proof, `${theme}-${place}-${entry}.json`), JSON.stringify({ log, frames }, null, 1) + '\n')
    const entered = log['entered'] as View, contact = log['contact'] as View, swipe = log['swipe'] as View
    expect(errors).toEqual([])
    // Shown and in reach from the first frame he could touch it, and read to its newest once there.
    expect(entered).toMatchObject({ hidden: false, reach: true })
    expect(frames.length).toBeGreaterThan(0)
    expect(log['readAt']).toBe('newest')
    if (entry.endsWith('message')) {
      expect(frames.some((fr) => fr.marked === aim), 'marked in view').toBe(true)
      expect(entered.aim).toBe(true)
    }
    else if (place === 'moved' && !entry.startsWith('cold')) expect({ first: entered.first, offset: entered.offset, present: entered.present }).toEqual({ first: left!.first, offset: left!.offset, present: 1 })
    else expect(entered).toMatchObject({ newest: true, present: 0 })
    if (!entry.endsWith('message') && place === 'end') expect(entered.bottom).toBeLessThanOrEqual(2)
    // A touch without movement moves nothing; a tiny swipe moves the list a little, never to another place.
    expect(contact).toEqual(entered)
    expect(Math.abs(swipe.bottom - entered.bottom)).toBeLessThanOrEqual(40)
    for (const k of ['present1', 'present2'] as const) if (log[k]) expect(log[k]).toMatchObject({ newest: true, present: 0, hidden: false })
    if (entered.present) expect(log['present1'] && log['present2']).toBeTruthy()
    return log
  } finally { await p.context().close() }
}

for (const theme of (process.env['ENTRY_THEMES'] ?? 'vocorum').split(',')) for (const place of ['end', 'moved'] as const) for (const entry of (process.env['ENTRY_CASES'] ?? 'stay,row,notify,notify-panel,notify-message,message,resume,cold,cold-message').split(',') as Entry[])
  // The finger is a CDP touch, which only Chromium has: a WebKit run reports this as skipped.
  test.skipIf(!behaviour || engine !== 'chromium')(`${theme} ${place} ${entry}`, async () => { await journey(theme, place, entry) }, 90_000)
