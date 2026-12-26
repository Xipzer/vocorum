// Several things keep his place in a chat: the list at its newest message (follow.ts), the row he reads and the pane's
// size (Chat.tsx), what a line opens (unfold.ts), an older page landing (useMessageHistory.ts) and the keyboard (keyboard.ts). When two of them acted in
// the same moment the last one won and he was moved (R006, R004, the early Jump undone). Here every two of them act in
// one frame, motion on, and leave him where they do one after the other.
import type { Page } from 'playwright-core'
import type { Message, ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, keyboardSaid, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { inTurn } from './helpers.ts'

let f: Fold, thread: ThreadChannel
const rows: Message[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  thread = await f.demo.kimaki.threads.create({ name: 'Two at once' }) as ThreadChannel
  for (let i = 0; i < 100; i++) {
    rows.push(await thread.send(`Row ${i}`))
    if (i === STEPS) for (let n = 0; n < 5; n++) await thread.send(`-# ┣ shell _Step ${n}_`)
  }
}, 120_000)
afterAll(async () => { await f?.stop() })

const ACTS = ['a new message', 'an edit above him', 'the box grows', 'an older page', 'the keyboard', 'a jump', 'steps opened'] as const
type Act = (typeof ACTS)[number]
type Gates = { act: (acts: Act[]) => Promise<void>; waiting: () => { frames: string[]; pages: number } }

// What the hub says is held in the page itself, so that two answers can be let go in one frame.
const GATES = `(() => {
  const frames = [], pages = []
  let shut = false
  window.WebSocket = class extends window.WebSocket {
    constructor(...a) {
      super(...a)
      let hears = null
      Object.defineProperty(this, 'onmessage', { get: () => hears, set: (fn) => { hears = fn } })
      this.addEventListener('message', (e) => {
        const type = typeof e.data === 'string' && /"t":"(MESSAGE_CREATE|MESSAGE_UPDATE)"/.exec(e.data)?.[1]
        // All from the first held one on, in the hub's order: one that comes after another would make it old news.
        if (shut) frames.push({ type, go: () => hears?.call(this, e) })
        else hears?.call(this, e)
      })
    }
  }
  const ask = window.fetch
  window.fetch = async (...a) => {
    const url = String(a[0]?.url ?? a[0]), res = await ask(...a)
    if (!/messages\\?.*before=/.test(url)) return res
    const body = await res.text()
    await new Promise((go) => pages.push(go))
    return new Response(body, { status: res.status, headers: res.headers })
  }
  const say = (type) => { const at = frames.findIndex((x) => x.type === type); if (at >= 0) for (const x of frames.splice(0, at + 1)) x.go() }
  window.gates = {
    shut: () => { shut = true },
    waiting: () => ({ frames: frames.map((x) => x.type), pages: pages.length }),
    act: (acts) => new Promise((done) => requestAnimationFrame(() => {
      for (const act of acts) {
        if (act === 'a new message') say('MESSAGE_CREATE')
        if (act === 'an edit above him') say('MESSAGE_UPDATE')
        if (act === 'an older page') for (const go of pages.splice(0)) go()
        if (act === 'the keyboard') window.keyboardUp()
        if (act === 'steps opened') document.querySelector('.app > .chat button.steps').click()
        if (act === 'a jump') location.hash = window.jumpTo
        if (act === 'the box grows') {
          const box = document.querySelector('.app > .chat .composer textarea')
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'one\\ntwo\\nthree\\nfour')
          box.dispatchEvent(new Event('input', { bubbles: true }))
        }
      }
      done()
    })),
  }
})()`

const gates = (p: Page) => ({
  act: (acts: Act[]) => p.evaluate((acts) => (window as unknown as { gates: Gates }).gates.act(acts), acts),
  waiting: () => p.evaluate(() => (window as unknown as { gates: Gates }).gates.waiting()),
})
// HERE stands well over the end, or the reader of an older message is one at the newest.
const EDITED = 62, STEPS = 65, HERE = 68, TARGET = 57

