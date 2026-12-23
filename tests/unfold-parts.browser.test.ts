// What a line opens in a chat moves the rows' parts by transform (web/src/unfold.ts), and a part that is moved becomes the
// frame of what is placed absolutely in it. So every part of every row, those placed against the row above all (the
// face, a follow-up's time, the toolbar, the reply's line, the thread's spine), is looked at on the way: it starts where it
// stood, ends where it stands, and in between goes straight from the one to the other, never sideways and never hidden.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const words = 'The tide stood at the third mark and the wind had gone round to the west.\n'.repeat(5)
type What = 'steps' | 'thought' | 'transcript' | 'follow-up'
type Where = 'at the end' | 'further up'
const LINE: Record<What, string> = { steps: 'button.steps', thought: '.step-line:has(.step-toggle)', transcript: '.voice-words > summary', 'follow-up': '.voice-words > summary' }
const noted = (what: What) => what === 'transcript' || what === 'follow-up'


/** A chat whose steps, or whose voice note, stand in a row with a face, with all a row can have about it. */
async function scene(p: Page, what: What, where: Where) {
  // The voice note stands in a channel, where a thread can hang from it.
  const name = `harbour ${what} ${where}`
  const thread = noted(what) ? await f.demo.kimaki.guild.channels.create({ name: name.replaceAll(' ', '-') }) : await f.demo.kimaki.threads.create({ name })
  for (let i = 0; i < 14; i++) await thread.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i}.`)
  const asked = await thread.send('What did the harbour book say?')
  const own: string[] = []
  if (what === 'follow-up') await thread.send('It is in the book, listen.')
  if (noted(what)) {
    const note = await thread.send(words)
    await note.react('🌊')
    if (what === 'transcript') await note.startThread({ name: 'The third mark' })
    own.push(note.id)
  } else for (let i = 0; i < 6; i++) own.push((await thread.send(i ? `-# ┣ shell _Sound the harbour at mark ${i}_` : '-# thought · 34s · The mark comes from the survey')).id)
  for (let i = 0; i < (where === 'at the end' ? 1 : 14); i++) await thread.send(`The chart is drawn, sheet ${i}.\n\nIt lies in the drawer under the window.`)
  await p.route('**/attachments/71/**', (r) => r.abort())
  // The WebKit of this Linux ends the page at any sound: there the note has its look and no player.
  if (engine === 'webkit') await p.addInitScript(() => {
    const make = document.createElement.bind(document) as (tag: string, how?: ElementCreationOptions) => HTMLElement
    document.createElement = ((tag: string, how?: ElementCreationOptions) => tag === 'audio' ? Object.assign(make('span'), { pause() {}, load() {}, play: async () => {}, paused: true, duration: NaN, currentTime: 0 }) : make(tag, how)) as typeof document.createElement
  })
  // Its machine tells the thoughts' words; what it tells of the steps comes later than the motion and is not this test's.
  if (what === 'thought') await p.route('**/client/threads/*/steps?*', (r) => r.fulfill({ json: { next: null, steps: [
    { id: 'a', at: 1, line: '-# thought · 34s · The mark comes from the survey', text: '**Where the mark comes from**\n\nThe chart has none.\n\nSo it must be in the survey.' },
    ...[1, 2, 3, 4, 5].map((i) => ({ id: `s${i}`, at: 1 + i, line: `-# ┣ shell _Sound the harbour at mark ${i}_` })),
  ] } }))
  // The question is another's, so the answer's first row has its own face.
  await p.route((u) => u.pathname === `/client/channels/${thread.id}/messages`, async (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    const page = await (await r.fetch()).json() as { messages: Array<Record<string, unknown>> }
    await r.fulfill({ json: { ...page, messages: page.messages.map((m) => {
      if (m['id'] === asked.id) return { ...m, author: { id: '900000000000000001', username: 'maple', global_name: 'Maple', avatar: null, bot: false } }
      if (!noted(what) || m['id'] !== own[0]) return m
      return {
        ...m, flags: 8192, voice_note: { attachment_id: '71', duration_secs: 1 }, attachments: [{ id: '71', filename: 'note.wav', content_type: 'audio/wav', size: 16044, url: '/attachments/71/note.wav?ex=12&hm=ab' }],
        ...(what === 'transcript' && { type: 19, message_reference: { type: 0, channel_id: thread.id, message_id: asked.id }, referenced_message: { ...m, id: asked.id, content: 'What did the harbour book say?' } }),
      }
    }) } })
  })
  await f.go(p, `#/c/${thread.id}`)
  const line = p.locator(LINE[what])
  if (what === 'thought') { await p.locator('button.steps').click(); await line.waitFor() } else await line.waitFor({ state: 'attached' })
  await p.waitForTimeout(700)
  if (where === 'further up') {
    await line.evaluate((e) => { const pane = e.closest('.chat-history')!; pane.scrollTop += e.getBoundingClientRect().top - pane.getBoundingClientRect().top - 260 })
    await p.waitForTimeout(500)
  }
  return line
}

