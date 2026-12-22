// Names take their colour outside the chat too, as Discord's: in search results, pinned messages, the
// inbox's mentions, the Mentions page and the unread chats, a machine's message is in its bot's role
// colour, as it is in the chat. FOLD_SHOTS takes the four places in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

const BOT = '960000000000000078'
const RED = 'rgb(255, 0, 0)'
let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const twin = f.hub.twin
  const guildId = f.hub.options.config.guildId
  // The demo machine's Discord bot, in the server with its red role.
  await twin.mirrorUser({ id: BOT, username: 'Workstation PC', bot: true })
  await twin.mirrorMember({ guildId, userId: BOT })
  const role = (await twin.createRole({ guildId, name: 'Workstation PC', color: 0xff0000 })).id
  await twin.prisma.guildMember.update({ where: { guildId_userId: { guildId, userId: BOT } }, data: { roles: JSON.stringify([role]) } })
  await f.hub.mirror.machineBot('workstation', { discord_user_id: BOT, name: 'Workstation PC' })
  // A device's first window reads everything there is: what is sent after it is unread.
  for (const size of ['desktop', 'phone'] as const) {
    const first = await f.page(size)
    await f.go(first, NO_CHAT)
    await first.context().close()
  }
  await f.demo.kimaki.send(`<@${f.owner}> the lighthouse build finished.`)
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const colour = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color)

async function inbox(p: Page) {
  await f.go(p, NO_CHAT)
  await p.locator('.user-panel > .inbox-button').click()
}

test.skipIf(!behaviour)('a machine’s name is in its bot’s colour in the inbox, the unread chats, the Mentions page, pins and search', async () => {
  const p = await f.page('desktop')
  try {
    // Inbox, For you: the mention's author.
    await inbox(p)
    const mention = p.locator('.mention-row, .cm-row', { hasText: 'lighthouse' }).first()
    await mention.waitFor()
    expect(await colour(mention.locator('.ov-author, .cm-author').first())).toBe(RED)
    await still(p, 'names-inbox')
    // Inbox, Unreads: the unread line's author.
    await p.getByRole('tab', { name: /Unreads/ }).click()
    const line = p.locator('.unread-chat .cm-row', { hasText: 'lighthouse' }).first()
    await line.waitFor()
    expect(await colour(line.locator('.cm-author'))).toBe(RED)
    await p.keyboard.press('Escape')
    // The chat, as the reference (opening it reads it, so it comes after the inbox).
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const sent = p.locator('.message', { hasText: 'the lighthouse build finished' }).last()
    await sent.waitFor()
    expect(await colour(sent.locator('.message-head .author, .message-head b, .message-head .name').first())).toBe(RED)
    // Pinned messages.
    const id = (await sent.getAttribute('id'))!.slice(2)
    expect(await p.evaluate(([c, m]) => fetch(`/client/channels/${c}/pins/${m}`, { method: 'PUT' }).then((r) => r.status), [f.demo.kimaki.id, id] as const)).toBeLessThan(300)
    await p.getByRole('button', { name: 'Pinned messages', exact: true }).click()
    const pin = p.locator('.pin', { hasText: 'lighthouse' })
    await pin.waitFor()
    expect(await colour(pin.locator('.result-head b'))).toBe(RED)
    await still(p, 'names-pins')
    await p.keyboard.press('Escape')
    // Search results.
    await p.keyboard.press('Control+f')
    await p.keyboard.type('lighthouse')
    await p.keyboard.press('Enter')
    const result = p.locator('.result', { hasText: 'lighthouse' }).first()
    await result.waitFor()
    expect(await colour(result.locator('.result-head b'))).toBe(RED)
    await still(p, 'names-search')
  } finally {
    await p.context().close()
  }
}, 90_000)

// Stills: pins and search, in both themes, on a computer and a phone (after the test above pinned it).
test.skipIf(!stills)('stills: names in colour in pins and search', async () => {
  for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) {
    const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const sent = p.locator('.message', { hasText: 'lighthouse' }).last()
      await sent.waitFor()
      const id = (await sent.getAttribute('id'))!.slice(2)
      await p.evaluate(([c, m]) => fetch(`/client/channels/${c}/pins/${m}`, { method: 'PUT' }), [f.demo.kimaki.id, id] as const)
      if (size === 'desktop') {
        await p.getByRole('button', { name: 'Pinned messages', exact: true }).click()
        await p.locator('.pin', { hasText: 'lighthouse' }).waitFor()
        await still(p, `names-pins-${size}-${theme}`)
        await p.keyboard.press('Escape')
      }
      await p.keyboard.press('Control+f')
      await p.keyboard.type('lighthouse')
      await p.keyboard.press('Enter')
      await p.locator('.result', { hasText: 'lighthouse' }).first().waitFor()
      await still(p, `names-search-${size}-${theme}`)
    } finally {
      await p.context().close()
    }
  }
}, 120_000)
