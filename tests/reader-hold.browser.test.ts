// What he reads stays where it is when rows above it change by themselves (coordinator, 19 Dec 23:39, from his
// complaint of a chat that moves under him). Chromium anchors scrolling by itself; WebKit, the engine of his iPhone
// and of the Mac app, does not, and a reader who had scrolled up was moved by every change of height above him:
// a message edited, a row deleted, an embed or a picture that came late, rows read again from the hub. Each of
// those here, on a phone as the app, scrolled up, with no hand on the list. And what must still move him: his
// own scroll, and the end kept at the end. Synthetic chats on a test hub (FOLD_ENGINE=webkit for his engine).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { coasted, fling } from './fling-kit.ts'

let f: Fold
let n = 0
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const line = (label: string) => `${label}\nThe second line of ${label}.\nAnd a third line, so a row is taller.`
const history = (p: Page) => p.locator('.app > .chat .chat-history')
const top = (p: Page, id: string) => p.locator(`#m-${id}`).evaluate((el) => Math.round(el.getBoundingClientRect().top * 10) / 10)
const fromEnd = (p: Page) => history(p).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
// The first message he sees any of, and where it stands.
const firstSeen = async (p: Page) => {
  const id = await history(p).evaluate((el) => { const view = el.getBoundingClientRect(); return [...el.querySelectorAll('[id^="m-"]')].find((r) => r.getBoundingClientRect().bottom > view.top + 1)!.id.slice(2) })
  return { id, top: await top(p, id) }
}
const frame = (p: Page) => p.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