type Box = { what: string; placed: boolean; x: number; y: number; w: number; h: number; seen: boolean }
type Seen = Array<{ before: Box; way: Box[]; after: Box }>
/** Presses `line` and holds the motion at each of `at` ms: where every part of the rows in view is, before, on the way and after. */
const press = (p: Page, line: string, at: number[]) => p.evaluate(async ({ line, at }) => {
  const pane = document.querySelector<HTMLElement>('.app > .chat .chat-history')!, view = pane.getBoundingClientRect()
  const head = pane.querySelector<HTMLElement>(line)!
  const parts = [...pane.querySelectorAll<HTMLElement>('.message *')].filter((e) => {
    // The word on a thought's button is another when it is open.
    if (e.matches('.step-toggle')) return false
    if (e.closest('svg') !== (e.matches('svg') ? e : null) || e.closest('.steps svg, .visually-hidden, details > .unfolds')) return false
    const own = e.closest('.unfolds'), r = e.getBoundingClientRect()
    // Of an opened part only what it does not itself open or close.
    if (own && !own.contains(head)) return false
    return (getComputedStyle(e).position === 'absolute' || !e.childElementCount) && r.width > 0 && r.height > 0 && r.bottom > view.top + 40 && r.top < view.bottom - 40
  })
  const box = (e: HTMLElement) => {
    const r = e.getBoundingClientRect(), placed = getComputedStyle(e).position === 'absolute', hit = document.elementsFromPoint(r.x + r.width / 2, r.y + Math.min(4, r.height / 2))
    return { what: `${e.tagName.toLowerCase()}.${[...e.classList].join('.')} "${(e.textContent ?? '').slice(0, 24)}"`, placed, x: r.x, y: r.y, w: r.width, h: r.height, seen: hit.some((o) => e.contains(o)) }
  }
  const all = () => parts.map(box), frame = () => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))
  const before = all()
  ;(head.querySelector<HTMLElement>('.step-toggle') ?? head).click()
  const runs = pane.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation))
  for (const r of runs) r.pause()
  const way: Box[][] = []
  for (const t of at) { for (const r of runs) r.currentTime = t; await frame(); way.push(all()) }
  for (const r of runs) r.play()
  await Promise.allSettled(runs.map((r) => r.finished))
  await frame()
  const after = all()
  // What only stands while the pointer is on the row goes when the row has moved away from under it.
  return { moving: runs.length, parts: before.map((b, i) => ({ before: b, way: way.map((w) => w[i]!), after: after[i]! })).filter((s, i) => parts[i]!.isConnected && s.after.w > 0) }
}, { line, at }) as Promise<{ moving: number; parts: Seen }>

const SIZES = [['a computer', 'desktop', {}, 'dark'], ['a phone', 'phone', {}, 'light'], ['an iPad', { width: 1180, height: 820 }, { touch: true, ios: true }, 'dark']] as const
for (const [name, size, mode, theme] of SIZES) for (const what of ['steps', 'thought', 'transcript', 'follow-up'] as const) for (const where of ['at the end', 'further up'] as const) {
  test.skipIf(!behaviour)(`${what}, ${where}, on ${name}: every part of a row goes straight from where it was to where it is`, async () => {
    const p = await f.page(size, { theme }, mode)
    try {
      const line = await scene(p, what, where)
      if (name === 'a computer') await line.hover()
      const wrong: string[] = []
      let moves = 0
      for (const way of ['opens', 'closes'] as const) {
        // Its toolbar comes when the pointer moves on the row: one that a scroll still held back is moved again.
        if (name === 'a computer' && noted(what)) await expect.poll(async () => {
          await line.hover({ position: { x: 20 + 2 * (moves++ % 3), y: 8 } })
          return p.locator('.app > .chat .message:has(.voice-words) > .message-actions').count()
        }, { timeout: 8000 }).toBe(1)
        const { moving, parts } = await press(p, LINE[what], [0, 60, 199])
        expect(moving, way).toBeGreaterThan(1)
        const placed = parts.filter((s) => s.before.placed).map((s) => s.before.what)
        expect(placed.join(), 'the face is looked at').toContain('avatar')
        if (what === 'transcript') expect(placed.join(), 'and the spine of its thread').toContain('thread-spine')
        if (name === 'a computer' && noted(what) && way === 'opens') expect(placed.join(), 'and the toolbar').toContain('message-actions')
        if (name === 'a computer' && what === 'follow-up' && way === 'opens') expect(placed.join(), 'and the time in the gutter').toContain('row-time')
        for (const { before, way: [first, mid, last], after } of parts) {
          const near = (a: Box, b: Box) => (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(a[k] - b[k]) <= 1.5)
          const say = (at: string, b: Box, c: Box) => wrong.push(`${way}, ${at}: ${before.what} at ${[b.x, b.y, b.w, b.h].map(Math.round)}, not ${[c.x, c.y, c.w, c.h].map(Math.round)}`)
          if (!near(first!, before)) say('at the start', first!, before)
          if (!near(last!, after)) say('at the end', last!, after)
          if (Math.abs(mid!.x - before.x) > 1.5 || mid!.y < Math.min(before.y, after.y) - 1.5 || mid!.y > Math.max(before.y, after.y) + 1.5) say('on the way', mid!, before)
          if (before.placed && before.seen && after.seen && !(first!.seen && mid!.seen)) wrong.push(`${way}: ${before.what} is hidden on the way`)
        }
      }
      expect(wrong).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
}
