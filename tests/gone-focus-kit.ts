// What the gone-focus cases share: where the keyboard is, and an item's control pressed by the keyboard until the item goes.
import type { Locator, Page } from 'playwright-core'
import { expect } from 'vitest'
import { ChannelType, type ForumChannel } from 'discord.js'
import type { Fold } from './fold-kit.ts'

// The page, a place that took the focus of an item gone (by its first class), or a control (by its name).
export const where = (p: Page) => p.evaluate(() => {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body) return 'page'
  return a.matches('[data-live-rows]') ? `list ${a.className.split(' ')[0]}` : `control ${a.getAttribute('aria-label') ?? a.textContent?.trim().slice(0, 30) ?? ''}`
})

// The item's control pressed by the keyboard; the item goes (`items` counts down to `left`); where the keyboard is then.
export async function goneBy(p: Page, control: Locator, items: Locator, left: number) {
  await control.focus()
  await p.keyboard.press('Enter')
  await expect.poll(() => items.count()).toBe(left)
  await p.waitForTimeout(100)
  return where(p)
}

// A forum made by the demo bot, with these tags, as an agent's machine makes one.
export async function forumWith(f: Fold, name: string, tags: string[]) {
  const guild = await f.demo.bot.guilds.fetch(f.hub.options.config.guildId)
  const forum = (await guild.channels.create({ name, type: ChannelType.GuildForum })) as ForumChannel
  await forum.setAvailableTags(tags.map((tag) => ({ name: tag })))
  return forum
}

// What another app shared, kept on the device as the service worker keeps it (public/sw.js), for a
// window whose worker is blocked; the app then opens "Share to…" at #/share.
export const sharedFiles = (p: Page, names: string[]) => p.evaluate(async (names) => {
  const cache = await caches.open('vocorum-share')
  for (const [i, name] of names.entries()) await cache.put(`/share/file/kit/${i}`, new Response(`${name} bytes`, { headers: { 'content-type': 'text/plain', 'x-name': encodeURIComponent(name) } }))
  await cache.put('/share/meta', Response.json({ id: 'kit', files: names.length, title: '', text: '', url: '' }))
}, names)
