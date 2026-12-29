// A tap on a row of the list builds the chat, and only then can it slide in: the longest frame of the most common move
// on a phone. Half of it was rows above the view, ten screens of them. The chat comes in with the rows round his place
// now and the rest is drawn once it is in (web/src/late-rows.ts): the first frame looks as it always did, and nothing
// moves when the rest goes in.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold, long: ThreadChannel, short: ThreadChannel, other: ThreadChannel
const COUNT = 45
const text = (i: number) => `Message ${i}.\n${'Some words that fill a few lines of a phone. '.repeat(1 + (i % 4))}`
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const make = async (name: string, words: (i: number) => string, count = COUNT) => {
    const th = await f.demo.kimaki.threads.create({ name })
    for (let i = 0; i < count; i++) await th.send(words(i))
    return th
  }
  long = await make('Long messages', text)
  // A line or two each and all by the same hand: twelve of them do not fill a phone, all of them fill two and more.
  short = await make('Short messages', (i) => `Line ${i}${i % 2 ? '\nAnd its second.' : ''}`)
  other = await make('Another one', (i) => `Elsewhere ${i}`, 3)
}, 120_000)
afterAll(async () => { await f?.stop() })

const phone = async () => {
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  for (const th of [long, short, other]) {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.waitForTimeout(400)
  }
  return p
}
// Back goes to the chat before, if there is one, and only then to the list.
const list = async (p: Page, chats = 4) => {
  for (let i = 0; i < chats && !(await p.locator('.sidebar.open').count()); i++) {
    await p.locator('.chat-header .menu').click()
    await p.waitForTimeout(700)
  }
  await p.waitForFunction(() => document.querySelector('.sidebar.open') && !('stack' in document.documentElement.dataset))
}
// On the list, with another chat beneath it than the one about to be opened: that one is there already.
const listOver = async (p: Page, id: string) => {
  await list(p)
  await p.locator(`.sidebar.open [data-nav="${id}"]`).evaluate((row) => (row as HTMLElement).click())
  await p.waitForTimeout(700)
  await list(p)
}
type Frame = { rows: number; above: number; moving: boolean; full: boolean; fromEnd: number; at: Record<string, number> }
// From the press on, each frame as it is painted: how many messages, whether they fill the view, and where those in view stand.
// `to`: by an alert for that message, and not by the chat's row.
const film = (p: Page, id: string, frames = 70, to?: string) => p.locator(`.sidebar.open [data-nav="${id}"]`).evaluate(async (row, { id, frames, to }) => {
  const look = (): Frame | null => {
    const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')
    if (!el) return null
    const box = el.getBoundingClientRect(), rows = [...el.querySelectorAll<HTMLElement>('.message')], at: Record<string, number> = {}
    for (const r of rows) { const b = r.getBoundingClientRect(); if (b.bottom > box.top && b.top < box.bottom) at[r.id] = Math.round(b.top - box.top) }
    return {
      rows: rows.length, above: Math.round((el.scrollTop / el.clientHeight) * 10) / 10, moving: 'stack' in document.documentElement.dataset, at,
      full: Boolean(rows[0] && rows[0].getBoundingClientRect().top <= box.top), fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
    }
  }
  const seen: Frame[] = []
  if (to) navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'notification-click', channel_id: id, message_id: to } }))
  else (row as HTMLElement).click()
  // Asked at the end of each frame, when it is as it will be painted.
  for (let i = 0; i < frames; i++) await new Promise<void>((done) => requestAnimationFrame(() => { const now = look(); if (now) seen.push(now); done() }))
  return seen
}, { id, frames, to })
const still = (seen: Frame[]) => {
  const last = seen.at(-1)!
  expect(seen.filter((s) => JSON.stringify(s.at) !== JSON.stringify(last.at)).map((s) => s.at), 'frames in which a message in view stood elsewhere').toEqual([])
  expect(seen.filter((s) => !s.full).length, 'frames with nothing at the top of the view').toBe(0)
}

