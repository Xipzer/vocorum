// A spoilered file's name is hidden wherever one line stands for it. Here: the Inbox card's line per
// attached file (the reply bar, notices and Notifications rows go through summary(), text.test).

import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  // A device's first window reads everything there is: what is sent after it is unread.
  const first = await f.page('desktop')
  await f.go(first, NO_CHAT)
  await first.context().close()
  await f.demo.website.send({ content: `<@${f.owner}> the gate papers`, files: [
    new AttachmentBuilder(Buffer.from('1234'), { name: 'SPOILER_gate-code.pdf' }),
    new AttachmentBuilder(Buffer.from('notes'), { name: 'meeting-notes.pdf' }),
  ] })
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('the Inbox card names a spoilered file Spoiler and the others by name', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, NO_CHAT)
    await p.locator('.user-panel > .inbox-button').click()
    const card = p.locator('.inbox-panel', { hasText: 'the gate papers' })
    await card.locator('.inbox-file').first().waitFor()
    expect(await card.locator('.inbox-file').allTextContents()).toEqual(['Spoiler', 'meeting-notes.pdf'])
    expect(await card.innerText()).not.toContain('gate-code')
  } finally { await p.context().close() }
}, 60_000)
