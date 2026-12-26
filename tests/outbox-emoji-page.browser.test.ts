// A ":name:" may be one of the server's emoji. Its list can be slow or never come: the words must be
// taken, shown and kept before it does, and go once.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea')
const write = async (p: Page, text: string) => {
  await box(p).fill(text)
  await box(p).press('Enter')
}
// What he wrote: the demo bot may have answered with his words by then.
const onHub = (p: Page, channel: string, mark: string) => p.evaluate(async ([channel, mark]) =>
  ((await (await fetch(`/client/channels/${channel}/messages?limit=50`)).json()) as { messages: Array<{ content: string; author: { bot?: boolean } }> }).messages
    .filter(m => !m.author.bot).map(m => m.content).filter(c => c.includes(mark!)), [channel!, mark!])
const kept = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('outbox:send:')).length)
const rows = (p: Page, mark: string) => p.locator('.messages .message').filter({ hasText: mark })
const PARTY = { json: [{ id: '900123400', name: 'party', animated: false }] }
/** The server's list, held until `come` is called. */
const held = async (p: Page) => {
  const asked: Route[] = []
  let here = false
  await p.route('**/client/guilds/*/emojis', r => here ? r.fulfill(PARTY) : void asked.push(r))
  return { come: async () => { here = true; await Promise.all(asked.splice(0).map(r => r.fulfill(PARTY).catch(() => {}))) } }
}

test.skipIf(!behaviour)('a message is taken before the list has come, and goes with its emoji once it has', async () => {
  const p = await f.page('desktop'), thread = f.demo.thread.id, site = f.demo.website.id
  try {
    const list = await held(p)
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-late done :party:')
    await expect.poll(() => rows(p, 'zz-late').count(), { timeout: 1_000 }).toBe(1)
    expect(await box(p).inputValue()).toBe('')
    expect(await kept(p)).toBe(1)
    // Off to another chat before it has gone: its words are not still in the box on the way back.
    await p.evaluate(id => { location.hash = `#/c/${id}` }, site)
    await p.getByPlaceholder('Message #website').waitFor()
    await list.come()
    await expect.poll(() => kept(p)).toBe(0)
    expect(await onHub(p, thread, 'zz-late')).toEqual(['zz-late done <:party:900123400>'])
    await p.evaluate(id => { location.hash = `#/c/${id}` }, thread)
    await expect.poll(() => rows(p, 'zz-late').count()).toBe(1)
    expect(await box(p).inputValue()).toBe('')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a reload before the list has come keeps the message, and it goes once with its emoji', async () => {
  const p = await f.page('phone'), thread = f.demo.thread.id
  try {
    const list = await held(p)
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-again :party: ok')
    await expect.poll(() => kept(p), { timeout: 1_000 }).toBe(1)
    await p.reload()
    await expect.poll(() => rows(p, 'zz-again').count()).toBe(1)
    await list.come()
    await expect.poll(() => kept(p)).toBe(0)
    expect(await onHub(p, thread, 'zz-again')).toEqual(['zz-again <:party:900123400> ok'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('refused after its emoji came late, a message comes back with the emoji as it was typed', async () => {
  const p = await f.page('desktop'), thread = f.demo.thread.id
  try {
    const list = await held(p)
    await p.route('**/client/channels/*/messages', (r) => r.request().method() !== 'POST' ? r.fallback()
      : r.fulfill({ status: 409, json: { error: 'Held', reason: 'looks_secret', spans: [{ kind: 'test', start: 0, end: 4 }] } }))
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-back :party:')
    await list.come()
    await p.locator('.secret-bar').waitFor()
    expect(await box(p).inputValue()).toBe('zz-back :party:')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a list that never comes lets the words go as typed, and what follows them', async () => {
  const p = await f.page('phone'), thread = f.demo.thread.id
  try {
    await held(p)
    await p.clock.install()
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-never :party:')
    await write(p, 'zz-never next')
    await expect.poll(() => rows(p, 'zz-never').count(), { timeout: 1_000 }).toBe(2)
    await p.clock.runFor(6_000)
    await expect.poll(() => kept(p)).toBe(0)
    // (By now the demo bot may have answered, naming the words it got.)
    expect((await onHub(p, thread, 'zz-never')).filter((words) => !words.startsWith('Got it')).sort()).toEqual(['zz-never :party:', 'zz-never next'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a time names no emoji: it goes at once, whatever the list does', async () => {
  const p = await f.page('desktop'), thread = f.demo.thread.id
  try {
    await held(p)
    await f.go(p, `#/c/${thread}`)
    await write(p, 'zz-clock at 12:30:45 today')
    await expect.poll(() => onHub(p, thread, 'zz-clock'), { timeout: 3_000 }).toEqual(['zz-clock at 12:30:45 today'])
    await expect.poll(() => kept(p)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
