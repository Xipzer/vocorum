// MENU-018: a menu item Discord also has reads as Discord's, in Discord's casing, and takes its words
// from one source (web/src/menu-words.ts), so the same item cannot read two ways in two menus. No menu
// item elsewhere writes one of those words itself, in any casing, nor one of the old words those items
// had before (Mark server as read, Invite people, Copy ID...). Items Discord does not have keep ours.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const src = new URL('../web/src/', import.meta.url)
const OLD = ['mark server as read', 'invite people', 'invite to channel', 'copy id']

test('menu items Discord has take its words from menu-words.ts', async () => {
  const { W } = await import('../web/src/menu-words.ts')
  const words = new Set(Object.values(W).flatMap((v) => (typeof v === 'string' ? [v.toLowerCase()] : [])))
  // Discord's casing (its desktop menus): words after the first are capitalised but for its small
  // words, and As in Mark As Read and To in Jump To Top are Discord's own.
  expect([W.markAsRead, W.jumpToTop, W.copyLink, W.serverSettings, W.hideMutedChannels, W.addToFavorites, W.copyServerId, W.inviteToServer])
    .toEqual(['Mark As Read', 'Jump To Top', 'Copy Link', 'Server Settings', 'Hide Muted Channels', 'Add to Favorites', 'Copy Server ID', 'Invite to Server'])
  expect(W.mute('Thread')).toBe('Mute Thread')
  const found: string[] = []
  for (const name of readdirSync(src)) {
    if (!/\.tsx?$/.test(name) || name === 'menu-words.ts') continue
    readFileSync(new URL(name, src), 'utf8').split('\n').forEach((line, i) => {
      // A menu item: a label with something to run.
      const at = line.search(/(?<![-\w])label:/)
      if (at < 0 || !/\brun\b/.test(line)) return
      for (const m of line.slice(at).matchAll(/'([^'\\]*)'/g)) {
        const w = m[1]!.toLowerCase()
        if (words.has(w) || OLD.includes(w)) found.push(`${name}:${i + 1} ${m[1]}`)
      }
    })
  }
  expect(found).toEqual([])
})
