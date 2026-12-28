// What marks a change he is there to see (web/src/arrivals.ts): once, on the change itself, never for
// what a chat opens with, and not at all with motion reduced.
import fs from 'node:fs'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const talk = async (name: string) => {
  const thread = await f.demo.kimaki.threads.create({ name })
  await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: 'Tidy the release notes.' })
  await thread.send('I read the notes and the last ten commits.')
  return thread
}
type Seen = { what: string; on: string; colour?: string }
/** Every light, and every move of a row from here on, as they start; a mere fade is no move. */
const watch = (p: Page) => p.evaluate(() => {
  const seen: Seen[] = [], known = new Set<Animation>()
  type Seen = { what: string; on: string; colour?: string }
  const times: number[] = []
  Object.assign(window, { arrivals: seen, times })
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.classList.contains('needs-light')) seen.push({ what: 'light', on: n.parentElement!.id || n.parentElement!.dataset['nav']!, colour: getComputedStyle(n).backgroundColor })
    for (const a of document.getAnimations()) {
      const e = a.effect as KeyframeEffect, el = e.target as HTMLElement | null
      if (known.has(a) || a instanceof CSSAnimation || a instanceof CSSTransition || !el?.closest('.messages')) continue
      known.add(a)
      if (!e.getKeyframes()[0]!['transform']) continue
      times.push(performance.now())
      seen.push({ what: `from ${String(e.getKeyframes()[0]!['transform'])} in ${String(e.getTiming().duration)}`, on: el.id || el.className })
    }
  }).observe(document.body, { childList: true, subtree: true })
})
const seen = (p: Page) => p.evaluate(() => (window as unknown as { arrivals: Seen[] }).arrivals)
const look = async (hash: string, reduced = false) => {
  const p = await f.page('desktop')
  await p.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
  await f.go(p, hash)
  return p
}
const question = (content: string) => ({ content, components: [{ type: 1, components: [{ type: 2, style: 3, custom_id: 'a', label: 'Ship' }] }] }) as never

