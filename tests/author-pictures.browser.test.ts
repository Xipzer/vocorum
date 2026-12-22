// An agent has one face: whoever's name a message carries, its picture is that machine's too, in the
// chat and in every list that shows the message outside it. The chat asked for the machine's picture;
// Notifications, the pins, the unreads, Search and a forum's posts asked for the bot account's, which has
// none on a hub whose machines share one bot, and showed the first letter of a name nobody there sees.
import { ChannelType, type ForumChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
let forum: ForumChannel
const FACE = '/client/machine-icons/workstation/avatar?v=face'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const line = await f.demo.website.send(`<@${f.owner}> the release notes are ready`)
  await line.pin()
  forum = (await f.demo.website.guild.channels.create({ name: 'ideas', type: ChannelType.GuildForum, parent: f.demo.website.parentId! })) as ForumChannel
  await forum.threads.create({ name: 'Dark mode for the docs', message: { content: 'Too bright at night' } })
  await f.hub.search.flush()
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function open(size: 'desktop' | 'phone', at: string) {
  const p = await f.page(size, {}, { ios: size === 'phone', touch: size === 'phone' })
  await rewriteState(p, (s) => ({ ...s, machine_icons: { workstation: { avatar: 'face', guild_icon: null } }, machine_bots: { workstation: { discord_user_id: '701', name: 'Desk PC' } } }))
  await p.route('**/client/machine-icons/workstation/avatar?*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#7153c6"/></svg>' }))
  await f.go(p, at)
  return p
}
const press = (p: Page, l: Locator, size: string) => size === 'phone' ? l.tap() : l.click()
/** The picture beside a name: its address once it has loaded, else the letter standing in for it. */
const face = (row: Locator) => row.locator('.avatar').first().evaluate((el) => el instanceof HTMLImageElement ? el.naturalWidth > 0 && el.getAttribute('src')!.split('#').at(-1) : `the letter ${el.textContent}`)

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`${size}: an agent's message shows its machine's picture wherever it is listed`, async () => {
    const p = await open(size, `#/c/${f.demo.website.id}`)
    const said = { hasText: 'the release notes are ready' }
    try {
      // Its line stands under the one before it by the same bot, whose row has the picture for both.
      await p.locator('.message', said).last().waitFor()
      await expect.poll(() => face(p.locator('.chat-history .message:has(.avatar)').last()), { message: 'the chat' }).toBe(FACE)

      await press(p, p.locator('.chat-header [aria-label="Search messages"]:visible').first(), size)
      await p.getByRole('textbox', { name: 'Search messages' }).first().fill('release notes')
      await p.locator('.result', said).first().waitFor()
      await expect.poll(() => face(p.locator('.result', said).first()), { message: 'Search' }).toBe(FACE)

      await f.go(p, `#/c/${forum.id}`)
      const post = p.locator('.forum-post', { hasText: 'Dark mode for the docs' })
      await post.waitFor()
      await expect.poll(() => face(post), { message: 'a forum post' }).toBe(FACE)
      expect(await post.locator('.forum-post-owner').innerText(), 'its name, as the chat has it').toMatch(/Desk PC$/)

      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
      await press(p, p.locator('.user-panel .inbox-button'), size)
      const mention = p.locator('.notif, .mention-row, .unread-chat .cm-row', said).first()
      await mention.waitFor()
      await expect.poll(() => face(mention), { message: 'Notifications' }).toBe(FACE)

      if (size === 'phone') return
      await p.getByRole('tab', { name: /Unreads/ }).click()
      await f.demo.kimaki.send('Nightly import finished.')
      const unread = p.locator('.unread-chat .cm-row', { hasText: 'Nightly import finished.' }).first()
      await unread.waitFor()
      await expect.poll(() => face(unread), { message: 'an unread line' }).toBe(FACE)

      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.chat-header [aria-label="Pinned messages"]').click()
      await p.locator('.pin', said).waitFor()
      await expect.poll(() => face(p.locator('.pin', said)), { message: 'the pins' }).toBe(FACE)
    } finally { await p.context().close() }
  }, 90_000)
