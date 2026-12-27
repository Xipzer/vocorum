// Item 73: a chat at its newest message stays there, as Discord's does. Two states: pinned, kept at
// the bottom through any change of content or of the window; detached, where only his own input
// (a drag, the wheel, the scroll bar, a key) puts it and his reading place is kept. A scroll event
// that layout causes (the box measuring itself, a line appearing, the keyboard) never detaches.
// Each case starts pinned in a chat with enough history, and checks that the newest message keeps
// its distance from the top of the message box and that the list is still pinned (a probe of
// height added at its end is followed). Desktop runs at 1440x900 in a browser; the phone runs as
// the iPhone app (fold-kit's ios page, the keyboard faked as the app reports it). FOLD_ENGINE=webkit
// runs them in WebKit, the engine of his devices, which has no scroll anchoring of its own: there the
// page has no live events (its socket goes without the session cookie) and no Chromium touch, so the
// cases that need them run in Chromium only.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message, ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { appKeyboard, behaviour, engine, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let long: ThreadChannel
let short: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold({ motion: true })
  long = await f.demo.kimaki.threads.create({ name: 'A long thread kept at its end' })
  for (let i = 0; i < 40; i++) await long.send(`Entry ${i}\nThe second line of entry ${i}.\nAnd a third line, so the thread runs several screens.`)
  // Under three panes of history on a phone, with more to load: the top's paging zone reaches the bottom.
  short = await f.demo.kimaki.threads.create({ name: 'A short thread' })
  for (let i = 0; i < 56; i++) await short.send(`Short ${i}`)
}, 240_000)
afterAll(async () => { if (ready) await f.stop() })

type Mode = 'desktop' | 'app'
const modes: Mode[] = ['desktop', 'app']


