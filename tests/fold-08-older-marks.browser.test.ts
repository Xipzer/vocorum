// Row 8 of the fold defaults: "N older" stays folded, and is marked as its threads' own rows would
// be when it hides one that waits on him or failed (the edge mark), is unread (bright) or
// mentions him (the count). FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
const HOUR = 3_600_000

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Two hours ago, in threads that leave the list after an hour without activity: one asked him a
  // question he has not answered, one is only unread.
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now - 2 * HOUR)
  const asked = await f.demo.website.threads.create({ name: 'Pick the docs theme', autoArchiveDuration: 60 })
  await f.hub.twin.simulateUserMessage({ channelId: asked.id, userId: f.owner, content: 'Choose a docs theme' })
  vi.setSystemTime(now - 2 * HOUR + 60_000)
  await asked.send(`**Question:** Light or dark for the docs, <@${f.owner}>?`)
  vi.setSystemTime(now - 2 * HOUR + 120_000)
  const quiet = await f.demo.website.threads.create({ name: 'Audit the image sizes', autoArchiveDuration: 60 })
  await quiet.send('Audited: three images are over 1 MB.')
  vi.useRealTimers()
  for (const t of [asked, quiet]) await f.hub.sessions.recompute(t.id)
  // One recent thread is listed, so the two old ones sit behind "2 older".
  const recent = await f.demo.website.threads.create({ name: 'Deploy the preview' })
  await recent.send('Preview deployed.')
  // Everything is read but the two old threads (an owner who has read nothing starts with nothing unread).
  const read = await f.hub.twin.prisma.channel.findMany({ where: { id: { notIn: [asked.id, quiet.id] } }, select: { id: true, lastMessageId: true } })
  await f.hub.store.markRead(f.owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const older = (p: Page) => p.locator('.sidebar .channel.older')

test.skipIf(!behaviour)('"N older" says when it hides a thread waiting on him, unread, or mentioning him', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await expect.poll(() => older(p).last().getAttribute('aria-label')).toBe('2 older threads in #website: 1 waiting for you, 2 unread, 1 mention')
  expect(await older(p).last().getAttribute('data-thread-activity')).toBe('waiting')
  expect(await older(p).last().getAttribute('class')).toContain('unread')
  expect(await older(p).last().locator('.badge').textContent()).toBe('1')
  // Still folded: the threads themselves are not in the list.
  expect(await p.locator('.sidebar .channel[data-nav]', { hasText: 'Pick the docs theme' }).count()).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: two older threads, one waiting on him', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') {
      await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
      await p.locator('.sidebar.open').waitFor()
    }
    await older(p).last().waitFor()
    await p.waitForTimeout(600)
    await still(p, `08-${size}`, older(p).last())
    await p.context().close()
  }
}, 60_000)