// Without the way of an answered question's words into the room its light leaves.
const noted = async (p: Page) => (await seen(p)).filter((s) => !s.what.includes('(6px)'))
for (const reduced of [false, true]) test.skipIf(!behaviour)(`a message that waits for him is lit once, with its row in the list, in one colour${reduced ? '; not with motion reduced' : ''}`, async () => {
  const thread = await talk(reduced ? 'Quiet notes' : 'Release notes')
  await thread.send(question('Opened with this?'))
  const p = await look(`#/c/${thread.id}`, reduced)
  try {
    await p.getByText('Opened with this?').last().waitFor()
    await p.locator(`.channel-list [data-nav="${thread.id}"]`).waitFor()
    await watch(p)
    await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: 'Yes.' })
    // Not for him: someone else's name, and his own in words that are not the agent's.
    await thread.send('<@100000000000000099> may want to read this.')
    await thread.send(`-# » **kimaki-cli:** ask <@${f.owner}> about it`)
    await p.getByText('may want to read this').last().waitFor()
    await p.waitForTimeout(400)
    expect(await noted(p)).toEqual([])
    const asked = await thread.send(question('Ship it now?'))
    await p.locator(`#m-${asked.id}.needs`).waitFor()
    if (reduced) {
      await p.waitForTimeout(400)
      expect(await noted(p)).toEqual([])
      return
    }
    await expect.poll(async () => (await noted(p)).length).toBe(3)
    const [up, ...lights] = (await noted(p)).sort((a, b) => a.what.localeCompare(b.what))
    expect(up).toEqual({ what: 'from translateY(8px) in 200', on: `m-${asked.id}` })
    expect(lights.map((l) => l.on).sort()).toEqual([thread.id, `m-${asked.id}`].sort())
    expect(lights[0]!.colour).toBe(lights[1]!.colour)
    await p.locator('.needs-light').first().waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.needs-light').count()).toBe(0)
    // The same question said again by an edit is not asked again.
    await asked.edit(question('Ship it now, or on Monday?'))
    await p.getByText('or on Monday?').last().waitFor()
    await p.waitForTimeout(300)
    expect(await noted(p)).toHaveLength(3)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a thread that already waited as the app starts is not lit in the list; one that starts to wait then is', async () => {
  const thread = await talk('Already asked')
  await thread.send(question('Asked before the start?'))
  const p = await f.page('desktop', {}, { motion: true })
  let answer = () => {}
  const held = new Promise<void>((done) => { answer = done })
  await p.route('**/client/overview*', async (r) => { await held; await r.continue() })
  await p.addInitScript(() => {
    const lit: string[] = []
    Object.assign(window, { lit })
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.classList.contains('needs-light')) lit.push(n.parentElement!.dataset['nav'] ?? n.parentElement!.id)
    }).observe(document, { childList: true, subtree: true })
  })
  const lit = () => p.evaluate(() => (window as unknown as { lit: string[] }).lit)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const row = p.locator(`.channel-list [data-nav="${thread.id}"]`)
    await row.waitFor()
    expect(await row.getAttribute('data-thread-activity')).not.toBe('waiting')
    answer()
    await expect.poll(() => row.getAttribute('data-thread-activity')).toBe('waiting')
    await p.waitForTimeout(300)
    expect(await lit()).toEqual([])
    await f.hub.twin.simulateUserMessage({ channelId: thread.id, userId: f.owner, content: 'Yes.' })
    await expect.poll(() => row.getAttribute('data-thread-activity')).not.toBe('waiting')
    await thread.send(question('And now?'))
    await expect.poll(lit, { timeout: 5000 }).toEqual([thread.id])
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a new step comes up once; steps that come together, and the one a chat opens with, just stand there', async () => {
  const thread = await talk('Steps')
  await thread.send(Array.from({ length: 60 }, (_, i) => `Entry ${i + 1} is in order.`).join('\n'))
  await thread.sendTyping()
  await thread.send('-# ┣ read _docs/release.md_')
  const p = await look(`#/c/${thread.id}`)
  try {
    const live = p.locator('.steps-live .step-line').last()
    await live.waitFor()
    // The long message can be new to him, and the chat then opens where it begins: he goes on to its end.
    const list = p.locator('.messages.chat-history')
    await list.hover()
    await p.mouse.wheel(0, 4000)
    await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop), { timeout: 5000 }).toBeLessThanOrEqual(1)
    await watch(p)
    await p.waitForTimeout(500)
    expect(await seen(p)).toEqual([])
    await thread.send('-# ┣ shell _Find the moved file_')
    await p.locator('.steps-live').getByText('Find the moved file').waitFor()
    await expect.poll(() => seen(p)).toEqual([{ what: 'from translateY(6px) in 200', on: expect.stringContaining('step-line') }])
    // Three at once: those that come within one motion of the last stand there.
    await p.waitForTimeout(400)
    await Promise.all(['edit _docs/release.md_', 'shell _Open every link_', 'read _README.md_'].map((step) => thread.send(`-# ┣ ${step}`)))
    await p.locator('.steps').getByText('5 steps').or(p.locator('.steps').getByText('4 steps')).first().waitFor()
    await p.waitForTimeout(400)
    const times = await p.evaluate(() => (window as unknown as { times: number[] }).times)
    expect(times.length).toBeGreaterThan(1)
    // Each is timed as the page hears of it, which a busy computer does up to a frame late.
    for (const [i, at] of times.entries()) if (i) expect(at - times[i - 1]!).toBeGreaterThanOrEqual(183)
    // Reading further up he is not at the end: nothing moves there.
    await p.locator('.messages.chat-history').hover()
    await p.mouse.wheel(0, -600)
    await p.waitForTimeout(500)
    const before = (await seen(p)).length
    await thread.send('-# ┣ shell _Count the entries_')
    await p.locator('.steps-live').getByText('Count the entries').waitFor({ state: 'attached' })
    await p.waitForTimeout(300)
    expect(await seen(p)).toHaveLength(before)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run that ends draws its dots into a tick or a cross; one that asks, and a person who stops typing, just leave', async () => {
  const p = await f.page('desktop')
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    const token = fs.readFileSync(f.hub.options.paths.adminToken, 'utf8').trim()
    const made = await fetch(`${f.hub.localUrl}/admin/people`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'robin' }) })
    const other = ((await made.json()) as { user: { id: string } }).user.id
    const id = f.demo.website.id
    let seq = 0, emit!: (t: string, d: object) => void
    await p.routeWebSocket('**/client/events', (ws) => {
      emit = (t, d) => ws.send(JSON.stringify({ t, s: seq++, d }))
      emit('HELLO', {})
    })
    await f.go(p, `#/c/${id}`)
    const slot = p.locator('.footer .status-line'), tail = slot.locator('.activity-out'), mark = slot.locator('.run-end')
    await slot.waitFor({ state: 'attached' })
    // Every mark drawn from here on.
    await p.evaluate(() => {
      const marks: string[] = []
      Object.assign(window, { marks })
      new MutationObserver((records) => { for (const r of records) for (const n of r.addedNodes) if (n instanceof SVGElement && n.classList.contains('run-end')) marks.push(n.classList[1]!) }).observe(document.body, { childList: true, subtree: true })
    })
    const marks = () => p.evaluate(() => (window as unknown as { marks: string[] }).marks)
    const say = (working: boolean, state: string) => emit('SESSION_STATE', { id, state, activity: { source: 'agent', working, workers: false } })
    const run = async () => { say(true, 'busy'); await slot.locator('.working-for').waitFor() }
    const gone = async () => { await slot.locator('.footer-line:not([inert])').waitFor({ state: 'detached' }); await expect.poll(() => tail.count()).toBe(0) }

    await run()
    // Where they stand once the line itself has come in.
    await slot.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect!.getComputedTiming().endTime)).map((a) => a.finished)))
    const dots = (await slot.locator('.working-dots').boundingBox())!
    say(false, 'done')
    await mark.waitFor()
    const box = (await mark.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - dots.x - dots.width / 2)).toBeLessThan(1)
    expect(Math.abs(box.y + box.height / 2 - dots.y - dots.height / 2)).toBeLessThan(1)
    // In the theme's colour, and it leaves by a hop up and a drop behind the box, cut at the box's edge.
    expect(await mark.evaluate((el) => {
      const probe = document.createElement('i')
      probe.style.color = 'var(--accent-mark)'
      el.parentElement!.append(probe)
      const same = getComputedStyle(probe).color === getComputedStyle(el).stroke
      probe.remove()
      return same
    })).toBe(true)
    await tail.waitFor({ state: 'attached' })
    const hop = await tail.evaluate((el) => el.getAnimations({ subtree: true }).flatMap((a) => {
      const steps = (a.effect as KeyframeEffect).getKeyframes()
      return steps.length === 3 ? [steps.map((k) => new DOMMatrix(String(k['transform'])).m42)] : []
    }))
    expect(hop).toHaveLength(1)
    expect(hop[0]![1]).toBeLessThan(0)
    expect(hop[0]![2]).toBeGreaterThanOrEqual(await tail.locator('.line-part').evaluate((el) => (el as HTMLElement).offsetHeight))
    await gone()
    // How it ended comes after the end.
    await run()
    say(false, 'busy')
    await slot.locator('.line-part[data-says=ending]').waitFor()
    say(false, 'failed')
    await mark.waitFor()
    // The next run waits only until the mark was seen.
    say(true, 'busy')
    await slot.locator('.line-part[data-says=work]').waitFor()
    expect(await marks()).toEqual(['done', 'failed'])
    say(false, 'waiting')
    await gone()
    // Stopped, and never said how.
    await run()
    say(false, 'idle')
    await slot.locator('.footer-line:not([inert])').waitFor({ state: 'detached' })
    await gone()
    say(false, 'done')
    emit('TYPING_START', { channel_id: id, user_id: other, expires_in_ms: 800 })
    await slot.getByText(/is typing/).first().waitFor()
    await slot.locator('.footer-line:not([inert])').waitFor({ state: 'detached' })
    await gone()
    expect(await marks()).toEqual(['done', 'failed'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run that ends with its footer is ticked, as the hub tells it', async () => {
  const thread = await talk('Ending')
  await thread.send('-# ┣ read _docs/release.md_')
  await thread.sendTyping()
  const p = await look(`#/c/${thread.id}`)
  try {
    await p.locator('.footer .working-dots').waitFor()
    await thread.send('Done. Every link opens.\n-# *kimaki ⋅ main ⋅ 1m 12s ⋅ 9% ⋅ claude-opus-5-5*')
    await p.locator('.run-end.done').waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a waiting message that is taken up goes from the line over the box to its place; an answer does not', async () => {
  const thread = await talk('Waiting')
  await thread.send('-# ┣ read _docs/release.md_')
  await thread.sendTyping()
  const bot = (route: string, method: string, body: unknown) => fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await bot('/hub/hello', 'POST', { features: ['delivery'] })
  let seq = Date.now()
  const report = (items: unknown[]) => bot(`/hub/queues/${thread.id}`, 'PUT', { seq: ++seq, items, left: [], sleep: null, merge_auto: false })
  const item = (id: string, text: string) => ({ id, from: { kind: 'agent', name: 'kimaki-cli' }, text, queuedAt: Date.now() - 40_000 })
  const one = item('q-1', 'Then add a line about the new themes.'), two = item('q-2', 'And **close** the old issue.')
  await report([one, two])
  const p = await look(`#/c/${thread.id}`)
  try {
    await p.locator('.strip-count').waitFor()
    await watch(p)
    const moved = async () => (await seen(p)).filter((s) => !s.what.includes('(6px)')).map((s) => s.on)
    await thread.send('Halfway: the two entries are one.')
    await p.getByText('Halfway: the two').last().waitFor()
    await p.waitForTimeout(300)
    expect(await moved()).toEqual([])
    // The bot says the prompt where it starts, before its report of the list or after it.
    const first = await thread.send(`-# » **kimaki-cli:** ${one.text}`)
    await expect.poll(moved).toEqual([`m-${first.id}`])
    await report([])
    await p.locator('.strip-count').waitFor({ state: 'detached' })
    const second = await thread.send(`-# » **kimaki-cli:** ${two.text}`)
    await expect.poll(moved).toEqual([`m-${first.id}`, `m-${second.id}`])
    const third = await thread.send('-# Queued message sent')
    await expect.poll(moved).toEqual([`m-${first.id}`, `m-${second.id}`, `m-${third.id}`])
    // A prompt that never waited is no news of the queue.
    await thread.send('-# » **kimaki-cli:** Something else.')
    await p.getByText('Something else.').last().waitFor()
    await p.waitForTimeout(300)
    expect(await moved()).toHaveLength(3)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a run that ends beside a count of what waits is ticked as well', async () => {
  const thread = await talk('Ending with one waiting')
  const bot = (route: string, method: string, body: unknown) => fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  await bot('/hub/hello', 'POST', { features: ['delivery'] })
  await thread.send('-# ┣ read _docs/release.md_')
  await thread.sendTyping()
  await bot(`/hub/queues/${thread.id}`, 'PUT', { seq: Date.now(), items: [{ id: 'q-9', from: { kind: 'agent', name: 'kimaki-cli' }, text: 'And close the old issue.', queuedAt: Date.now() - 40_000 }], left: [], sleep: null, merge_auto: false })
  const p = await look(`#/c/${thread.id}`)
  try {
    await p.locator('.strip-count').waitFor()
    await p.locator('.footer .working-dots').waitFor()
    await thread.send('Done. Every link opens.\n-# *kimaki ⋅ main ⋅ 1m 12s ⋅ 9% ⋅ claude-opus-5-5*')
    await p.locator('.run-end.done').waitFor()
    expect(await p.locator('.strip-count').isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)