async function open(mode: Mode, thread: ThreadChannel = long, theme = 'vocorum') {
  const p = mode === 'desktop' ? await f.page('desktop') : await f.page('phone', { theme }, { touch: true, ios: true })
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.app > .chat .chat-history .message').last().waitFor()
  await p.waitForFunction(() => { const el = document.querySelector('.app > .chat .chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop < 2 }, null, { polling: 'raf' })
  await settle(p)
  return p
}

// From the newest message's bottom to the top of the message box: the desktop's is the whole
// footer (composer.css), the phone's the floating box, or the thumbnails standing above it.
const gap = (p: Page) => p.evaluate(() => {
  const rows = document.querySelectorAll('.app > .chat .chat-history .message')
  const foot = document.querySelector('.app > .chat > .chat-foot > .footer')!
  const box = foot.querySelector(':scope > .composer-box')!
  const top = getComputedStyle(box).display === 'contents' ? foot.getBoundingClientRect().top : Math.min(box.getBoundingClientRect().top, ...[...foot.querySelectorAll(':scope > .upload-row > li')].map((t) => t.getBoundingClientRect().top))
  return top - rows[rows.length - 1]!.getBoundingClientRect().bottom
})
const frames = (p: Page, n: number) => p.evaluate((n) => new Promise<void>((done) => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
// Until what is measured has held for ten frames (a keyboard's move, a thumbnail's fade).
async function settle(p: Page, read: (p: Page) => Promise<number> = gap) {
  let last = await read(p), still = 0
  for (let i = 0; i < 120 && still < 10; i++) {
    await frames(p, 1)
    const now = await read(p)
    still = Math.abs(now - last) < 0.5 ? still + 1 : 0
    last = now
  }
  await p.waitForTimeout(150)
  return read(p)
}
// Pinned: height added at the list's end is followed. Detached, it is left below the view.
// What the last call saw, for a verdict of false to say: its probe's distance from the end on each
// of its 4 frames, and the scroll events in them and as the probe went (a list left behind and then
// put back at the end by the probe's going tells a list let go at its end from one followed late).
let saw = ''
const pinned = async (p: Page) => {
  const { off, said } = await p.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')!
    const end = () => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
    let scrolls = 0
    const count = () => { scrolls++ }
    el.addEventListener('scroll', count)
    const before = end()
    const probe = document.createElement('div')
    probe.style.height = '80px'
    el.firstElementChild!.append(probe)
    const each: number[] = []
    for (let i = 0; i < 4; i++) { await new Promise((r) => requestAnimationFrame(r)); each.push(end()) }
    const off = el.scrollHeight - el.clientHeight - el.scrollTop
    const during = scrolls
    probe.remove()
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
    el.removeEventListener('scroll', count)
    return { off, said: `it saw: from the end before ${before} px, ${each.join(', ')} px on its 4 frames, ${during} scroll events in them, ${scrolls - during} as its probe went, then ${end()} px` }
  })
  saw = said
  return off <= 1
}
// Said when pinned() is false, the verdict unchanged: where the list was, and the probe's distance
// from the end after 4 frames and again after 34. Followed late: the 4 frames are too few under that
// load. Still off: the list was not pinned (a full run's load made this once; alone it never did).
const unpinned = (p: Page) => p.evaluate(async () => {
  const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')!
  const frame = () => new Promise((r) => requestAnimationFrame(r))
  const end = () => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)
  const before = end()
  const probe = document.createElement('div')
  probe.style.height = '80px'
  el.firstElementChild!.append(probe)
  for (let i = 0; i < 4; i++) await frame()
  const at4 = end()
  for (let i = 0; i < 30; i++) await frame()
  const at34 = end()
  probe.remove()
  for (let i = 0; i < 2; i++) await frame()
  return `from the end before ${before} px, probe off by ${at4} px after 4 frames, ${at34} px after 34`
})
const box = (p: Page) => p.locator('.app > .chat .composer textarea')
async function type(p: Page, lines: string[]) {
  await box(p).click()
  for (const [i, line] of lines.entries()) {
    if (i) await p.keyboard.press('Shift+Enter')
    await p.keyboard.type(line)
  }
}
const touch = async (p: Page, points: Array<{ x: number; y: number }>) => {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [points[0]!] })
  for (const point of points.slice(1)) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    await frames(p, 1)
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

// Each case: what is done, from pinned at the bottom with the box empty and unfocused unless it says.
const cases: Array<{ name: string; modes?: Mode[]; room?: Mode[]; chromium?: Mode[]; thread?: () => ThreadChannel; before?: (p: Page) => Promise<void>; run: (p: Page, mode: Mode) => Promise<void> }> = [
  // Sequence A.
  { name: 'a three-line draft, then Backspace inside a line', run: async (p) => {
    await type(p, ['First line of a draft', 'Second line of it', 'Third line here'])
    await settle(p)
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('Backspace')
  } },
  { name: 'the box growing by a line and shrinking back', run: async (p) => {
    await type(p, ['One line'])
    await p.keyboard.press('Shift+Enter')
    await p.keyboard.type('and another')
    await settle(p)
    for (let i = 0; i < 'and another'.length + 1; i++) await p.keyboard.press('Backspace')
  } },
  // On a phone the files' row takes the room the chat kept for the typing line (composer.css): the
  // newest message comes closer to what stands above the box by design. There the list is to be at its end.
  { name: 'a file attached, its thumbnail loading', room: ['app'], run: async (p) => {
    const png = await sharp({ create: { width: 320, height: 200, channels: 3, background: { r: 40, g: 120, b: 160 } } }).png().toBuffer()
    await p.locator('.app > .chat .composer input[type=file]').first().setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: png })
    await p.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.app > .chat .chat-foot img')].some((i) => i.complete && i.naturalWidth > 0))
  } },
  { name: 'the reply bar', chromium: ['app'], run: async (p, mode) => {
    const last = p.locator('.app > .chat .chat-history .message').last()
    if (mode === 'desktop') {
      await last.hover()
      await last.locator('.message-actions').getByLabel('Reply').click()
    } else {
      const r = (await last.boundingBox())!
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + 60, y: r.y + 12 }] })
      // Held until the menu is there: a page that is behind has not counted the hold yet, and a lift then is a tap.
      const reply = p.locator('.sheet-layer .sheet-item', { hasText: 'Reply' })
      await reply.waitFor()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await reply.tap()
    }
    await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
  } },
  { name: 'a new message arriving', chromium: modes, run: async (p) => {
    await long.send('A new message arrives\nwith a second line.')
    await p.locator('.message', { hasText: 'A new message arrives' }).last().waitFor()
  } },
  { name: 'the newest message growing as it is edited', chromium: modes, before: async () => { edited = await long.send('Working on it') }, run: async (p) => {
    await edited!.edit('Working on it\nRead the files.\nChanged two of them.\nThe tests pass now.')
    await p.locator('.message', { hasText: 'The tests pass now.' }).last().waitFor()
  } },
  { name: 'the newest message deleted', chromium: modes, before: async () => { edited = await long.send('A message about to go\nwith a second line.') }, run: async (p) => {
    await edited!.delete()
    await p.locator('.message', { hasText: 'A message about to go' }).waitFor({ state: 'detached' })
  } },
  // Sequence B.
  { name: 'the typing line appearing under a two-line draft', chromium: modes, run: async (p) => {
    await type(p, ['A draft', 'of two lines'])
    await settle(p)
    await long.sendTyping()
    await p.locator('.app > .chat .footer-line', { hasText: 'typing' }).or(p.locator('.app > .chat .footer-line', { hasText: 'working' })).first().waitFor()
  } },
  // Sequence B's own step, without the hub's live events (so WebKit too): the line above the box
  // changes its children, which has a touch phone fit the box again (Composer.tsx).
  { name: 'the line above the box changing under a two-line draft', modes: ['app'], run: async (p) => {
    await type(p, ['A draft', 'of two lines'])
    await settle(p)
    await p.evaluate(() => document.querySelector('.app > .chat > .chat-foot > .footer > .status-line')!.append(document.createElement('span')))
    await settle(p)
    await p.evaluate(() => document.querySelector('.app > .chat > .chat-foot > .footer > .status-line > span:last-child')!.remove())
  } },
  // Sequence C.
  { name: 'the keyboard coming up and going down under a two-line draft', modes: ['app'], run: async (p) => {
    await type(p, ['A draft', 'of two lines'])
    await settle(p)
    await appKeyboard(p, 300)
    const up = await settle(p)
    expect(Math.abs(up - base), 'with the keyboard up').toBeLessThanOrEqual(1)
    expect(await pinned(p), 'pinned with the keyboard up').toBe(true)
    await appKeyboard(p, 0)
  } },
  // Sequence E.
  // A message arriving while the page of history that the wobble asked for is on its way.
  { name: 'a 2 px finger wobble in a short chat', chromium: ['app'], modes: ['app'], thread: () => short, run: async (p) => {
    let release = () => {}
    const gate = new Promise<void>((done) => { release = done })
    await p.route((url) => url.pathname.endsWith('/messages') && url.searchParams.has('before'), async (route) => { await gate; await route.continue() })
    // Chromium holds back a move inside its touch slop, which iOS sends: the finger's events are the page's own here.
    await p.evaluate(async () => {
      const el = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, r = el.getBoundingClientRect()
      const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)!
      const at = (y: number) => new Touch({ identifier: 1, target, clientX: r.left + r.width / 2, clientY: y })
      const y = r.top + r.height / 2
      target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [at(y)], changedTouches: [at(y)] }))
      for (const dy of [1, 2]) {
        await new Promise((done) => requestAnimationFrame(done))
        target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [at(y + dy)], changedTouches: [at(y + dy)] }))
      }
      target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [at(y + 2)] }))
    })
    await short.send('Arrives while history loads\nwith a second line.')
    await p.locator('.message', { hasText: 'Arrives while history loads' }).waitFor()
    await settle(p)
    release()
    await p.waitForFunction(() => document.querySelectorAll('.app > .chat .chat-history .message').length > 51)
  } },
]
let edited: Message | undefined
let base = 0