/** One reader, at the newest message or at row HERE; `steps` act one after the other, those in one step in one frame. */
async function reader(at: 'the newest message' | 'an older one', steps: Act[][], loading = true) {
  const acts = steps.flat()
  await rows[EDITED]!.edit(`Row ${EDITED}`)
  const newest = (await thread.messages.fetch({ limit: 1 })).first()!
  await f.hub.events.flush()
  let more: Message | undefined
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    await p.addInitScript(GATES)
    // Its text and not an eval: the page's own rules forbid that.
    await p.addInitScript(`window.keyboardUp = () => { ${keyboardSaid(300)} }`)
    await f.go(p, `#/c/${thread.id}`)
    await p.waitForFunction("'kbOverlay' in document.documentElement.dataset")
    const list = p.locator('.app > .chat .chat-history')
    await list.locator(`#m-${newest.id}`).waitFor()
    const g = gates(p)
    // Up a little at a time, as a hand does, until the older page has been asked for; then to where he reads.
    const to = (row: string | null) => list.evaluate((el, id) => {
      const top = id ? el.scrollTop + document.getElementById(`m-${id}`)!.getBoundingClientRect().top - el.getBoundingClientRect().top - 200 : el.scrollHeight
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: top - el.scrollTop, bubbles: true }))
      el.scrollTop = top
    }, row)
    await p.waitForTimeout(700)
    await to(rows[HERE]!.id)
    await expect.poll(async () => (await g.waiting()).pages, { timeout: 8000 }).toBeGreaterThan(0)
    if (!loading) {
      await g.act(['an older page'])
      await list.locator(`#m-${rows[5]!.id}`).waitFor({ state: 'attached' })
      await to(rows[HERE]!.id)
    }
    if (at === 'the newest message') await to(null)
    await p.waitForTimeout(700)
    await p.evaluate((jump) => {
      Object.assign(window, { jumpTo: jump })
      ;(window as unknown as { gates: { shut(): void } }).gates.shut()
    }, `#/c/${thread.id}/${rows[TARGET]!.id}`)
    for (const act of acts) {
      if (act === 'a new message') more = await thread.send('One more')
      if (act === 'an edit above him') await rows[EDITED]!.edit(`Row ${EDITED}\nis\nmuch\nlonger\nnow`)
    }
    await f.hub.events.flush()
    const wanted = [...(acts.includes('a new message') ? ['MESSAGE_CREATE'] : []), ...(acts.includes('an edit above him') ? ['MESSAGE_UPDATE'] : [])]
    await expect.poll(async () => { const { frames } = await g.waiting(); return wanted.every((w) => frames.includes(w)) }).toBe(true)
    for (const step of steps) {
      await g.act(step)
      await p.waitForTimeout(1300)
    }
    const place = await list.evaluate((el, { here, target, edited }) => {
      const view = el.getBoundingClientRect()
      const top = (id: string) => { const row = document.getElementById(`m-${id}`); return row ? Math.round(row.getBoundingClientRect().top - view.top) : null }
      const foot = document.querySelector('.app > .chat .composer-box')!.getBoundingClientRect().top
      const last = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].at(-1)!
      return { short: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), here: top(here), target: top(target), over: Math.round(foot - last.getBoundingClientRect().bottom), rows: el.querySelectorAll('[id^="m-"]').length, last: last.innerText, edited: document.getElementById(`m-${edited}`)?.innerText ?? '', kb: document.documentElement.dataset.kb }
    }, { here: rows[HERE]!.id, target: rows[TARGET]!.id, edited: rows[EDITED]!.id })
    // Each did act, or the place says nothing.
    if (more) expect(place.last).toContain('One more')
    if (acts.includes('an edit above him')) expect(place.edited).toContain('longer')
    if (acts.includes('an older page')) expect(place.rows).toBeGreaterThan(90)
    if (acts.includes('the keyboard')) expect(place.kb).toBe('open')
    if (acts.includes('steps opened')) expect(await list.locator('.steps-list').count()).toBe(1)
    return { short: place.short, here: place.here, target: place.target, over: place.over, rows: place.rows }
  } finally { await p.context().close(); await more?.delete() }
}

const PAIRS = (['the newest message', 'an older one'] as const).flatMap((at) => ACTS.flatMap((one, i) => ACTS.slice(i + 1).map((two) => ({ at, one, two }))))
for (const { at, one, two } of inTurn(PAIRS, 6))
  test.skipIf(!behaviour)(`at ${at}: ${one} and ${two} in one frame leave him where they do one after the other`, async () => {
    const what = one === 'a jump' || two === 'a jump' ? 'target' : at === 'the newest message' ? 'short' : 'here'
    const [ab, ba] = [await reader(at, [[one], [two]]), await reader(at, [[two], [one]])]
    if (what === 'here') expect(Math.min(ab.short, ba.short), 'he does read further up').toBeGreaterThan(100)
    const both = [await reader(at, [[one, two]]), await reader(at, [[two, one]])]
    for (const now of both) {
      expect.soft(now[what]).not.toBeNull()
      expect.soft(Math.min(...[ab, ba].map((r) => Math.abs(r[what]! - now[what]!)))).toBeLessThanOrEqual(1)
      if (what === 'short') expect.soft(now.short).toBeLessThanOrEqual(1)
    }
  }, 90_000)

// While an older page is on its way what he opens is there at once; without one its way is shown, and that too starts
// from the pane as it is then.
test.skipIf(!behaviour)('at an older one, all of the chat loaded: the box grows and steps opened in one frame leave him where they do one after the other', async () => {
  const [ab, ba] = [await reader('an older one', [['the box grows'], ['steps opened']], false), await reader('an older one', [['steps opened'], ['the box grows']], false)]
  const both = [await reader('an older one', [['the box grows', 'steps opened']], false), await reader('an older one', [['steps opened', 'the box grows']], false)]
  expect(ab.here).toBe(ba.here)
  for (const now of both) expect.soft(Math.abs(now.here! - ab.here!)).toBeLessThanOrEqual(1)
}, 90_000)