async function open(count = 60) {
  const th = await f.demo.kimaki.threads.create({ name: `Reader hold ${++n}` })
  const sent = []
  for (let i = 0; i < count; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page('phone', {}, { touch: true, ios: true })
  await f.go(p, `#/c/${th.id}`)
  await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
  await p.waitForTimeout(500)
  return { th, sent, p }
}
// Scrolled up, as a scroll of his: the message `id` across the line a phone keeps, the pane's foot by the message
// box (its top 40 px above it), so it is what he reads; the rows over it fill the view.
const readAt = async (p: Page, id: string) => {
  await p.locator(`#m-${id}`).evaluate((row) => {
    const el = row.closest<HTMLElement>('.chat-history')!
    el.scrollTop += row.getBoundingClientRect().top - (el.getBoundingClientRect().bottom - 40)
  })
  await p.waitForTimeout(400)
}
// Every frame from now: where the message `id` is. A change that moves it for one frame and back is a jolt.
// As that frame is painted: an intersection is taken after the page's own frame and size callbacks have run.
const watch = (p: Page, id: string) => p.evaluate((id) => {
  const w = window as unknown as { __tops: number[]; __watching: boolean }
  w.__tops = []
  w.__watching = true
  const step = () => {
    if (!w.__watching) return
    const row = document.getElementById(`m-${id}`)
    const painted = new IntersectionObserver(([seen]) => { painted.disconnect(); w.__tops.push(Math.round(seen!.boundingClientRect.top)) })
    if (row) painted.observe(row)
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}, id)
const watched = (p: Page) => p.evaluate(() => { const w = window as unknown as { __tops: number[]; __watching: boolean }; w.__watching = false; return w.__tops })

// A wheel moves far enough to ask for an older page. The history anchor has already
// kept the reader in place when the new rows land. The row hold must not repeat it.
test.skipIf(!behaviour)('a desktop wheel that loads an older page keeps its whole step, once, after the wheel stops', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Reader hold ${++n}` })
  const sent = []
  for (let i = 0; i < 100; i++) sent.push(await th.send(`Before ${i}\nThe second line of Before ${i}.`))
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await expect.poll(() => fromEnd(p)).toBe(0)
    await frame(p)
    const box = (await history(p).boundingBox())!
    const id = sent.at(-8)!.id
    const was = await top(p, id)
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.wheel(0, -400)
    await p.locator(`#m-${sent[0]!.id}`).waitFor({ state: 'attached' })
    await p.waitForTimeout(800)
    expect(Math.abs(await top(p, id) - was - 400)).toBeLessThanOrEqual(2)
    expect(Math.abs(await fromEnd(p) - 400)).toBeLessThanOrEqual(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone, as the app, scrolled up: a message above him edited taller, then shorter, then deleted, does not move what he reads, on any frame', async () => {
  const { sent, p } = await open()
  try {
    const reading = sent[40]!.id
    await readAt(p, reading)
    const held = await top(p, reading)
    await watch(p, reading)
    // Two rows above him: one in view above the line he reads, one out of view.
    await sent[38]!.edit(line('Message 38') + '\nIt was edited.\nIt is longer now.\nBy four lines.\nAt least.')
    await expect.poll(() => p.locator(`#m-${sent[38]!.id}`).innerText()).toContain('At least.')
    await frame(p)
    expect(await top(p, reading), 'grown above').toBe(held)
    await sent[30]!.edit('Short now.')
    await expect.poll(() => p.locator(`#m-${sent[30]!.id}`).innerText()).toContain('Short now.')
    await frame(p)
    expect(await top(p, reading), 'shrunk above').toBe(held)
    await sent[36]!.delete()
    await expect.poll(() => p.locator(`#m-${sent[36]!.id}`).count()).toBe(0)
    await frame(p)
    expect(await top(p, reading), 'deleted above').toBe(held)
    const tops = await watched(p)
    expect(tops.filter((t) => Math.abs(t - Math.round(held)) > 1), 'frames where it moved').toEqual([])
  } finally { await p.context().close() }
}, 300_000)

// An agent at work changes more than words: a line between two folds of steps goes, so they become one; a step turns
// into an answer, so one fold becomes two; a message gets a job card, which shrinks to a line when the job is over.
test.skipIf(!behaviour)('a phone, as the app, scrolled up: folds that join and split above him, and a job card that comes and shrinks, do not move him', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Reader hold ${++n}` })
  const step = (i: number) => th.send(`-# \u2523 shell _step ${i}_`)
  for (let i = 0; i < 30; i++) await th.send(line(`Before ${i}`))
  for (let i = 0; i < 4; i++) await step(i)
  const between = await th.send(line('Between'))
  const turns = await step(4)
  for (let i = 5; i < 8; i++) await step(i)
  const copy = await th.send('The copy')
  const sent = []
  for (let i = 0; i < 24; i++) sent.push(await th.send(line(`After ${i}`)))
  const job = (more: object) => f.hub.events.send('THREAD_JOB', { thread_id: th.id, job: { thread_id: th.id, id: 'copy', label: 'Packing', state: 'running', value: 2, max: 8, message_id: copy.id, started_at: 100, updated_at: 101, detail: 'Two of eight', ...more } }, { channelId: th.id })
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await p.waitForTimeout(500)
    // Two messages under all of it, so the folds and the card are in view above what he reads.
    const reading = sent[2]!.id, folds = history(p).locator('button.steps')
    await readAt(p, reading)
    const held = await top(p, reading), tall = () => history(p).evaluate((el) => el.scrollHeight)
    expect(await folds.count()).toBe(2)
    await watch(p, reading)
    let was = await tall()
    const changed = async (what: string) => {
      await expect.poll(tall, { message: what }).not.toBe(was)
      await frame(p)
      expect(await top(p, reading), what).toBe(held)
      was = await tall()
    }
    await between.delete()
    await expect.poll(() => folds.count()).toBe(1)
    await changed('two folds became one')
    await turns.edit(line('An answer'))
    await expect.poll(() => folds.count()).toBe(2)
    await changed('one fold became two')
    job({})
    await p.locator(`#m-${copy.id} .job-card`).getByText('Two of eight').waitFor()
    await changed('a job card came')
    job({ state: 'done', value: 8, updated_at: 110, ended_at: 110 })
    await p.locator(`#m-${copy.id} .job-card summary`).waitFor()
    await changed('the job was over')
    expect((await watched(p)).filter((t) => Math.abs(t - Math.round(held)) > 1), 'frames where it moved').toEqual([])
  } finally { await p.context().close() }
}, 300_000)

