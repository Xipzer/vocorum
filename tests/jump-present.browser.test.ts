// Jump to present from far back in a long chat, and the new-messages bar on opening one (items
// X112, X113 and X114). In a long agent thread that had run on for
// hours since it was last read, scrolled up to its start, each tap on the down arrow moved
// one page of the missing hours, the button went after the first though the view was hours from the
// newest, and every tap flashed blank and the old place before the list moved. Discord: one tap goes
// straight to the newest messages, a little before the last of them, and glides there (jump-arrive): no
// blank frame, and no frame of the old place once the new one is drawn. Opening a chat with new messages, its
// "N new messages since" bar is there from the first frame, not seconds later; on touch it is not
// drawn at all while the New messages line it leads to is in view.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, engine, ready, shots, startFold, type Fold } from './fold-kit.ts'
import { coasted, fling } from './fling-kit.ts'
import { shownText } from './helpers.ts'

let f: Fold
let n = 0
let elsewhere: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  await elsewhere.send('Elsewhere.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Mode = 'phone-app' | 'desktop'
const MODES: Mode[] = ['phone-app', 'desktop']
const open = (mode: Mode) => (mode === 'phone-app' ? f.page('phone', {}, { touch: true, ios: true }) : f.page('desktop'))
const line = (label: string) => `${label}\nThe second line of ${label}.`
const history = (p: Page) => p.locator('.chat .chat-history')
const fromBottom = (p: Page) => history(p).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
const keptDb = (p: Page) => p.evaluate(() => new Promise<number>((resolve) => {
  const r = indexedDB.open('vocorum-messages')
  r.onsuccess = () => {
    const db = r.result
    if (!db.objectStoreNames.contains('pages')) { db.close(); return resolve(0) }
    const c = db.transaction('pages').objectStore('pages').count()
    c.onsuccess = () => { db.close(); resolve(c.result) }
    c.onerror = () => { db.close(); resolve(-1) }
  }
  r.onerror = () => resolve(-1)
}))

// A thread he read to its end on this device (which keeps its last page), then `away` messages
// while he was elsewhere, then the app starts again and he opens it: what he had and the newest
// page are loaded, with the hours between them missing until they load by themselves.
async function longThread(mode: Mode, before: number, away: number) {
  const th = await f.demo.kimaki.threads.create({ name: `Hours of work ${++n}` })
  const sent = []
  for (let i = 0; i < before; i++) sent.push(await th.send(line(`Before ${i}`)))
  const p = await open(mode)
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await expect.poll(() => keptDb(p), { timeout: 8000 }).toBeGreaterThan(0)
  await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id], { timeout: 15_000 }).toBe(sent.at(-1)!.id)
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
  await p.locator('.chat').getByText('Elsewhere.').waitFor()
  const missed = []
  for (let i = 0; i < away; i++) missed.push(await th.send(line(`Away ${i}`)))
  // The hub is across the internet from the phone: a page of messages takes a moment to come.
  await p.route((u) => u.pathname === `/client/channels/${th.id}/messages`, async (r) => { await new Promise((ok) => setTimeout(ok, 400)); await r.continue() })
  await p.reload()
  await p.locator('.sidebar .channel').first().waitFor({ state: 'attached' })
  await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
  await p.locator(`#m-${missed.at(-1)!.id}`).waitFor({ state: 'attached' })
  return { p, th, sent, missed }
}

// Up to the thread's start by hand, as he flung it there.
async function toStart(p: Page) {
  const box = (await history(p).boundingBox())!
  const phoneWebkit = engine === 'webkit' && box.width < 600
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 100; i++) {
    if (await p.locator('.chat-history .channel-start').count() && await history(p).evaluate((el) => el.scrollTop < 2)) return
    // WebKit's phone page takes no wheel from a test.
    if (phoneWebkit) await history(p).press('Home')
    else await p.mouse.wheel(0, -4000)
    await p.waitForTimeout(phoneWebkit ? 700 : 150)
  }
  throw new Error('the start of the thread was not reached')
}