test.skipIf(!behaviour || engine === 'webkit')('app: a reaction arriving above a stationary finger keeps the same message under it', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Read between updates' })
  await thread.send('Earlier notes\n' + 'One more line before the sample.\n'.repeat(36))
  const sample = await thread.send('A short example\n```txt\nValues 1, 2 and 3\n```')
  const held = await thread.send('This sentence should stay under my finger.')
  await thread.send('Later notes\n' + 'One more line after the sample.\n'.repeat(36))
  const p = await open('app', thread, 'dark')
  try {
    const cdp = await p.context().newCDPSession(p)
    const row = p.locator(`#m-${held.id}`)
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await settle(p)
    const before = (await row.boundingBox())!
    const point = { x: before.x + before.width / 2, y: before.y + before.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await sample.react('👍')
    await p.locator(`#m-${sample.id} .reaction`).first().waitFor()
    await frames(p, 2)
    expect(await row.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point)).toBe(true)
    expect((await row.boundingBox())!.y).toBe(before.y)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('app: wrapped text after steps cannot move the held row without a scroll write', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Report' })
  for (let i = 0; i < 22; i++) {
    await thread.send(`Checking the report section ${i}.`)
    await thread.send(`-# ┣ shell _Check section ${i}_`)
  }
  const full = Array.from({ length: 36 }, (_, i) => `Section ${i} passed.`).join(' ')
  const answer = await thread.send(full)
  for (const theme of ['vocorum', 'dark']) {
    const p = await open('app', thread, theme)
    try {
      await answer.edit(`Starting ${theme}`)
      await settle(p)
      const cdp = await p.context().newCDPSession(p)
      const at = await p.locator('.chat-history').first().evaluate(el => {
        const bounds = el.getBoundingClientRect(), y = bounds.top + bounds.height / 2
        // The first row there that can be found again: folded steps have no id of their own.
        const row = [...el.querySelectorAll('.message[id]')].find(r => r.getBoundingClientRect().bottom >= y)!
        return { point: { x: bounds.right - 8, y }, top: row.getBoundingClientRect().top, id: row.id }
      })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at.point] })
      for (const end of [5, 12, 22, 36]) {
        const text = full.split('. ').slice(0, end).join('. ')
        await answer.edit(text)
        await p.locator(`#m-${answer.id}`, { hasText: text }).waitFor()
        await frames(p, 2)
        expect((await p.locator(`#${at.id}`).boundingBox())!.y).toBe(at.top)
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } finally { await p.context().close() }
  }
}, 60_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour || engine === 'webkit')(`app: streaming respects a held line, drag and lift (${theme})`, async () => {
  const reply = await long.send('Streaming result')
  const p = await open('app', long, theme)
  try {
    const cdp = await p.context().newCDPSession(p)
    const target = p.locator('.chat-history').first()
    const start = await target.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const y = rect.top + rect.height / 2
      const row = [...el.querySelectorAll('.message')].find(n => n.getBoundingClientRect().bottom >= y)!
      const writes: number[] = []
      const prop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      Object.defineProperty(el, 'scrollTop', { configurable: true, get: prop.get, set(v) { writes.push(v); prop.set!.call(el, v) } })
      Object.assign(window, { writes })
      return { id: row.id, top: row.getBoundingClientRect().top, x: rect.right - 8, y }
    })
    const read = () => p.evaluate(id => ({ top: document.getElementById(id)!.getBoundingClientRect().top, writes: (window as unknown as { writes: number[] }).writes }), start.id)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', dy = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: start.x, y: start.y + dy }] })
    await send('touchStart')
    for (const n of [1, 2, 4, 5, 6, 4]) {
      await reply.edit(`Streaming result ${n}` + '\nNext line'.repeat(n))
      await p.locator(`#m-${reply.id}`, { hasText: `Streaming result ${n}` }).waitFor()
      await frames(p, 2)
      expect.soft(await read()).toEqual({ top: start.top, writes: [] })
    }
    const carrier = await long.send('Checking files')
    const job = await fetch(`${f.origin}/hub/jobs/${long.id}/stream-hold`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Checking files', value: 2, max: 4, message_id: carrier.id, state: 'running' }),
    })
    expect(job.ok).toBe(true)
    await p.locator(`#m-${carrier.id} .job-card`).waitFor()
    expect.soft(await read()).toEqual({ top: start.top, writes: [] })
    await appKeyboard(p, 200)
    await frames(p, 3)
    expect.soft(await read()).toEqual({ top: start.top, writes: [] })
    await appKeyboard(p, 0)
    // Let go without having moved the list, he is still at the newest message, and is shown it.
    await send('touchEnd')
    await expect.poll(() => target.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
    // So long a hold has opened the message's sheet. The drag is another finger's, away from the scroll bar.
    await p.keyboard.press('Escape')
    await p.locator('.sheet').waitFor({ state: 'detached' })
    start.x -= 200
    const from = await target.evaluate((el) => { (window as unknown as { writes: number[] }).writes.length = 0; return el.scrollTop })
    await send('touchStart')
    for (const dy of [8, 17, 30, 55]) { await p.waitForTimeout(20); await send('touchMove', dy) }
    await expect.poll(() => target.evaluate((el) => el.scrollTop)).toBeLessThan(from - 10)
    await long.send('-# ┣ read src/example.ts')
    await send('touchMove', 105)
    await send('touchEnd')
    await long.send('While coasting')
    await p.getByText('While coasting').last().waitFor()
    await frames(p, 16)
    expect((await read()).writes).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour || engine === 'webkit')('app: text selection keeps its place when new messages arrive', async () => {
  const p = await open('app')
  try {
    const anchor = p.locator('.chat-history .message .markdown').last()
    const top = await anchor.evaluate(el => {
      // Stand in for the app's text selection mode.
      el.style.userSelect = 'text'
      window.getSelection()!.selectAllChildren(el)
      return window.getSelection()!.getRangeAt(0).getBoundingClientRect().top
    })
    const words = await p.evaluate(() => window.getSelection()!.toString())
    expect(words.length).toBeGreaterThan(0)
    await long.send('While selected')
    await p.getByText('While selected').last().waitFor()
    await frames(p, 3)
    expect(await p.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().top)).toBe(top)
    expect(await p.evaluate(() => window.getSelection()!.toString())).toBe(words)
  } finally { await p.context().close() }
})