test.skipIf(!behaviour)('a phone, as the app, scrolled up: two rows above him changed at once, one taller and one as much shorter, and an embed that comes late, do not move him', async () => {
  const { sent, p } = await open()
  try {
    const reading = sent[44]!.id
    await readAt(p, reading)
    const held = await top(p, reading)
    // A picture that gets its height late, in a row above him (as an embed's image does).
    await p.locator(`#m-${sent[42]!.id}`).evaluate((row) => {
      const late = document.createElement('div')
      late.className = 'late-picture'
      late.style.height = '0px'
      row.append(late)
    })
    await frame(p)
    await p.locator(`#m-${sent[42]!.id} .late-picture`).evaluate((el) => { (el as HTMLElement).style.height = '180px' })
    await frame(p)
    expect(await top(p, reading), 'a picture above came late').toBe(held)
    // The same list height: one row taller by as much as another gets shorter.
    await p.evaluate(({ a, b }) => {
      document.querySelector<HTMLElement>(`#m-${a} .late-picture`)!.style.height = '60px'
      const other = document.createElement('div')
      other.style.height = '120px'
      document.querySelector(`#m-${b}`)!.append(other)
    }, { a: sent[42]!.id, b: sent[41]!.id })
    await frame(p)
    expect(await top(p, reading), 'one taller, one shorter').toBe(held)
  } finally { await p.context().close() }
}, 300_000)

test.skipIf(!behaviour)('a phone, as the app: what changes below what he reads, his own scroll and the end are as before', async () => {
  const { th, sent, p } = await open()
  try {
    const reading = sent[40]!.id
    await readAt(p, reading)
    const held = await top(p, reading)
    // Below him: what is under it moves, he does not.
    const below = await top(p, sent[42]!.id)
    await sent[41]!.edit(line('Message 41') + '\nLonger.\nLonger still.')
    await expect.poll(() => p.locator(`#m-${sent[41]!.id}`).innerText()).toContain('Longer still.')
    await frame(p)
    expect(await top(p, reading)).toBe(held)
    expect(await top(p, sent[42]!.id)).toBeGreaterThan(below + 20)
    // He reads at the foot: rows above that change in view move up, away from it; his row stays.
    const over = await top(p, sent[38]!.id)
    await sent[39]!.edit('Short.')
    await expect.poll(() => p.locator(`#m-${sent[39]!.id}`).innerText()).toContain('Short.')
    await frame(p)
    expect(await top(p, reading)).toBe(held)
    expect(await top(p, sent[38]!.id)).toBeGreaterThan(over + 20)
    // His own scroll is his: the hold does not take him back.
    await history(p).evaluate((el) => { el.scrollTop -= 300 })
    await p.waitForTimeout(300)
    expect(Math.round(await top(p, reading) - held)).toBe(300)
    // At the end, a row above that grows keeps him at the end, and a message that comes is followed.
    await history(p).evaluate((el) => { el.scrollTop = el.scrollHeight })
    await p.waitForTimeout(400)
    await sent[55]!.edit(line('Message 55') + '\nGrown.\nGrown more.')
    await expect.poll(() => p.locator(`#m-${sent[55]!.id}`).innerText()).toContain('Grown more.')
    await frame(p)
    expect(await fromEnd(p)).toBeLessThanOrEqual(3)
    const next = await th.send(line('Arrived'))
    await p.locator(`#m-${next.id}`).waitFor()
    await frame(p)
    expect(await fromEnd(p)).toBeLessThanOrEqual(3)
  } finally { await p.context().close() }
}, 300_000)

