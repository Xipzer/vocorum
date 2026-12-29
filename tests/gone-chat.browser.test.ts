// An alert, a link or a bookmark leads to a chat that was deleted while he was away. "Channel unavailable. Check the link or your
// access." stood on an empty page then. Deleted before his eyes he is taken to the channel it stood in and told; now days later too.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready && behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const open = (p: Page) => p.evaluate(() => /^#\/c\/(\d+)/.exec(location.hash)?.[1])

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`${size}: a link to a thread that was deleted leads to its channel, and says so`, async () => {
  const { website, kimaki } = f.demo
  const thread = await website.threads.create({ name: `Old plans ${size}` })
  const said = await thread.send('Ready to look at.')
  await thread.delete()
  await expect.poll(() => f.hub.goneChats.of(thread.id)).toMatchObject({ parent_id: website.id })
  const p = await f.page(size, {}, size === 'phone' ? { touch: true } : undefined)
  try {
    await f.go(p, `#/c/${kimaki.id}`)
    await p.evaluate((hash) => { location.hash = hash }, `#/c/${thread.id}/${said.id}`)
    await expect.poll(() => open(p)).toBe(website.id)
    await p.getByText('This thread was deleted today').waitFor()
    expect(await p.getByText('Channel unavailable').count()).toBe(0)
    if (shots) await p.screenshot({ path: `${shots}/gone-chat-${size}.png` })
    // Back is where he came from, not the chat that is gone.
    await p.goBack()
    await expect.poll(() => open(p)).toBe(kimaki.id)
    // It was said of that place, and does not go with him into every other chat.
    await expect.poll(() => p.getByText('This thread was deleted today').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