type Frame = { t: number; rows: string[]; skeleton: number; button: number; newest: boolean }
// Every animation frame from before the tap until `ms` after: which messages are in view (by id),
// how much of the view the loading outlines cover, whether the jump control is up, and whether the
// newest message is wholly in view.
async function film(p: Page, newest: string, ms: number) {
  await history(p).evaluate((el, [newest, ms]) => new Promise<void>((armed) => {
    const w = window as unknown as { filmed: Promise<unknown> }
    w.filmed = new Promise((resolve) => {
      const frames: unknown[] = []
      let start = 0
      const tick = (t: number) => {
        start ||= t
        const view = el.getBoundingClientRect()
        const rows = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > view.top && b.top < view.bottom }).map((r) => r.id.slice(2))
        let skeleton = 0
        for (const s of el.querySelectorAll<HTMLElement>('.history-skeleton')) { const b = s.getBoundingClientRect(); skeleton += Math.max(0, Math.min(b.bottom, view.bottom) - Math.max(b.top, view.top)) }
        const last = document.getElementById(`m-${newest}`)?.getBoundingClientRect()
        frames.push({ t: Math.round(t - start), rows, skeleton: Math.round(skeleton / view.height * 100), button: document.querySelectorAll('.present-button, .present-bar').length, newest: Boolean(last && last.bottom <= view.bottom + 1 && last.top >= view.top) })
        if (frames.length === 1) armed()
        if (t - start > (ms as number)) return resolve(frames)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }), [newest, ms] as const)
}
const filmed = (p: Page) => p.evaluate(() => (window as unknown as { filmed: Promise<Frame[]> }).filmed)

// The phone's own frames as the screen showed them (Chromium's screencast), for the after strip.
async function screencast(p: Page, name: string) {
  const cdp = await p.context().newCDPSession(p)
  const frames: Buffer[] = []
  cdp.on('Page.screencastFrame', (e: { data: string; sessionId: number }) => {
    frames.push(Buffer.from(e.data, 'base64'))
    void cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  return async () => {
    await cdp.send('Page.stopScreencast')
    const dir = path.join(shots, name)
    fs.mkdirSync(dir, { recursive: true })
    frames.forEach((b, i) => fs.writeFileSync(path.join(dir, `${String(i).padStart(3, '0')}.png`), b))
  }
}

for (const mode of MODES) {
  test.skipIf(!behaviour)(`${mode}: from the start of a long thread with hours missing, one tap of Jump to present goes to the newest messages in the frame the control goes, followed, with no blank frame and no frame between`, async () => {
    const { p, th, sent, missed } = await longThread(mode, 60, 420)
    try {
      // Motion on, as most people have it: a glide from here would show every frame it passes.
      await p.emulateMedia({ reducedMotion: 'no-preference' })
      await toStart(p)
      const button = mode === 'phone-app' ? p.locator('.present-button') : p.locator('.present-bar button')
      await button.waitFor()
      const before = await history(p).evaluate((el) => {
        const view = el.getBoundingClientRect()
        return [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > view.top && b.top < view.bottom }).map((r) => r.id.slice(2))
      })
      expect(before.length).toBeGreaterThan(0)
      expect(sent.some((m) => before.includes(m.id))).toBe(true)
      const cast = mode === 'phone-app' && engine === 'chromium' ? await screencast(p, '21-jump-after') : undefined
      await film(p, missed.at(-1)!.id, 1500)
      await (mode === 'phone-app' ? button.tap() : button.click())
      const frames = await filmed(p)
      await cast?.()
      fs.mkdirSync(shots, { recursive: true })
      fs.writeFileSync(path.join(shots, `21-jump-${mode}.json`), JSON.stringify(frames))
      const sameAsBefore = (fr: Frame) => fr.rows.length === before.length && fr.rows.every((r, i) => r === before[i])
      // Every frame is the old place, untouched, until the one that draws the newest messages.
      const shown = frames.findIndex((fr) => !sameAsBefore(fr))
      expect(shown, 'nothing moved').toBeGreaterThan(0)
      // One tap is enough, and it is answered at once: nothing it needs is far away.
      expect(frames[shown]!.t - frames[0]!.t).toBeLessThan(500)
      // From that frame on, never a message of the old place (a glide through the hours, a page landing),
      // never blank or of outlines; and the newest comes into view and stays.
      const after = frames.slice(shown), there = after.findIndex((fr) => fr.newest)
      expect(after.filter((fr) => fr.rows.some((r) => before.includes(r)) || !fr.rows.length || fr.skeleton > 0).map((fr) => fr.t)).toEqual([])
      expect(there, 'the newest message never came into view').toBeGreaterThanOrEqual(0)
      expect(after[there]!.t - after[0]!.t).toBeLessThan(900)
      expect(after.slice(there).filter((fr) => !fr.newest).map((fr) => fr.t)).toEqual([])
      // The control stays up until he is taken there, and goes in that frame.
      expect(frames.slice(0, shown).filter((fr) => fr.button === 0).map((fr) => fr.t)).toEqual([])
      expect(after.filter((fr) => fr.button !== 0).map((fr) => fr.t)).toEqual([])
      expect(await fromBottom(p)).toBeLessThanOrEqual(2)
      // Followed there: a new message keeps him at the newest.
      const next = await th.send(line('After the jump'))
      await p.locator(`#m-${next.id}`).waitFor({ state: 'attached' })
      await p.waitForFunction(() => { const el = document.querySelector('.chat .chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop <= 2 }, null, { polling: 'raf' })
      await p.waitForTimeout(300)
      expect(await fromBottom(p)).toBeLessThanOrEqual(2)
      expect(await button.count()).toBe(0)
      // And the history above runs on from the newest back with nothing missing as he scrolls up.
      const ids = await history(p).locator('[id^="m-"]').evaluateAll((rows) => rows.map((r) => r.id.slice(2)))
      const all = [...sent, ...missed, next].map((m) => m.id)
      const from = all.indexOf(ids[0]!)
      expect(from).toBeGreaterThan(0)
      expect(ids).toEqual(all.slice(from))
    } finally { await p.context().close() }
  }, 240_000)
}

// WebKit fits the list to its rows between the two halves of such a swap, and leaves it there.
test.skipIf(!behaviour)('a row drawn anew in one step does not take someone at the newest message away from it', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Drawn anew ${++n}` })
  for (let i = 0; i < 40; i++) await thread.send(line(`Row ${i}`))
  const p = await open('phone-app')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await history(p).locator('[id^="m-"]').last().waitFor()
    await expect.poll(() => fromBottom(p)).toBeLessThanOrEqual(1)
    await p.waitForTimeout(600)
    const drawAnew = (up: number) => history(p).evaluate(async (el, up) => {
      el.scrollTop -= up
      const row = [...el.querySelectorAll('[id^="m-"]')].at(-3)!, next = row.nextSibling, parent = row.parentNode!
      row.remove()
      void el.scrollHeight
      parent.insertBefore(row, next)
      const left: number[] = []
      for (let i = 0; i < 6; i++) { await new Promise(requestAnimationFrame); left.push(Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)) }
      return left
    }, up)
    expect((await drawAnew(0)).filter((left) => left > 1)).toEqual([])
    const next = await thread.send(line('And followed'))
    await p.locator(`#m-${next.id}`).waitFor()
    await expect.poll(() => fromBottom(p)).toBeLessThanOrEqual(1)
    // Moved up without a hand on the list (VoiceOver, a script) in the same frame: that stays.
    await p.waitForTimeout(600)
    expect((await drawAnew(700)).filter((left) => left < 600)).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// The New messages line goes as he comes to the end, and the row under it takes over its room. WebKit can lay the list out
// between the two (it does as he comes down by a wheel, in arrivals.browser.test.ts): it stood 9 px short from then on,
// that was taken for his own move away, and nothing that came after it was followed.
for (const mode of MODES) {
  test.skipIf(!behaviour)(`${mode}: the New messages line goes at the end, and he stays there and is followed; only his own move up is his`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `The line goes ${++n}` })
    for (let i = 0; i < 40; i++) await thread.send(line(`Row ${i}`))
    const p = await f.page(mode === 'desktop' ? 'desktop' : 'phone', {}, { motion: true, ...(mode === 'desktop' ? {} : { touch: true, ios: true }) })
    const put = (away = 0) => history(p).evaluate(async (el, away) => {
      const mark = document.createElement('div')
      mark.className = 'new-divider'
      ;[...el.querySelectorAll('.message:not(.compact)[id^="m-"]')].at(-1)!.before(mark)
      for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame)
      el.scrollTop = el.scrollHeight - el.clientHeight - away
      for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame)
    }, away)
    // It goes in the frame that finds him at the end. `wheel`: his wheel in that moment, down or up, and how far the list went by it.
    const goes = (wheel = 0, up = 0) => history(p).evaluate(async (el, [wheel, up]) => {
      const mark = el.querySelector('.new-divider')!, row = mark.nextElementSibling as HTMLElement
      while (el.scrollHeight - el.clientHeight - el.scrollTop > 0) await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      if (wheel) row.dispatchEvent(new WheelEvent('wheel', { deltaY: wheel, bubbles: true, cancelable: true }))
      el.scrollTop -= up!
      mark.remove()
      row.style.marginTop = '0px'
      void el.scrollHeight
      row.style.marginTop = ''
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame)
      return Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
    }, [wheel, up])
    const lineGoes = async (wheel?: number, up?: number) => { await put(); return goes(wheel, up) }
    const followed = async () => {
      const next = await thread.send(line('And followed'))
      await p.locator(`#m-${next.id}`).waitFor()
      await expect.poll(() => fromBottom(p)).toBeLessThanOrEqual(1)
      await p.waitForTimeout(600)
    }
    try {
      await f.go(p, `#/c/${thread.id}`)
      await history(p).locator('[id^="m-"]').last().waitFor()
      await expect.poll(() => fromBottom(p)).toBeLessThanOrEqual(1)
      await p.waitForTimeout(600)
      expect.soft(await lineGoes(), 'no hand on the list').toBeLessThanOrEqual(1)
      await followed()
      expect.soft(await lineGoes(30), 'his wheel goes on down').toBeLessThanOrEqual(1)
      await followed()
      if (mode === 'phone-app') {
        await put(400)
        await fling(history(p), 310, 300)
        expect.soft(await goes(), 'his throw has just come down').toBeLessThanOrEqual(1)
        await coasted(history(p))
        await p.waitForTimeout(400)
        await followed()
      }
      // His first step up, not told of yet, as the hover's bar goes from the message under the pointer.
      const step = await history(p).evaluate(async (el) => {
        const row = [...el.querySelectorAll('.message')].at(-1)!, frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame) }
        const [beside, bar] = [document.createElement('div'), document.createElement('div')]
        for (const box of [beside, bar]) { box.style.cssText = 'position:absolute;margin:20px 0'; row.append(box) }
        await frames(30)
        el.scrollTop -= 8
        bar.remove()
        await frames(6)
        beside.remove()
        return Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
      })
      expect(step, 'his first step up').toBe(8)
      const up = await lineGoes(-120, 120)
      expect(up, 'his wheel goes up').toBeGreaterThan(60)
      await thread.send(line('Not followed'))
      await p.waitForTimeout(600)
      expect(await fromBottom(p)).toBeGreaterThan(up)
    } finally { await p.context().close() }
  }, 60_000)
}

