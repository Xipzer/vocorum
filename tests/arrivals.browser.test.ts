// What marks a change he is there to see (web/src/arrivals.ts): once, on the change itself, never for
// what a chat opens with, and not at all with motion reduced.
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
/** Every light and every finite motion of a row from here on, as they start. */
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
    expect(await seen(p)).toEqual([])
    const asked = await thread.send(question('Ship it now?'))
    await p.locator(`#m-${asked.id}.needs`).waitFor()
    if (reduced) {
      await p.waitForTimeout(400)
      expect(await seen(p)).toEqual([])
      return
    }
    await expect.poll(async () => (await seen(p)).length).toBe(3)
    const [up, ...lights] = (await seen(p)).sort((a, b) => a.what.localeCompare(b.what))
    expect(up).toEqual({ what: 'from translateY(8px) in 200', on: `m-${asked.id}` })
    expect(lights.map((l) => l.on).sort()).toEqual([thread.id, `m-${asked.id}`].sort())
    expect(lights[0]!.colour).toBe(lights[1]!.colour)
    await p.locator('.needs-light').first().waitFor({ state: 'detached' })
    await expect.poll(() => p.locator('.needs-light').count()).toBe(0)
    // The same question said again by an edit is not asked again.
    await asked.edit(question('Ship it now, or on Monday?'))
    await p.getByText('or on Monday?').last().waitFor()
    await p.waitForTimeout(300)
    expect(await seen(p)).toHaveLength(3)
  } finally { await p.context().close() }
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
    for (const [i, at] of times.entries()) if (i) expect(at - times[i - 1]!).toBeGreaterThanOrEqual(199)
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
