// A locked thread shows Discord's banner under the header: "This thread has been locked. Only moderators can
// send messages.", with Unlock for who may manage threads. Unlock clears the lock at the hub and the banner
// goes; without Manage Threads the banner has no button. As on Discord, whoever may manage threads keeps the
// message box under the banner and can post; someone without it gets the banner and no box. A computer, and a
// phone as a browser and as the app.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { rewriteState } from './helpers.ts'
import { behaviour, MODES, startFold, type AppMode, type Fold } from './fold-kit.ts'

let f: Fold
let made = 0

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

// FILM_STILLS=<folder>: the phone's header with the banner, in each theme, for the strip against Discord.
const stills = process.env['FILM_STILLS']
const TEXT = 'This thread has been locked. Only moderators can send messages.'

async function lockedThread() {
  const thread: ThreadChannel = await f.demo.kimaki.threads.create({ name: `A locked thread ${made++}` })
  await thread.send('Posted before the lock')
  await thread.setLocked(true)
  return thread
}

async function open(size: 'desktop' | 'phone', mode: AppMode, thread: ThreadChannel, { theme = '', moderator = true } = {}) {
  const p = await f.page(size, theme ? { theme } : {}, size === 'phone' ? { touch: true, ...mode } : {})
  // Someone who may write but not manage threads: the thread's permissions without Manage Threads.
  if (!moderator) await rewriteState(p, (state) => ({ ...state, guilds: state.guilds?.map((g: object) => ({ ...g, permissions: String((1n << 10n) | (1n << 11n) | (1n << 38n)) })), threads: state.threads.map((c: { id: string }) => (c.id === thread.id ? { ...c, permissions: String((1n << 10n) | (1n << 11n) | (1n << 38n)) } : c)) }))
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.app > .chat .chat-history .message', { hasText: 'Posted before the lock' }).waitFor()
  return p
}

const banner = (p: Page) => p.locator('.app > .chat > .locked-banner')
const box = (p: Page) => p.locator('.app > .chat .chat-foot .composer textarea')
const foot = (p: Page) => p.locator('.app > .chat .chat-foot :is(.footer, .archived-bar, .output-bar)')

// FILM_STILLS: the whole phone as the app, in each theme, for the before and after of the kept box.
async function whole(size: 'desktop' | 'phone', mode: AppMode, thread: ThreadChannel, who: string, moderator: boolean) {
  if (!stills || size !== 'phone' || !mode.ios) return
  for (const theme of ['vocorum', 'dark']) {
    const q = await open(size, mode, thread, { theme: theme === 'dark' ? 'dark' : '', moderator })
    await banner(q).waitFor()
    await q.screenshot({ path: `${stills}/locked-box-${who}-${theme}.png` })
    await q.context().close()
  }
}

const windows: Array<[string, 'desktop' | 'phone', AppMode]> = [['a computer', 'desktop', {}], ...MODES.map(([name, mode]) => [`a phone as ${name}`, 'phone', mode] as [string, 'phone', AppMode])]

for (const [name, size, mode] of windows) {
  test.skipIf(!behaviour)(`${name}: the banner under the header, and Unlock clears it`, async () => {
    const thread = await lockedThread()
    const p = await open(size, mode, thread)
    try {
      await expect.poll(() => banner(p).locator('> span').innerText()).toBe(TEXT)
      // Under the header, the first thing below it.
      const [head, bar] = await Promise.all([p.locator('.app > .chat > .chat-header').boundingBox(), banner(p).boundingBox()])
      expect(Math.abs(bar!.y - (head!.y + head!.height))).toBeLessThanOrEqual(1)
      expect(bar!.width).toBeCloseTo(head!.width, 0)
      if (stills && size === 'phone' && mode.ios) {
        await p.screenshot({ path: `${stills}/x139-phone-vocorum.png`, clip: { x: 0, y: 0, width: 390, height: 200 } })
        const dark = await open(size, mode, thread, { theme: 'dark' })
        await banner(dark).waitFor()
        await dark.screenshot({ path: `${stills}/x139-phone-dark.png`, clip: { x: 0, y: 0, width: 390, height: 200 } })
        await dark.context().close()
      }
      await whole(size, mode, thread, 'owner', true)
      // The box stays for him under the banner, and what he sends arrives.
      await box(p).waitFor()
      await box(p).click()
      const said = `Still writing in a locked thread ${made}`
      await p.keyboard.type(said)
      await p.keyboard.press('Enter')
      await p.locator('.app > .chat .chat-history .message', { hasText: said }).waitFor()
      await expect.poll(async () => (await f.hub.twin.prisma.message.findMany({ where: { channelId: thread.id, content: said } })).length).toBe(1)
      await banner(p).getByRole('button', { name: 'Unlock' }).click()
      await banner(p).waitFor({ state: 'detached' })
      expect((await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: thread.id } })).locked).toBe(false)
    } finally {
      await p.context().close()
    }
  }, 90_000)

  test.skipIf(!behaviour)(`${name}: without Manage Threads the banner has no Unlock`, async () => {
    const thread = await lockedThread()
    const p = await open(size, mode, thread, { moderator: false })
    try {
      await banner(p).waitFor()
      await whole(size, mode, thread, 'member', false)
      expect(await banner(p).getByRole('button').count()).toBe(0)
      // The banner says who may write; nothing else stands at the chat's foot, as on Discord.
      expect(await foot(p).count()).toBe(0)
      expect(await box(p).count()).toBe(0)
    } finally {
      await p.context().close()
    }
  }, 90_000)
}