// A change above him while the list still coasts from his fling: the hold writes nothing then (a write of the offset
// during a coast loses to it on iOS) and puts nothing back once the coast is over: a jump of a list at rest would be
// worse than a shift inside motion he made (ruled 19 Dec 23:52). The coast is modelled: after a finger's drag the
// offset is written every frame along its own path, whatever else writes it.
test.skipIf(!behaviour)('a phone, as the app: a row above him that grows while the list coasts from his fling: nothing is written against the coast, and nothing put back after it', async () => {
  const { sent, p } = await open()
  try {
    await readAt(p, sent[40]!.id)
    const from = await history(p).evaluate((el) => el.scrollTop)
    // The coast: a drag of 90 px toward older, then 600 px more over 2000 ms.
    await fling(history(p), -600, 2000)
    await p.waitForTimeout(250)
    // Mid-coast: a row above the view grows by four lines.
    await sent[20]!.edit(line('Message 20') + '\nGrown while he coasted.\nTwo.\nThree.\nFour.')
    const end = (await coasted(history(p))).top
    expect(end).toBeLessThan(from - 500)
    // The coast had the last word, and once it is over nothing he sees moves, also as older messages join above.
    const seen = await firstSeen(p)
    await expect.poll(() => p.locator(`#m-${sent[20]!.id}`).innerText()).toContain('Four.')
    await p.waitForTimeout(1200)
    expect(Math.abs(await top(p, seen.id) - seen.top)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 300_000)

// The status bar's tap runs the chat to its top (status-tap.ts, through scrollList): the hold stands back while that
// run travels, as it does for the chat's own runs, and at the top it keeps the top. A picture in view getting its
// height on the way must not take him off the top he tapped for (reviewer, batch552 R1).
// Nor may an older page landing in the middle of the run stop it there: it joins once he is at the top.
for (const page of [false, true]) test.skipIf(!behaviour)(`a phone, as the app: the status-bar tap to the top, a picture in view${page ? ' and an older page' : ''} coming late on the way, ends at the top`, async () => {
  const { th, sent, p } = await open(page ? 160 : 50)
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  let asked = 0, land = () => {}
  const landing = new Promise<void>((done) => { land = done })
  await p.route((u) => u.pathname === `/client/channels/${th.id}/messages` && u.searchParams.has('before'), async (r) => { asked++; await landing; await r.fallback() })
  try {
    await readAt(p, sent[sent.length - (page ? 22 : 10)]!.id)
    if (page) await expect.poll(() => asked).toBe(1)
    const oldest = await history(p).evaluate((el) => { const row = el.querySelector('[id^="m-"]')!; return { id: row.id.slice(2), under: row.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop } })
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:status-tap')))
    await p.waitForTimeout(120)
    land()
    await history(p).evaluate((el, id) => {
      const box = el.getBoundingClientRect()
      const row = [...el.querySelectorAll<HTMLElement>('.message')].find((r) => { const b = r.getBoundingClientRect(); return r.id !== `m-${id}` && b.top > box.top + 40 && b.bottom < box.bottom - 120 })
      const late = document.createElement('div'); late.style.height = '180px'; row?.append(late)
    }, oldest.id)
    await p.waitForTimeout(1500)
    // The top he tapped for: the oldest message there was stands where the top of the list had it (its foot: it loses
    // its name as it follows on). Older ones that join as he gets there go above.
    const under = await history(p).evaluate((el, id) => document.getElementById(`m-${id}`)!.getBoundingClientRect().bottom - el.getBoundingClientRect().top, oldest.id)
    expect(Math.abs(under - oldest.under)).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
}, 300_000)

// What his press brings changes the message he pressed (words under its button, the answer drawn in): that message is
// what his eyes are on, so it is the one kept, not the row at the reading line (reviewer, batch552 D1).
test.skipIf(!behaviour)('a phone, as the app, scrolled up: the message he pressed, made taller after the press, keeps its place', async () => {
  const { sent, p } = await open()
  try {
    await readAt(p, sent[40]!.id)
    const pressed = sent[37]!.id
    const before = await top(p, pressed)
    await p.locator(`#m-${pressed} .message-content, #m-${pressed}`).first().tap()
    await p.waitForTimeout(300)
    const at = await top(p, pressed)
    await sent[37]!.edit(line('Message 37') + '\nThe answer came.\nIt is drawn in.\nUnder the question.')
    await expect.poll(() => p.locator(`#m-${pressed}`).innerText()).toContain('Under the question.')
    await frame(p)
    await p.waitForTimeout(300)
    expect({ before, after: await top(p, pressed) }).toEqual({ before, after: at })
  } finally { await p.context().close() }
}, 300_000)

// The outline of messages still to come (a gap) in view, the row he reads under it: when those messages land in the
// outline, what is under it moves down by all of them. Keeping that row would carry the view along to the newest
// (found by the entry placement: 3332 px). What is above the outline is kept instead (the row he was placed at).
test.skipIf(!behaviour)('a phone, as the app, scrolled up: the messages of an outline in view land, and what is above the outline stays', async () => {
  const { sent, p } = await open()
  try {
    await readAt(p, sent[40]!.id)
    const above = sent[36]!.id
    // An outline under the row above, in view, as a gap's (its messages on their way); then a scroll notes the place.
    await p.locator(`#m-${above}`).evaluate((row) => {
      const gap = document.createElement('div'); gap.className = 'history-gap'; gap.style.height = '120px'; gap.id = 'probe-gap'
      row.after(gap)
      const el = row.closest<HTMLElement>('.chat-history')!
      el.dispatchEvent(new Event('scroll'))
    })
    await p.waitForTimeout(300)
    const held = await top(p, above)
    // The page lands in the outline: 3000 px of messages.
    await p.evaluate(() => { const g = document.getElementById('probe-gap')!; g.style.height = '3000px' })
    await frame(p)
    await p.waitForTimeout(300)
    expect(await top(p, above)).toBe(held)
  } finally { await p.context().close() }
}, 300_000)

// An iPad's trackpad (his report, 20 Dec 12:02): its two-finger scroll is a stream of small wheel events with no
// touch, and a write of the offset by script during it ends the native glide on iOS. A row above him that grows
// while it runs is his scroll's to carry: the hold writes nothing until the stream has stopped (follow.handOn).
test.skipIf(!behaviour)('an iPad with a trackpad, scrolling: a row above that grows meanwhile brings no write of the offset', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Reader hold ${++n}` })
  const sent = []
  for (let i = 0; i < 60; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page({ width: 1024, height: 768 }, {}, { ios: true })
  // As script sees an iPad: the primary pointer coarse, no hover. Every write of the list's offset is counted.
  await p.addInitScript(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q: string) => {
      const m = real(q)
      const coarse = /\(pointer:\s*coarse\)/.test(q) || /\(hover:\s*none\)/.test(q), fine = /\(pointer:\s*fine\)/.test(q) || /\(hover:\s*hover\)/.test(q)
      if (!coarse && !fine) return m
      return { matches: coarse && !fine, media: q, onchange: null, addEventListener: m.addEventListener.bind(m), removeEventListener: m.removeEventListener.bind(m), addListener: m.addListener.bind(m), removeListener: m.removeListener.bind(m), dispatchEvent: m.dispatchEvent.bind(m) } as MediaQueryList
    }
    const w = window as unknown as { __writes: number }
    w.__writes = 0
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: d.get, set(v: number) { if ((this as Element).classList.contains('chat-history')) w.__writes++; d.set!.call(this, v) } })
  })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await p.waitForTimeout(600)
    const box = (await history(p).boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    // Up a screen first, so he is reading, not at the end.
    for (let i = 0; i < 20; i++) { await p.mouse.wheel(0, -30); await p.waitForTimeout(16) }
    await p.waitForTimeout(600)
    await p.evaluate(() => { (window as unknown as { __writes: number }).__writes = 0 })
    for (let i = 0; i < 30; i++) {
      await p.mouse.wheel(0, -8)
      if (i === 10) await history(p).evaluate((el) => {
        const view = el.getBoundingClientRect()
        // Wholly above what he sees: the rows in view are pushed down by it, which the hold would undo.
        const row = [...el.querySelectorAll<HTMLElement>('.message')].reverse().find((r) => r.getBoundingClientRect().bottom < view.top - 20)!
        const late = document.createElement('div'); late.style.height = '180px'; row.append(late)
      })
      await p.waitForTimeout(16)
    }
    const during = await p.evaluate(() => (window as unknown as { __writes: number }).__writes)
    expect(during).toBe(0)
  } finally { await p.context().close() }
}, 300_000)

// The same, and what the change moved is not lost (reviewer 1d, M1): once his stream has stopped, the
// message he read is put back where his own scroll took it, as if the row above had not grown.
test.skipIf(!behaviour)('an iPad with a trackpad: a row above that grew during the scroll is put back once it stops', async () => {
  const th = await f.demo.kimaki.threads.create({ name: `Reader hold ${++n}` })
  const sent = []
  for (let i = 0; i < 60; i++) sent.push(await th.send(line(`Message ${i}`)))
  const p = await f.page({ width: 1024, height: 768 }, {}, { ios: true })
  await p.addInitScript(() => {
    // And as the stylesheet sees one (53-...css: a touch screen's list has no anchoring of the engine's own).
    document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = '.chat-history { overflow-anchor: none; }'; document.head.append(st) })
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q: string) => {
      const m = real(q)
      const coarse = /\(pointer:\s*coarse\)/.test(q) || /\(hover:\s*none\)/.test(q), fine = /\(pointer:\s*fine\)/.test(q) || /\(hover:\s*hover\)/.test(q)
      if (!coarse && !fine) return m
      return { matches: coarse && !fine, media: q, onchange: null, addEventListener: m.addEventListener.bind(m), removeEventListener: m.removeEventListener.bind(m), addListener: m.addListener.bind(m), removeListener: m.removeListener.bind(m), dispatchEvent: m.dispatchEvent.bind(m) } as MediaQueryList
    }
  })
  try {
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${sent.at(-1)!.id}`).waitFor()
    await p.waitForTimeout(600)
    const box = (await history(p).boundingBox())!
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 20; i++) { await p.mouse.wheel(0, -30); await p.waitForTimeout(16) }
    await p.waitForTimeout(600)
    // The message across the middle of the view, and where it stands.
    const mark = await history(p).evaluate((el) => {
      const view = el.getBoundingClientRect(), mid = view.top + view.height / 2
      const row = [...el.querySelectorAll<HTMLElement>('.message')].find((r) => { const b = r.getBoundingClientRect(); return b.top <= mid && b.bottom > mid })!
      return { id: row.id, top: row.getBoundingClientRect().top, scroll: el.scrollTop }
    })
    const top = () => p.locator(`#${mark.id}`).evaluate((r) => r.getBoundingClientRect().top)
    for (let i = 0; i < 30; i++) {
      await p.mouse.wheel(0, -8)
      if (i === 10) await history(p).evaluate((el) => {
        const view = el.getBoundingClientRect()
        const row = [...el.querySelectorAll<HTMLElement>('.message')].reverse().find((r) => r.getBoundingClientRect().bottom < view.top - 20)!
        const late = document.createElement('div'); late.style.height = '180px'; row.append(late)
      })
      await p.waitForTimeout(16)
    }
    // His scroll asked 240 px: the message is that far lower, and no further.
    await p.waitForTimeout(800)
    const moved = (await top()) - mark.top
    expect(Math.abs(moved - 240), JSON.stringify({ moved })).toBeLessThanOrEqual(2)
  } finally { await p.context().close() }
}, 300_000)