// A thread read up to a point, with a few new messages since: opened, the list lands at the newest
// with the New messages line in view.
async function unreadThread(mode: Mode) {
  const th = await f.demo.kimaki.threads.create({ name: `A few new ${++n}` })
  const sent = []
  // Establish the read state before new messages exist. A second device
  // cannot rewind a read already acknowledged by an open window.
  for (let i = 0; i < 27; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await open(mode)
  await f.go(p, `#/c/${elsewhere.id}`)
  await p.locator('.chat').getByText('Elsewhere.').waitFor()
  await p.evaluate(async ([id, at]) => {
    await fetch('/client/read', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read: { [id!]: at } }) })
  }, [th.id, sent[26]!.id])
  await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id], { timeout: 15_000 }).toBe(sent[26]!.id)
  for (let i = 27; i < 30; i++) sent.push(await th.send(line(`Message ${i}`)))
  await p.reload()
  await p.locator('.chat').getByText('Elsewhere.').waitFor()
  return { p, th, sent }
}

for (const mode of MODES) {
  test.skipIf(!behaviour)(`${mode}: opening a thread with new messages in view, the "new messages since" bar is ${mode === 'desktop' ? 'there from the first frame its messages are drawn' : 'in none: the line in view says it'}`, async () => {
    const { p, th, sent } = await unreadThread(mode)
    try {
      // Each frame: how many of this thread's messages are drawn (the chat it was opened from is
      // drawn until it slides away), its New messages line and the bar.
      await p.evaluate((ids) => {
        const w = window as unknown as { opened: Array<{ rows: number; line: number; bar: number }> }
        w.opened = []
        const tick = () => {
          w.opened.push({ rows: ids.filter((id) => document.getElementById(`m-${id}`)).length, line: document.querySelectorAll('.chat .new-divider').length, bar: document.querySelectorAll('.chat .new-bar').length })
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }, sent.map((m) => m.id))
      const cast = mode === 'phone-app' && engine === 'chromium' ? await screencast(p, '21-jump-after-newbar') : undefined
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
      await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
      await p.waitForTimeout(1500)
      await cast?.()
      // The line is in view, under the last message he read.
      const divider = p.locator('.chat .new-divider')
      expect(await divider.isVisible()).toBe(true)
      const opened = await p.evaluate(() => (window as unknown as { opened: Array<{ rows: number; line: number; bar: number }> }).opened)
      const drawn = opened.findIndex((fr) => fr.rows > 0)
      expect(drawn).toBeGreaterThanOrEqual(0)
      expect(opened.slice(drawn).map((fr, i) => ({ ...fr, frame: drawn + i })).filter((fr) => fr.bar !== (mode === 'desktop' ? 1 : 0))).toEqual([])
      if (mode === 'desktop') expect(await shownText(p.locator('.new-bar-jump'))).toMatch(/^3 new messages since/)
    } finally { await p.context().close() }
  }, 120_000)
}
