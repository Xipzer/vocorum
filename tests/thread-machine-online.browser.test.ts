// The agent of a thread is its machine, whichever of its two names it came in by: the bot all machines
// share, or the machine's own Discord bot, which made the threads that came from Discord. That one is
// never connected here itself, so it stood under Offline while its machine was at work.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

const BOT = '960000000000000078'
let f: Fold
const threads: Record<string, string> = {}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const twin = f.hub.twin, guildId = f.hub.options.config.guildId
  await twin.mirrorUser({ id: BOT, username: 'Workstation PC', bot: true })
  await twin.mirrorMember({ guildId, userId: BOT })
  await f.hub.mirror.machineBot('workstation', { discord_user_id: BOT, name: 'Workstation PC' })
  for (const by of ['Discord', 'Vocorum']) {
    const thread = await f.demo.kimaki.threads.create({ name: `Made on ${by}` })
    await thread.send('Started.')
    if (by === 'Discord') {
      await twin.prisma.threadMember.deleteMany({ where: { channelId: thread.id } })
      await twin.prisma.channel.update({ where: { id: thread.id }, data: { ownerId: BOT } })
    }
    threads[by] = thread.id
  }
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const bots = (p: Page) => p.locator('.members-panel, .channel-panel').first().locator('.member').evaluateAll((all) =>
  all.filter((m) => m.querySelector('.bot-tag, .tag, .member-line')?.parentElement && /BOT/.test(m.textContent ?? '')).map((m) => [m.querySelector('.member-line b')?.textContent, m.classList.contains('away')]))

for (const by of ['Discord', 'Vocorum']) for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: the agent of a thread made on ${by} is its machine, and online`, async () => {
    const p = size === 'phone' ? await f.page({ width: 390, height: 844 }, {}, { touch: true }) : await f.page()
    try {
      await f.go(p, `#/c/${threads[by]}`)
      if (size === 'phone') {
        await p.locator('.chat-header .chat-title').tap()
        await p.locator('.channel-panel').getByRole('tab', { name: 'Members' }).tap()
      } else if (!(await p.locator('.members-panel').isVisible())) await p.locator('.chat-header button[aria-label="Members"]').click()
      await expect.poll(() => bots(p)).toEqual([['Workstation PC', false]])
    } finally { await p.context().close() }
  }, 60_000)
}