for (const mode of modes)
  for (const c of cases.filter((c) => (c.modes ?? modes).includes(mode)))
    test.skipIf(!behaviour || (engine === 'webkit' && Boolean(c.chromium?.includes(mode))))(`${mode}: pinned through ${c.name}`, async () => {
      await c.before?.(null as never)
      const p = await open(mode, c.thread?.() ?? long)
      try {
        base = await settle(p)
        const first = await pinned(p)
        expect(first, first ? 'pinned at first' : `pinned at first: ${saw}; again: ${await unpinned(p)}`).toBe(true)
        await c.run(p, mode)
        const after = await settle(p)
        if (c.room?.includes(mode)) {
          expect(after, 'the newest message clears the box').toBeGreaterThanOrEqual(0)
          expect(await p.evaluate(() => { const el = document.querySelector('.app > .chat .chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop }), 'the list at its end').toBeLessThanOrEqual(1)
        } else expect(Math.abs(after - base), 'the newest message moved against the box').toBeLessThanOrEqual(1)
        const still = await pinned(p)
        expect(still, still ? 'still pinned' : `still pinned: ${saw}; again: ${await unpinned(p)}`).toBe(true)
      } finally { await p.context().close() }
    }, 90_000)

// A job's state is delivered separately from the messages. It can gain its last line
// between any two frames, even with no new message and while the reply bar is open.
for (const state of ['running', 'stalled'] as const)
test.skipIf(!behaviour || engine === 'webkit')(`desktop: a ${state} job keeps the newest message pinned on its first frame`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: `Live job at the end: ${state}` })
  for (let i = 0; i < 40; i++) await thread.send(`Entry ${i}\nSecond line.\nThird line.`)
  for (let i = 0; i < 5; i++) await thread.send(`Streaming result ${i}\nNext line`.repeat(3))
  const carrier = await thread.send('Checking files')
  await thread.send('-# ┣ read src/example.ts')
  await thread.send('While coasting')
  const last = await thread.send('A message below the card')
  const report = async (changed: boolean) => {
    // A silent job is marked by the hub, with the last report's timestamp.
    // That reaches the chat by a different path from an explicit update.
    if (changed && state === 'stalled') return f.hub.jobs.sweep(performance.now() + 31_000)
    const response = await fetch(`${f.origin}/hub/jobs/${thread.id}/check-${state}`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Checking files', value: changed ? 3 : 2, max: 4, message_id: carrier.id,
        stale_after_s: 30, detail: changed ? 'One file left' : null }),
    })
    expect(response.ok).toBe(true)
  }
  await report(false)
  const p = await open('desktop', thread)
  try {
    const card = p.locator(`#m-${carrier.id} .job-card`)
    const extra = state === 'running' ? '.job-detail' : '.job-fresh'
    await p.locator(`#m-${carrier.id} .job-card.running`).waitFor()
    const row = p.locator(`#m-${last.id}`)
    if (state === 'stalled') {
      await row.hover()
      await row.locator('.message-actions').getByLabel('Reply').click()
      await p.getByRole('button', { name: 'Cancel reply' }).waitFor()
    }
    const before = await settle(p)
    expect(await pinned(p)).toBe(true)
    await card.evaluate(async (el, extra) => {
      const list = el.closest('.chat-history')!
      const footer = list.parentElement!.querySelector('.chat-foot > .footer')!
      const last = [...list.querySelectorAll('.message')].at(-1)!
      const height = el.getBoundingClientRect().height
      const sizes = () => [list.scrollHeight, list.clientHeight, list.scrollTop,
        list.querySelector('.status-room')?.clientHeight, footer.clientHeight]
      // The same probe as pinned(). Let the chat follow it, then change
      // the card with that extra height still present.
      const probe = document.createElement('div')
      probe.style.height = '80px'
      list.firstElementChild!.append(probe)
      const offsets: number[] = []
      for (let i = 0; i < 3; i++) {
        await new Promise(r => requestAnimationFrame(r))
        offsets.push(list.scrollHeight - list.clientHeight - list.scrollTop)
      }
      // What comes whole at the end glides in, the probe too: the card changes once the rows stand in their places.
      await Promise.allSettled(list.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime)).map((a) => a.finished))
      const initial = sizes()
      const sample = () => {
        if (!el.querySelector(extra)) return void requestAnimationFrame(sample)
        Object.assign(window, { firstJobFrame: {
          initial, changed: sizes(), offsets,
          growth: el.getBoundingClientRect().height - height,
          end: list.scrollHeight - list.clientHeight - list.scrollTop,
          gap: footer.getBoundingClientRect().top - last.getBoundingClientRect().bottom - probe.clientHeight,
        } })
        probe.remove()
      }
      requestAnimationFrame(sample)
    }, extra)
    await report(true)
    const frame = await p.waitForFunction(() => (window as unknown as {
      firstJobFrame?: { growth: number; end: number; gap: number; offsets: number[] }
    }).firstJobFrame)
    const seen = (await frame.jsonValue())!
    const diagnostic = JSON.stringify({ state, before, ...seen })
    if (process.env['JOB_FRAMES']) console.log('JOB_FRAME', diagnostic)
    expect(Math.abs(seen.offsets.at(-1)!), diagnostic).toBeLessThanOrEqual(1)
    expect(seen.growth).toBeGreaterThan(0)
    expect.soft(Math.abs(seen.end), diagnostic).toBeLessThanOrEqual(1)
    expect.soft(Math.abs(seen.gap - before), diagnostic).toBeLessThanOrEqual(1)
    expect(await card.evaluate((el, state) => el.classList.contains(state), state)).toBe(true)
    expect(await pinned(p)).toBe(true)
    if (state === 'running') {
      const next = await thread.send('Arrives during the check')
      await p.locator(`#m-${next.id}`).waitFor()
      expect(Math.abs((await settle(p)) - before)).toBeLessThanOrEqual(1)
      expect(await pinned(p)).toBe(true)
    }

    // The same growth below a reader who has wheeled up must leave them there.
    await report(false)
    await card.locator(extra).waitFor({ state: 'detached' })
    const list = p.locator('.app > .chat .chat-history')
    await list.hover()
    await p.mouse.wheel(0, -300)
    const scroll = () => list.evaluate(el => el.scrollTop)
    const away = await settle(p, scroll)
    expect(await pinned(p)).toBe(false)
    await report(true)
    await card.locator(extra).waitFor({ state: 'attached' })
    expect(Math.abs((await settle(p, scroll)) - away)).toBeLessThanOrEqual(1)
    expect(await pinned(p)).toBe(false)
  } finally { await p.context().close() }
}, 60_000)

