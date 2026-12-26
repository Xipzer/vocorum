// Row 8 of the fold defaults: "N older" stays folded, and is marked as its threads' own rows would
// be when it hides one that failed (the edge mark). A thread that waits on him or is unread is not
// hidden there: as Discord (LIST-009), it is listed under its channel. FOLD_SHOTS takes the pair's
// stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { Page } from 'playwright-core'
import { ownClock } from './clock-kit.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
const HOUR = 3_600_000

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Two hours ago: one asked him a question he has not answered, one is only unread, one failed.
  const now = Date.now()
  ownClock()
  vi.setSystemTime(now - 2 * HOUR)
  const asked = await f.demo.website.threads.create({ name: 'Pick the docs theme', autoArchiveDuration: 60 })
  await f.hub.twin.simulateUserMessage({ channelId: asked.id, userId: f.owner, content: 'Choose a docs theme' })
  vi.setSystemTime(now - 2 * HOUR + 60_000)
  await asked.send(`**Question:** Light or dark for the docs, <@${f.owner}>?`)
  vi.setSystemTime(now - 2 * HOUR + 120_000)
  const quiet = await f.demo.website.threads.create({ name: 'Audit the image sizes', autoArchiveDuration: 60 })
  await quiet.send('Audited: three images are over 1 MB.')
  vi.setSystemTime(now - 2 * HOUR + 180_000)
  const broke = await f.demo.website.threads.create({ name: 'Build the docs', autoArchiveDuration: 60 })
  await broke.send('**Error:** `pnpm build` exited with code 1.')
  vi.useRealTimers()
  for (const t of [asked, quiet, broke]) await f.hub.sessions.recompute(t.id)
  // A recent thread, read and idle: listed, as Discord lists a thread until it archives (a day).
  const recent = await f.demo.website.threads.create({ name: 'Deploy the preview' })
  await recent.send('Preview deployed.')
  // Everything is read but the asked and the quiet threads (an owner who has read nothing starts with nothing unread).
  const read = await f.hub.twin.prisma.channel.findMany({ where: { id: { notIn: [asked.id, quiet.id] } }, select: { id: true, lastMessageId: true } })
  await f.hub.store.markRead(f.owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const older = (p: Page) => p.locator('.sidebar .channel.older')

test.skipIf(!behaviour)('"N older" says when it hides a thread that failed; one waiting on him or unread is listed instead', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await expect.poll(() => older(p).last().getAttribute('aria-label')).toBe('1 older thread in #website: 1 failed')
  expect(await older(p).last().getAttribute('data-thread-activity')).toBe('failed')
  expect(await older(p).last().getAttribute('class')).not.toContain('unread')
  expect(await older(p).last().locator('.badge').count()).toBe(0)
  // Still folded: the failed thread is not in the list; the waiting and the unread ones are.
  expect(await p.locator('.sidebar .channel[data-nav]', { hasText: 'Build the docs' }).count()).toBe(0)
  for (const name of ['Pick the docs theme', 'Audit the image sizes']) await p.locator('.sidebar .channel[data-nav]', { hasText: name }).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: two older threads, one failed', async () => {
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
