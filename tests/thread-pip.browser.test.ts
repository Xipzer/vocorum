// A thread with unread messages has Discord's white pip at the left edge of its row in the channel
// list, the channel's own unread pip: 4 by 8, the theme's strongest text, at the list's edge (as
// measured from his iPhone's Discord, 12 Dec). A read thread has none. On a computer and on a phone
// as the app. FOLD_SHOTS takes the stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold
let unread: ThreadChannel
let open: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  open = await f.demo.website.threads.create({ name: 'Read and open' })
  await open.send('Ready')
  unread = await f.demo.website.threads.create({ name: 'Unread findings' })
  await unread.send('Ready')
  await waitFor(() => f.hub.sessions.summaryOf(unread.id) && f.hub.sessions.summaryOf(open.id))
  const read = await f.hub.twin.prisma.channel.findMany({ select: { id: true, lastMessageId: true } })
  await f.hub.store.markRead(f.owner, read.flatMap((c): Array<[string, string]> => (c.lastMessageId ? [[c.id, c.lastMessageId]] : [])))
  await unread.send('One more finding.')
  await f.demo.website.send('A note in the channel.')
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const APP = { touch: true, ios: true }
async function list(size: 'desktop' | 'phone', theme?: 'dark') {
  const p = size === 'desktop' ? await f.page({ width: 1600, height: 1000 }, theme ? { theme } : {}) : await f.page('phone', theme ? { theme } : {}, APP)
  await f.go(p, `#/c/${open.id}`)
  if (size === 'phone') {
    await p.locator('.chat-header button[aria-label="Channels"]:visible').first().tap()
    await p.locator('.sidebar.open').waitFor()
  }
  await p.locator(`.sidebar [data-nav="${unread.id}"]`).waitFor()
  return p
}

// A row's edge pip: whether it is drawn, its size, where it stands against the list's left edge,
// and whether it is the theme's strongest text.
const pip = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`).first().evaluate((row) => {
  // The pip's box is read from the laid-out page, not from a style still to be applied.
  row.getBoundingClientRect()
  const mark = getComputedStyle(row, '::after')
  const edge = row.closest('.channel-list')!.getBoundingClientRect().left
  const probe = document.createElement('i')
  probe.style.color = 'var(--text-strong)'
  row.append(probe)
  const strong = getComputedStyle(probe).color
  probe.remove()
  if (mark.content === 'none' || mark.display === 'none') return null
  return { width: mark.width, height: mark.height, x: Math.round(row.getBoundingClientRect().left + parseFloat(mark.left) - edge), white: mark.backgroundColor === strong }
})
const PIP = { width: '4px', height: '8px', x: 0, white: true }

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}${size === 'phone' ? ' (as the app)' : ''}: an unread thread has the channel's white pip at the list's edge; a read one has none`, async () => {
    const p = await list(size)
    await expect.poll(() => pip(p, f.demo.website.id)).toEqual(PIP)
    await expect.poll(() => pip(p, unread.id)).toEqual(PIP)
    expect(await pip(p, open.id)).toBeNull()
    await p.context().close()
  }, 60_000)
}

test.skipIf(!stills)('stills: the pip on an unread thread, close', async () => {
  for (const size of ['desktop', 'phone'] as const)
    for (const theme of [undefined, 'dark'] as const) {
      const p = await list(size, theme)
      await expect.poll(() => pip(p, unread.id)).toEqual(PIP)
      await still(p, `17-thread-pip-${size}-${theme ?? 'vocorum'}`, p.locator(`.sidebar [data-nav="${unread.id}"]`))
      await p.context().close()
    }
}, 120_000)
