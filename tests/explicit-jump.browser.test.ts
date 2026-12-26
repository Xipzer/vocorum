import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold, channel: string, step: string, run: string, old: string, newest: string, deleted: string, middle: string
const check = test.skipIf(!behaviour)
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Garden reports' })
  channel = thread.id
  old = (await thread.send('Review the winter notes')).id
  const removed = await thread.send('Cancelled review')
  deleted = removed.id
  await removed.delete()
  for (let i = 0; i < 265; i++) {
    const item = await thread.send(`${i % 2 ? 'Archive' : 'Review'} row ${i}`)
    if (i === 162) middle = item.id
  }
  await thread.send('-# ┣ read _first sample_')
  step = (await thread.send('-# ┣ read _current sample_')).id
  await thread.send('-# ┣ read _last sample_')
  run = (await thread.send('Garden progress 1')).id
  await thread.send('Garden progress 2')
  await thread.send('Garden progress 3')
  newest = (await thread.send('Today’s checklist')).id
  for (const [name, id] of [['older', old], ['tools', step], ['feed', run]]) {
    const answer = await fetch(`${f.origin}/hub/jobs/${channel}/${name}`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ label: `Review ${name}`, value: 3, max: 7, message_id: id }),
    })
    expect(answer.ok).toBe(true)
  }
}, 45_000)
afterAll(async () => { await f?.stop() })

const row = (p: Page, id: string) => p.locator(`.chat-history #m-${id}`)
const jump = (p: Page, id: string) => p.evaluate(hash => { location.hash = hash }, `#/c/${channel}/${id}`)
const history = () => `**/channels/${channel}/messages?*`
/** What is asked for around these messages. The chat keeps pages ready above him meanwhile, on its own: those are not counted. */
const reads = (p: Page, ...ids: string[]) => {
  const calls: string[] = [], near = ids.flatMap((id) => [-1n, 0n, 1n].map((n) => String(BigInt(id) + n)))
  p.on('request', r => {
    const u = new URL(r.url())
    if (u.pathname.endsWith(`/channels/${channel}/messages`) && [...u.searchParams.values()].some((v) => near.includes(v))) calls.push(u.search)
  })
  return calls
}

for (const feed of [false, true]) check(`an explicit jump reveals the exact loaded ${feed ? 'output run' : 'step'} job`, async () => {
  const p = await f.page('desktop', { theme: feed ? 'vocorum' : 'dark' })
  try {
    if (feed) await rewriteState(p, state => ({ ...state, output: { [channel]: true } }))
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    await p.locator(feed ? '.run-fold' : 'button.steps').first().waitFor()
    const id = feed ? run : step
    expect(await row(p, id).count()).toBe(0)
    // Folded rows leave the pane short: it fills itself first.
    await expect.poll(() => p.locator('.chat-history .history-skeleton').count()).toBe(0)
    const calls = reads(p, id)
    await jump(p, id)
    await expect.poll(() => row(p, id).locator('.job-card').count(), { timeout: 2000 }).toBe(1)
    await expect.poll(() => row(p, id).evaluate(el => el.classList.contains('highlight'))).toBe(true)
    expect(calls).toEqual([])
    expect(await p.getByText('That message is no longer here').count()).toBe(0)
  } finally { await p.context().close() }
}, 20_000)

check('a jump asks for both sides of the message at once, and waits for the hub one time', async () => {
  const p = await f.page('desktop')
  const answers = Promise.withResolvers<void>(), asked: string[] = []
  try {
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    await p.route(history(), async route => {
      const u = new URL(route.request().url())
      // Only what is asked for round it: the page read again at the greeting may still be on its way.
      const side = u.searchParams.get('before') === middle ? 'before' : u.searchParams.get('after') === String(BigInt(middle) - 1n) ? 'after' : ''
      if (side) { asked.push(side); await answers.promise }
      await route.continue()
    })
    await jump(p, middle)
    await expect.poll(() => [...asked].sort(), { timeout: 2000 }).toEqual(['after', 'before'])
    answers.resolve()
    await expect.poll(() => row(p, middle).evaluate(el => el.classList.contains('highlight')).catch(() => false)).toBe(true)
  } finally { answers.resolve(); await p.context().close() }
}, 20_000)

check('an older job is reached in a bounded history window with the original draft', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Notes for later')
    const calls = reads(p, old, middle)
    await jump(p, old)
    await p.locator(`#m-${old}.highlight .job-card`).waitFor({ timeout: 3500 })
    expect(calls.length).toBeLessThanOrEqual(2)
    expect(await row(p, newest).count()).toBe(1)
    expect(await draft.inputValue()).toBe('Notes for later')
    expect(new URL(p.url()).hash).toBe(`#/c/${channel}`)
    // The intervening stretch is neither lost nor silently treated as read.
    expect(await p.locator('.chat-history [data-gap]').count()).toBe(1)
    expect(await row(p, middle).count()).toBe(0)
    await jump(p, middle)
    await p.locator(`#m-${middle}.highlight`).waitFor({ timeout: 3000 })
    expect(await row(p, middle).count()).toBe(1)
    expect(calls.length).toBeLessThanOrEqual(4)
    expect(await draft.inputValue()).toBe('Notes for later')
  } finally { await p.context().close() }
}, 20_000)