test.skipIf(!behaviour)('phone: a chat comes in with what he sees of it, and the rest is drawn once it is in', async () => {
  const p = await phone()
  try {
    for (const th of [long, short]) {
      await listOver(p, other.id)
      const seen = await film(p, th.id), moving = seen.filter((s) => s.moving)
      // How many frames a slide has is the machine's; that it was seen on its way is what the rest needs.
      expect(moving.length).toBeGreaterThan(0)
      // Of short ones as many as fill the view.
      if (th === long) expect(Math.max(...moving.map((s) => s.rows)), 'rows drawn while it slides').toBeLessThanOrEqual(24)
      // A flick as it comes in has a screen to go: from the second picture on, as the first waits for no row he does not see.
      // (Each is looked at just before the rows go in, and on an iPhone they get their room in the frame after that.)
      expect(Math.min(...seen.slice(3).map((s) => s.above)), 'screens above him').toBeGreaterThanOrEqual(1)
      expect(seen.at(-1)!.rows, 'rows in the end').toBe(COUNT)
      expect(seen.at(-1)!.fromEnd).toBe(0)
      still(seen)
    }
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone: a chat he comes back to is drawn at first with the rows he sees and hardly more', async () => {
  const p = await phone()
  try {
    await listOver(p, long.id)
    await listOver(p, other.id)
    const [first, ...seen] = await film(p, long.id)
    // One may be cut by the edge, and the list is a little lower than the window.
    expect(first!.rows - Object.keys(first!.at).length, 'rows out of sight in the first picture').toBeLessThanOrEqual(3)
    expect(first!.full).toBe(true)
    expect(seen.at(-1)!.rows).toBe(COUNT)
    still([first!, ...seen])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone: at the place he left a chat it is the same, and he stays there', async () => {
  const p = await phone()
  try {
    await list(p)
    await film(p, long.id, 60)
    await p.locator('.app > .chat .chat-history').evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -900, bubbles: true }))
      el.scrollTop -= 900
    })
    await p.waitForTimeout(600)
    const place = () => p.locator('.app > .chat .chat-history').evaluate((el) => {
      const top = el.getBoundingClientRect().top, row = [...el.querySelectorAll('.message')].find((r) => r.getBoundingClientRect().top >= top)!
      return `${row.id} ${Math.round(row.getBoundingClientRect().top - top)}`
    })
    const was = await place()
    await listOver(p, other.id)
    const seen = await film(p, long.id)
    expect(Math.min(...seen.filter((s) => s.moving).map((s) => s.rows)), 'rows drawn while it slides').toBeLessThan(COUNT)
    expect(seen.at(-1)!.rows).toBe(COUNT)
    still(seen)
    expect(await place()).toBe(was)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || engine !== 'chromium')('phone: caught by a finger on its way in, a chat draws the rest only once it is let go', async () => {
  const p = await phone()
  try {
    const cdp = await p.context().newCDPSession(p)
    const touch = (type: string, x?: number) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: x === undefined ? [] : [{ x, y: 300 }] })
    const rows = () => p.locator('.app > .chat .chat-history .message').count()
    await listOver(p, other.id)
    // Held at a quarter of its way, however slow the machine draws.
    await p.locator(`.sidebar.open [data-nav="${long.id}"]`).evaluate(async (row) => {
      ;(row as HTMLElement).click()
      await new Promise((r) => requestAnimationFrame(r))
      for (const a of document.getAnimations()) if ((a.effect as KeyframeEffect).target?.matches('.app > .chat, .sidebar')) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) / 4 }
    })
    await touch('touchStart', 340)
    for (let x = 344; x < 370; x += 4) await touch('touchMove', x)
    await p.waitForTimeout(700)
    expect(await p.locator('.app > .chat[data-swiping]').count(), 'the finger has it').toBe(1)
    expect(await rows(), 'under the finger').toBeLessThan(COUNT)
    // A quick move back: it goes on in.
    for (const x of [340, 300, 260]) await touch('touchMove', x)
    await touch('touchEnd')
    await expect.poll(rows).toBe(COUNT)
    expect(await p.locator('.app > .chat .chat-history').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour || engine !== 'chromium')('phone: read on by a finger before the rest is there, it goes in above and what he reads stays', async () => {
  const p = await phone()
  try {
    const cdp = await p.context().newCDPSession(p)
    const touch = (type: string, y?: number) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: y === undefined ? [] : [{ x: 200, y }] })
    const pane = p.locator('.app > .chat .chat-history'), rows = () => pane.locator('.message').count()
    const place = () => pane.evaluate((el) => {
      const top = el.getBoundingClientRect().top, row = [...el.querySelectorAll('.message')].find((r) => r.getBoundingClientRect().top >= top)!
      return { id: row.id, y: Math.round(row.getBoundingClientRect().top - top) }
    })
    await listOver(p, other.id)
    // The slide is held just before its end, however slow the machine draws, until the finger is on the list.
    await p.locator(`.sidebar.open [data-nav="${long.id}"]`).evaluate(async (row) => {
      ;(row as HTMLElement).click()
      await new Promise((r) => requestAnimationFrame(r))
      for (const a of document.getAnimations()) if ((a.effect as KeyframeEffect).target?.matches('.app > .chat, .sidebar')) { a.pause(); a.currentTime = Number(a.effect!.getComputedTiming().duration) * 0.99 }
    })
    await touch('touchStart', 300)
    for (let y = 310; y <= 500; y += 10) { await touch('touchMove', y); await p.waitForTimeout(16) }
    await p.evaluate(() => { for (const a of document.getAnimations()) if (a.playState === 'paused') a.play() })
    await p.waitForFunction(() => !('stack' in document.documentElement.dataset))
    await p.waitForTimeout(500)
    const was = await place()
    expect(await rows(), 'under the finger').toBeLessThan(COUNT)
    await touch('touchEnd')
    await expect.poll(rows).toBe(COUNT)
    await p.waitForTimeout(300)
    expect(await place()).toEqual(was)
    expect(await pane.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), 'he is still where he read').toBeGreaterThan(100)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone: with something new it opens at the message he read last, and he stays there', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Moved on' })
  for (let i = 0; i < COUNT; i++) await th.send(text(i))
  const p = await phone()
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message', { hasText: `Message ${COUNT - 1}.` }).waitFor()
    await p.waitForTimeout(1500)
    await listOver(p, other.id)
    for (let i = 0; i < 9; i++) await th.send(`New: ${text(i)}`)
    await p.waitForTimeout(800)
    const seen = await film(p, th.id)
    expect(Math.min(...seen.filter((s) => s.moving).map((s) => s.rows)), 'rows drawn while it slides').toBeLessThan(COUNT)
    expect(seen.at(-1)!.rows).toBeGreaterThanOrEqual(COUNT)
    expect(seen.at(-1)!.fromEnd, 'not at the newest').toBeGreaterThan(100)
    expect(await p.locator('.app > .chat .new-divider').count()).toBe(1)
    still(seen)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: an alert for a message he has read, with much new under it and more of the chat above than is loaded: it stands still', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Named in it' })
  let named = ''
  for (let i = 0; i < 61; i++) named = (await th.send(`Read ${i}`)).id
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${named}`).waitFor()
    await p.waitForTimeout(1500)
    // So many others that it is built anew.
    for (let i = 0; i < 9; i++) {
      const one = await f.demo.kimaki.threads.create({ name: `Between ${i}` })
      const last = await one.send('Here.')
      await f.go(p, `#/c/${one.id}`)
      await p.locator(`#m-${last.id}`).waitFor()
    }
    await list(p, 12)
    for (let i = 0; i < 50; i++) await th.send(`New ${i}`)
    await p.waitForTimeout(800)
    const seen = await film(p, th.id, 90, named)
    expect(Math.min(...seen.map((s) => s.rows)), 'rows drawn at first').toBeLessThan(seen.at(-1)!.rows)
    expect(seen.at(-1)!.at[`m-${named}`], 'the message is in view').toBeDefined()
    still(seen)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: a thread with much new in it comes in with the rows round the first new one, and is whole once it is in', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Much new' }), NEW = 60
  for (let i = 0; i < 20; i++) await th.send(text(i))
  const p = await phone()
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message', { hasText: 'Message 19.' }).waitFor()
    await p.waitForTimeout(1500)
    await listOver(p, other.id)
    for (let i = 0; i < NEW; i++) await th.send(`New ${text(i)}`)
    await p.waitForTimeout(1500)
    const seen = await film(p, th.id, 160), moving = seen.filter((s) => s.moving)
    expect(moving.length).toBeGreaterThan(0)
    expect(Math.max(...moving.map((s) => s.rows)), 'rows drawn while it slides').toBeLessThanOrEqual(40)
    expect(Math.min(...seen.map((s) => s.fromEnd)), 'the end is as far off as ever').toBeGreaterThan(2000)
    still(seen)
    const pane = p.locator('.app > .chat .chat-history')
    await expect.poll(() => pane.locator('.message').count()).toBe(20 + NEW)
    expect(await pane.locator('[aria-hidden="true"][style*="height"]:not(.message *)').count(), 'boxes left').toBe(0)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: sent far down before the rest of the new ones is there, he sees messages and no empty room', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Sent down' }), NEW = 60
  for (let i = 0; i < 20; i++) await th.send(text(i))
  const p = await phone()
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message', { hasText: 'Message 19.' }).waitFor()
    await p.waitForTimeout(1500)
    await listOver(p, other.id)
    for (let i = 0; i < NEW; i++) await th.send(`New ${text(i)}`)
    await p.waitForTimeout(1500)
    const bare = await p.locator(`.sidebar.open [data-nav="${th.id}"]`).evaluate(async (row) => {
      ;(row as HTMLElement).click()
      const frame = () => new Promise((r) => requestAnimationFrame(r)), list = () => document.querySelector<HTMLElement>('.app > .chat .chat-history')
      while (!list()?.querySelector('.new-divider')) await frame()
      const out: number[] = []
      // As a hard flick: more than a screen and a half with each frame.
      for (let i = 0; i < 40; i++) {
        const el = list()!
        el.scrollTop += 1200
        // Read after the scroll event of that frame.
        await frame()
        await new Promise<void>((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
        const box = el.getBoundingClientRect(), low = Math.max(...[...el.querySelectorAll('.message')].map((m) => m.getBoundingClientRect().bottom))
        if (low < box.bottom - 80) out.push(Math.round(box.bottom - low))
      }
      return out
    })
    expect(bare, 'frames with room and no message at the foot').toEqual([])
    await expect.poll(() => p.locator('.app > .chat .chat-history .message').count()).toBe(20 + NEW)
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('phone: left again at once, a chat draws nothing more under the list, and the rest when he is back', async () => {
  const p = await phone()
  try {
    await listOver(p, other.id)
    const open = (id: string) => p.locator(`.sidebar.open [data-nav="${id}"]`).evaluate((row) => (row as HTMLElement).click())
    const rows = () => p.locator('.app > .chat .chat-history .message').count()
    await open(long.id)
    // Back in the first frame after it is in.
    await p.evaluate(async () => {
      const slides = () => 'stack' in document.documentElement.dataset
      while (!slides()) await new Promise((r) => requestAnimationFrame(r))
      while (slides()) await new Promise((r) => requestAnimationFrame(r))
      document.querySelector<HTMLElement>('.app > .chat .chat-header .menu')!.click()
    })
    await p.locator('.sidebar.open').waitFor()
    const left = await rows()
    expect(left, 'rows as he leaves').toBeLessThan(COUNT)
    await p.waitForTimeout(1000)
    expect(await rows(), 'rows under the list').toBe(left)
    await open(long.id)
    await expect.poll(rows).toBe(COUNT)
    expect(await p.locator('.app > .chat .chat-history').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone: a tap on the status bar as it comes in goes to the top of all it holds', async () => {
  const p = await phone()
  try {
    await listOver(p, other.id)
    await p.locator(`.sidebar.open [data-nav="${long.id}"]`).evaluate(async (row) => {
      ;(row as HTMLElement).click()
      const look = () => new Promise((r) => requestAnimationFrame(r))
      // The first frame in which its messages lie under the middle of the screen, where the tap looks for them.
      while (!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('.chat-history')) await look()
      window.dispatchEvent(new Event('vocorum:status-tap'))
    })
    const pane = p.locator('.app > .chat .chat-history')
    await expect.poll(() => pane.locator('.message').count()).toBe(COUNT)
    await expect.poll(() => pane.evaluate((el) => el.scrollTop), { timeout: 6000 }).toBe(0)
    await p.waitForTimeout(500)
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(0)
    expect(await pane.locator('.message', { hasText: 'Message 0.' }).isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 90_000)

// A computer has no slide to wait for, and the same rows to draw: there too he sees the chat before the rest of it is made.
const desk = async () => {
  const p = await f.page('desktop')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  for (const th of [long, other]) {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message', { hasText: th === long ? `Message ${COUNT - 1}.` : 'Elsewhere 2' }).waitFor()
    await p.waitForTimeout(600)
  }
  return p
}
// Every frame from the first with the chat's messages: what `film` tells, and what he sees of each message. `window.act` runs in the first.
// `to`: by an alert for that message, and not by the chat's row.
const press = (p: Page, id: string, frames = 60, to = '') => p.evaluate(async ([id, frames, to]) => {
  const pane = () => document.querySelector<HTMLElement>('.app > .chat .chat-history')!, seen: Array<{ rows: number; full: boolean; fromEnd: number; at: Record<string, number> }> = []
  const old = new Set([...pane().querySelectorAll('.message')].map((m) => m.id))
  if (to) navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'notification-click', channel_id: id, message_id: to } }))
  else document.querySelector<HTMLElement>(`.sidebar [data-nav="${id}"]`)!.click()
  let begun = false
  while (seen.length < frames) await new Promise<void>((done) => requestAnimationFrame(() => {
    const line = new MessageChannel()
    line.port1.onmessage = () => {
      const el = pane(), rows = el ? [...el.querySelectorAll<HTMLElement>('.message')] : []
      if (rows.length > 5 && !old.has(rows.at(-1)!.id)) {
        if (!begun) (window as unknown as { act?(): void }).act?.()
        begun = true
        const box = el.getBoundingClientRect(), at: Record<string, number> = {}
        for (const r of rows) { const b = r.getBoundingClientRect(); if (b.bottom > box.top && b.top < box.bottom) at[r.id] = Math.round(b.top - box.top) }
        seen.push({ rows: rows.length, full: rows[0]!.getBoundingClientRect().top <= box.top, fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), at })
      }
      done()
    }
    line.port2.postMessage(0)
  }))
  return seen
}, [id, frames, to] as const)

test.skipIf(!behaviour)('a computer draws what he sees of a chat first, and all of it a moment later', async () => {
  const p = await desk()
  try {
    const seen = await press(p, long.id)
    expect(seen[0]!.rows, 'rows in the first frame').toBeLessThan(COUNT)
    expect(seen.at(-1)!.rows, 'and in the last').toBe(COUNT)
    expect(seen.at(-1)!.fromEnd).toBe(0)
    still(seen as Frame[])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('on his way to the top right after the first picture all of it is drawn, and none of it goes again under him', async () => {
  const p = await desk()
  try {
    await p.evaluate(() => { (window as unknown as { act(): void }).act = () => void window.dispatchEvent(new Event('vocorum:status-tap')) })
    const seen = await press(p, long.id)
    expect(seen.slice(1).map((s) => s.rows), 'rows in each frame after').toEqual(seen.slice(1).map(() => COUNT))
    const pane = p.locator('.app > .chat .chat-history')
    // What was still to go in waited for the end of his run.
    const fewer = pane.evaluate((el, all) => new Promise<number>((done) => {
      let least = all
      const look = (left: number) => { least = Math.min(least, el.querySelectorAll('.message').length); if (left) requestAnimationFrame(() => look(left - (el.scrollTop < 1 ? 1 : 0))); else done(least) }
      look(20)
    }), COUNT)
    expect(await fewer, 'fewest rows until he has stood at the top for a while').toBe(COUNT)
    expect(await pane.locator('.message', { hasText: 'Message 0.' }).isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

// A message that grows as the run sets out: the list, at its newest message until then, was put back there and the run was over.
test.skipIf(!behaviour)('on his way to the top a message that grows does not take him back to the end', async () => {
  const p = await desk()
  try {
    await f.go(p, `#/c/${long.id}`)
    const pane = p.locator('.app > .chat .chat-history')
    await expect.poll(() => pane.locator('.message').count()).toBe(COUNT)
    await p.waitForTimeout(1500)
    expect(await pane.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    await pane.evaluate((el) => {
      window.dispatchEvent(new Event('vocorum:status-tap'))
      // In the first frames, with the list hardly off its end.
      let left = 4
      const grow = () => { [...el.querySelectorAll<HTMLElement>('.message')].at(-3)!.style.paddingBottom = `${(5 - left) * 3}px`; if (--left) requestAnimationFrame(grow) }
      grow()
    })
    await expect.poll(() => pane.evaluate((el) => el.scrollTop), { timeout: 6000 }).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine !== 'chromium')('a computer: the wheel right after the press goes on over the rows that come in above', async () => {
  const p = await desk()
  try {
    const pane = p.locator('.app > .chat .chat-history'), box = (await pane.boundingBox())!
    await p.mouse.move(box.x + 300, box.y + 300)
    const filmed = press(p, long.id, 90)
    await p.waitForFunction((id) => location.hash.includes(id), long.id)
    for (let i = 0; i < 12; i++) { await p.mouse.wheel(0, -120); await p.waitForTimeout(16) }
    const seen = await filmed
    expect(seen.filter((s) => !s.full).length, 'frames with nothing at the top of the view').toBe(0)
    // Up only: a message that was in view goes down with the wheel, and is never thrown back.
    const back = seen.slice(1).flatMap((s, i) => Object.entries(s.at).filter(([id, y]) => id in seen[i]!.at && y < seen[i]!.at[id]! - 1).map(([id, y]) => `${id} ${seen[i]!.at[id]} to ${y}`))
    expect(back, 'messages that went the other way').toEqual([])
    await expect.poll(() => pane.locator('.message').count()).toBe(COUNT)
    expect(seen.at(-1)!.fromEnd, 'all twelve turns of it').toBeGreaterThan(1200)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: words he selects right after the press stay selected and where they are as the rest comes in', async () => {
  const p = await desk()
  try {
    // A hand is not that quick: the words are selected in the very first frame.
    await p.evaluate(() => {
      const w = window as unknown as { act(): void; chosen: string }
      w.act = () => {
        const rows = [...document.querySelectorAll('.app > .chat .chat-history .message')], range = document.createRange()
        const words = (m: Element) => document.createTreeWalker(m.querySelector('.markdown') ?? m, NodeFilter.SHOW_TEXT).nextNode()!
        range.setStart(words(rows.at(-3)!), 0)
        range.setEnd(words(rows.at(-2)!), 9)
        getSelection()!.removeAllRanges()
        getSelection()!.addRange(range)
        w.chosen = String(getSelection())
      }
    })
    const seen = await press(p, long.id)
    still(seen as Frame[])
    expect(seen.at(-1)!.rows).toBe(COUNT)
    const [was, is] = await p.evaluate(() => [(window as unknown as { chosen: string }).chosen, String(getSelection())])
    expect(was!.length).toBeGreaterThan(20)
    expect(is).toBe(was)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: with something new he is at the message he read last from the first frame on', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Moved on, on a computer' })
  for (let i = 0; i < COUNT; i++) await th.send(text(i))
  const p = await desk()
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message', { hasText: `Message ${COUNT - 1}.` }).waitFor()
    await p.waitForTimeout(1500)
    await f.go(p, `#/c/${other.id}`)
    await p.locator('.chat-history .message', { hasText: 'Elsewhere 2' }).waitFor()
    for (let i = 0; i < 40; i++) await th.send(`New ${text(i)}`)
    await p.waitForTimeout(1500)
    const seen = await press(p, th.id, 90)
    expect(seen[0]!.rows, 'rows in the first frame').toBeLessThan(COUNT + 10)
    expect(seen.at(-1)!.rows).toBeGreaterThanOrEqual(COUNT + 40)
    expect(seen.at(-1)!.fromEnd, 'not at the newest').toBeGreaterThan(1000)
    expect(await p.locator('.app > .chat .new-divider').count()).toBe(1)
    still(seen as Frame[])
  } finally { await p.context().close() }
}, 120_000)

test.skipIf(!behaviour)('a computer: an alert for a message further up: it stands in the middle from the first frame on', async () => {
  const p = await desk()
  try {
    const all = await p.evaluate(async (id) => (await (await fetch(`/client/channels/${id}/messages?limit=100`)).json()).messages?.map((m: { id: string }) => m.id) ?? [], long.id) as string[]
    const target = `m-${[...all].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[20]!}`
    const seen = await press(p, long.id, 60, target.slice(2)), at = seen.map((s) => s.at[target])
    expect(seen.at(-1)!.rows).toBe(COUNT)
    const high = await p.locator('.app > .chat .chat-history').evaluate((el) => el.clientHeight)
    expect(at.at(-1), 'the middle of the view').toBeGreaterThan(high / 4)
    expect(at.at(-1)).toBeLessThan(high / 2)
    expect(at.filter((y) => y === undefined || Math.abs(y - at.at(-1)!) > 1), 'frames in which it stood elsewhere').toEqual([])
    expect(seen.filter((s) => !s.full).length, 'frames with nothing at the top of the view').toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer: a jump to a message not drawn yet lands on it', async () => {
  const p = await desk()
  try {
    const first = await p.evaluate(async (id) => (await (await fetch(`/client/channels/${id}/messages?limit=100`)).json()).messages?.map((m: { id: string }) => m.id) ?? [], long.id) as string[]
    const target = [...first].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[4]!
    await p.evaluate((to) => { (window as unknown as { act(): void }).act = () => { location.hash = to } }, `#/c/${long.id}/${target}`)
    await press(p, long.id, 5)
    await p.waitForFunction((id) => {
      const row = document.getElementById(`m-${id}`)?.getBoundingClientRect(), box = document.querySelector('.app > .chat .chat-history')!.getBoundingClientRect()
      return row && row.top >= box.top && row.bottom <= box.bottom
    }, target, { timeout: 5000 })
    expect(await p.locator('.app > .chat .chat-history .message').count()).toBe(COUNT)
  } finally { await p.context().close() }
}, 60_000)

// Out of sight a page says so, and no picture is drawn in it.
const away = (p: Page) => p.addInitScript(() => {
  let away = true
  const late: FrameRequestCallback[] = [], draw = window.requestAnimationFrame.bind(window)
  Object.defineProperties(Document.prototype, { hidden: { configurable: true, get: () => away }, visibilityState: { configurable: true, get: () => (away ? 'hidden' : 'visible') } })
  window.requestAnimationFrame = (run) => (away ? -late.push(run) : draw(run))
  Object.assign(window, { comes: () => { away = false; for (const run of late.splice(0)) draw(run); document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) } })
})

for (const at of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${at}: a page that begins while nobody sees it draws all of the chat by itself, and nothing goes in or moves as he comes to it`, async () => {
  const p = at === 'phone' ? await phone() : await f.page('desktop')
  try {
    await f.go(p, `#/c/${long.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await p.waitForTimeout(1_000)
    await away(p)
    await p.reload()
    await p.waitForFunction((n) => document.querySelectorAll('.app > .chat .chat-history .message').length === n, COUNT, { timeout: 15_000, polling: 100 })
    const seen = await p.evaluate(async () => {
      const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, frames: string[] = []
      const look = () => {
        const top = el.getBoundingClientRect().top, rows = [...el.querySelectorAll('.message')]
        frames.push(`${rows.length} rows, the last one at ${Math.round(rows.at(-1)!.getBoundingClientRect().top - top)}, ${Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)} from the end`)
      }
      look()
      ;(window as unknown as { comes: () => void }).comes()
      for (let i = 0; i < 40; i++) await new Promise<void>((done) => requestAnimationFrame(() => { look(); done() }))
      return [...new Set(frames)]
    })
    expect(seen).toEqual([expect.stringMatching(/, 0 from the end$/)])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a page that begins while nobody sees it has the older page ready above him once he has come to it', async () => {
  const th = await f.demo.kimaki.threads.create({ name: 'Much above' })
  for (let i = 0; i < 110; i++) await th.send(`Line ${i}`)
  const p = await f.page('phone', {}, { touch: true, ios: true }), rows = () => p.locator('.app > .chat .chat-history .message').count()
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator('.chat-history .message').last().waitFor()
    await away(p)
    await p.reload()
    await expect.poll(rows, { timeout: 15_000 }).toBe(50)
    // Longer than it waits for the list to rest: nothing is asked for that nobody comes to read.
    await p.waitForTimeout(1_000)
    expect(await rows()).toBe(50)
    await p.evaluate(() => (window as unknown as { comes: () => void }).comes())
    await expect.poll(rows, { timeout: 5_000 }).toBeGreaterThan(90)
  } finally { await p.context().close() }
}, 90_000)
