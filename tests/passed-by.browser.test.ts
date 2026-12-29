// He comes back to a chat in which much was written, and goes to the newest message before he has read it. What he passed by
// keeps its line and its bar until he leaves: the bar is his way back to where he had been. All of it counted as read with the
// press, on every device, and nothing in the chat said any more where he had stopped.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

const OLD = 40
let f: Fold, elsewhere: ThreadChannel
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  elsewhere = await f.demo.kimaki.threads.create({ name: 'Somewhere else' })
  await elsewhere.send('Elsewhere.')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const row = (p: Page, words: string) => p.locator('.app > .chat .message[id^="m-"]', { hasText: words }).last()
const inView = (p: Page, words: string) => row(p, words).evaluate((el) => {
  const r = el.getBoundingClientRect(), pane = el.closest('.chat-history')!.getBoundingClientRect()
  return r.bottom > pane.top && r.top < pane.bottom
}, undefined, { timeout: 1000 }).catch(() => false)
const bar = (p: Page) => p.locator('.app > .chat .new-bar')
const fromBottom = (p: Page) => p.locator('.app > .chat .chat-history').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)

async function opened(name: string, size: 'phone' | 'desktop', fresh: number) {
  const th = await f.demo.kimaki.threads.create({ name }) as ThreadChannel, sent = []
  for (let i = 0; i < OLD + fresh; i++) sent.push(await th.send(`${i < OLD ? 'Before' : 'Fresh'} ${i < OLD ? i : i - OLD} it is.\nIts second line.`))
  await f.hub.store.setRead(f.owner, [[th.id, sent[OLD - 1]!.id]])
  const p = await f.page(size, {}, size === 'phone' ? { touch: true, motion: true } : { motion: true })
  await f.go(p, `#/c/${th.id}`)
  await expect.poll(() => inView(p, 'Fresh 0 it is.')).toBe(true)
  const press = async (selector: string) => { const at = p.locator(selector); await (size === 'phone' ? at.tap() : at.click()) }
  const toNewest = async () => {
    await press(`.app > .chat ${size === 'phone' ? '.present-button' : '.present-bar button'}`)
    await expect.poll(() => inView(p, `Fresh ${fresh - 1} it is.`)).toBe(true)
    await expect.poll(() => fromBottom(p)).toBeLessThan(3)
  }
  return { p, th, last: sent.at(-1)!.id, press, toNewest }
}

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!behaviour)(`${size}: what he passed by with the arrow keeps its bar, which leads back to where he was`, async () => {
    const { p, th, last, press, toNewest } = await opened(`Passed by, ${size}`, size, 230)
    try {
      // More than its pages hold, and yet it says how many.
      await expect.poll(() => bar(p).innerText()).toMatch(/^230 new messages since/)
      await toNewest()
      await expect.poll(async () => (await f.hub.store.readState(f.owner))[th.id]).toBe(last)
      await p.waitForTimeout(700)
      expect(await bar(p).innerText()).toMatch(/^2[12]\d new messages since/)
      await press('.app > .chat .new-bar-jump')
      await expect.poll(() => p.locator('.app > .chat .new-divider').evaluate((el) => { const y = el.getBoundingClientRect().top; return y > 0 && y < innerHeight }).catch(() => false)).toBe(true)
      expect(await inView(p, `Fresh 229 it is.`)).toBe(false)
      expect(Number(/Fresh (\d+)/.exec(await p.locator('.app > .chat .new-divider ~ .message').first().innerText())?.[1])).toBeLessThan(20)
      await expect.poll(() => bar(p).count()).toBe(0)
      // Once more to the newest and out of the chat: it was read, and opens at its end.
      await toNewest()
      await expect.poll(() => bar(p).count()).toBe(1)
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, elsewhere.id)
      await p.locator('.app > .chat').getByText('Elsewhere.').waitFor()
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, th.id)
      await expect.poll(() => inView(p, 'Fresh 229 it is.')).toBe(true)
      expect(await bar(p).count()).toBe(0)
    } finally { await p.context().close() }
  }, 120_000)

  test.skipIf(!behaviour)(`${size}: the same after a message he sends from there, until he closes it`, async () => {
    const { p, press } = await opened(`Sent from there, ${size}`, size, 90)
    try {
      await p.locator('.app > .chat textarea').fill('On it.')
      await p.locator('.app > .chat textarea').press('Enter')
      if (await p.locator('.app > .chat textarea').inputValue()) await press('[aria-label="Send"]')
      await expect.poll(() => inView(p, 'On it.')).toBe(true)
      await p.waitForTimeout(700)
      expect(await bar(p).innerText()).toMatch(/^\d+ new messages since/)
      await press(`.app > .chat .new-bar-${size === 'phone' ? 'close' : 'read'}`)
      await expect.poll(() => bar(p).count()).toBe(0)
      expect(await p.locator('.app > .chat .new-divider').count()).toBe(0)
    } finally { await p.context().close() }
  }, 120_000)
}

test.skipIf(!behaviour)('what he glides past on a short way he has seen: no bar stays', async () => {
  const { p, toNewest } = await opened('A short way', 'desktop', 36)
  try {
    await toNewest()
    await expect.poll(() => bar(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)