// Scrolled up by his own wheel or finger: what arrives below and the box growing leave the row he
// reads where it was (on a phone, as far above the box as it was), and Jump to present is offered.
for (const mode of modes)
  test.skipIf(!behaviour || engine === 'webkit')(`${mode}: scrolled up by his own input, the row he reads stays`, async () => {
    const p = await open(mode)
    try {
      const list = (await p.locator('.app > .chat .chat-history').boundingBox())!
      const x = list.x + list.width / 2
      if (mode === 'desktop') {
        await p.mouse.move(x, list.y + list.height / 2)
        for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, -400); await frames(p, 2) }
      } else {
        for (let i = 0; i < 3; i++) await touch(p, Array.from({ length: 12 }, (_, k) => ({ x, y: list.y + 120 + k * 40 })))
      }
      await p.locator(mode === 'desktop' ? '.present-bar' : '.present-button').waitFor()
      // The row he reads: the first wholly in view below the list's top third.
      const id = await p.evaluate(() => {
        const el = document.querySelector('.app > .chat .chat-history')!, r = el.getBoundingClientRect()
        return [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].find((m) => m.getBoundingClientRect().top > r.top + r.height / 3)!.id
      })
      const at = () => p.evaluate((id) => document.getElementById(id)!.getBoundingClientRect().top, id)
      const fromBox = () => p.evaluate((id) => document.querySelector('.app > .chat .composer-box')!.getBoundingClientRect().top - document.getElementById(id)!.getBoundingClientRect().top, id)
      const read = mode === 'desktop' ? at : fromBox
      const before = await settle(p, read)
      await long.send('Something new below\nwhile he reads above.')
      await p.locator('.message', { hasText: 'Something new below' }).last().waitFor({ state: 'attached' })
      expect(Math.abs((await settle(p, read)) - before), 'a message arriving below').toBeLessThanOrEqual(1)
      await type(p, ['A draft', 'of two lines'])
      // Typing in the box leaves him where he was: back on the row, not at the end.
      const after = await settle(p, read)
      expect(Math.abs(after - before), 'the box growing').toBeLessThanOrEqual(1)
      expect(await pinned(p), 'still detached').toBe(false)
      await p.locator(mode === 'desktop' ? '.present-bar' : '.present-button').waitFor()
    } finally { await p.context().close() }
  }, 90_000)