check('a genuinely deleted target leaves the channel and reading anchor alone', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    const calls = reads(p, deleted)
    // The notice stands on room the chat gives it over the box (notices.tsx): at its end, he stays at that end, above it.
    const fromFoot = () => row(p, newest).evaluate(el => el.closest('.chat-history')!.getBoundingClientRect().bottom - el.getBoundingClientRect().top)
    const at = await fromFoot()
    await jump(p, deleted)
    await p.getByText('That message is no longer here', { exact: true }).waitFor({ timeout: 3000 })
    // Asked for around its place, and once more by its successor, never page by page.
    expect(calls.length).toBe(3)
    expect(await row(p, old).count()).toBe(0)
    expect(await p.locator('.chat-history .highlight').count()).toBe(0)
    expect(await fromFoot()).toBeCloseTo(at, 0)
  } finally { await p.context().close() }
}, 20_000)

check('an interrupted lookup is not deletion and leaves no partial window', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    await p.route(history(), r => new URL(r.request().url()).searchParams.has('before')
      ? r.fulfill({ status: 503, json: { error: 'Try again' } }) : r.continue())
    await jump(p, old)
    await p.getByText('Could not load that message. Try again.', { exact: true }).waitFor({ timeout: 3000 })
    expect(await row(p, old).count()).toBe(0)
    expect(await p.locator('.chat-history [data-gap], .chat-history .highlight').count()).toBe(0)
    expect(await p.getByText('That message is no longer here').count()).toBe(0)
  } finally { await p.context().close() }
}, 20_000)

check('a held second cursor cannot follow a reader into another channel', async () => {
  const p = await f.page('desktop', { theme: 'vocorum' })
  const hold = Promise.withResolvers<void>()
  try {
    const other = await f.demo.website.send('Different destination')
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    let paused = false
    await p.route(history(), async route => {
      if (!new URL(route.request().url()).searchParams.has('before')) return route.continue()
      const response = await route.fetch()
      paused = true
      await hold.promise
      await route.fulfill({ response }).catch(() => {})
    })
    await jump(p, old)
    await expect.poll(() => paused).toBe(true)
    await p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).first().click()
    await row(p, other.id).waitFor()
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Other draft')
    const late = p.waitForResponse(history())
    hold.resolve()
    await late
    await p.waitForTimeout(240)
    expect(new URL(p.url()).hash).toBe(`#/c/${f.demo.website.id}`)
    expect(await row(p, old).count()).toBe(0)
    expect(await p.locator('.chat-history .highlight').count()).toBe(0)
    expect(await draft.inputValue()).toBe('Other draft')
  } finally { hold.resolve(); await p.context().close() }
}, 20_000)

check('Page Up supersedes a pending explicit jump without stealing the new reading position', async () => {
  const p = await f.page('desktop')
  const hold = Promise.withResolvers<void>()
  try {
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    let waiting = false
    await p.route(history(), async route => {
      const res = await route.fetch()
      waiting = true
      await hold.promise
      await route.fulfill({ response: res }).catch(() => {})
    }, { times: 1 })
    const calls = reads(p, old, middle)
    await jump(p, old)
    await expect.poll(() => waiting).toBe(true)
    await p.locator('.composer textarea').first().press('PageUp')
    await p.waitForTimeout(350)
    const top = () => row(p, newest).evaluate(el => el.getBoundingClientRect().top)
    const at = await top(), asked = calls.length
    hold.resolve()
    await p.waitForTimeout(850)
    expect.soft(await p.locator('.chat-history .highlight').count()).toBe(0)
    expect.soft(await top()).toBeCloseTo(at, 0)
    // Nothing more for the jump. A page above where he is now may come: the list keeps some ready.
    expect(calls.slice(asked).filter((read) => read !== 'before')).toEqual([])
  } finally { hold.resolve(); await p.context().close() }
}, 20_000)

check('a message timed a second before its own id is reached too', async () => {
  const p = await f.page('desktop')
  const at = await f.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: middle }, select: { timestamp: true } })
  try {
    // Between its neighbours still: they move with it.
    await f.hub.twin.prisma.message.updateMany({ where: { channelId: channel, timestamp: { lt: at.timestamp } }, data: { timestamp: new Date(at.timestamp.getTime() - 5000) } })
    await f.hub.twin.prisma.message.update({ where: { id: middle }, data: { timestamp: new Date(at.timestamp.getTime() - 2000) } })
    await f.go(p, `#/c/${channel}`)
    await row(p, newest).waitFor()
    await jump(p, middle)
    await expect.poll(() => row(p, middle).evaluate(el => el.classList.contains('highlight')).catch(() => false), { timeout: 3000 }).toBe(true)
  } finally { await p.context().close() }
}, 20_000)
