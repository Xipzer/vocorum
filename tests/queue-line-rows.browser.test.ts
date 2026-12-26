// A message that waits says "Queued" in its own head. Its bot says it in a line of its own as well, for Discord: here that
// line has no row, so the answer to the message before does not come to stand under the words of the one that waits.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('the bot\'s "Queued" line has no row where the message says it, and stays where it does not', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Two questions' }), p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.composer textarea').first().waitFor()
    const says = (content: string) => p.evaluate(async ([id, body]) => ((await fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then((r) => r.json())) as { id: string }).id, [thread.id, JSON.stringify({ content })] as const)
    const channel = await f.demo.kimaki.client.channels.fetch(thread.id) as ThreadChannel
    const bot = (content: string, to?: string) => channel.send({ content, ...(to && { reply: { messageReference: to } }) })
    // As if this chat's bot had taken it to wait.
    const waits = async (content: string) => { const id = await says(content); await f.hub.twin.prisma.message.update({ where: { id }, data: { extra: JSON.stringify({ delivery: 'queue' }) } }); return id }
    const first = await says('How long is the build?')
    const second = await waits('And the tests?'), third = await says('And the lint?')
    const line = await bot('-# Queued at position 1. Delete the original message to remove it, or use /clear-queue position:1', second)
    const other = await bot('-# Queued at position 2. Delete the original message to remove it, or use /clear-queue position:2', third)
    await p.reload()
    await p.locator(`#m-${other.id}`).waitFor()
    await p.locator(`#m-${second} .queue-tag`).waitFor()
    expect(await p.locator(`#m-${line.id}`).count()).toBe(0)
    await line.edit('-# Queued')
    const answer = await bot('The build takes two minutes.')
    await p.locator(`#m-${answer.id}`).waitFor()
    const taken = await bot('-# Queued message sent', second)
    await p.locator(`#m-${taken.id}`).waitFor()
    expect(await p.locator(`#m-${line.id}`).count()).toBe(0)
    // A way to that line leads to the message that says it.
    await f.go(p, `#/c/${thread.id}/${line.id}`)
    await expect.poll(() => p.locator(`#m-${second}`).evaluate((m) => /found|target|flash|jump/.test(m.className) || m.getAnimations({ subtree: true }).length > 0)).toBe(true)
    expect(await p.getByText('hidden in this view').count()).toBe(0)
    // He deletes one that waits: no line comes up for it.
    const fourth = await waits('Never mind this one'), gone = await bot('-# Queued at position 1. Delete the original message to remove it, or use /clear-queue position:1', fourth)
    await p.reload()
    await p.locator(`#m-${fourth} .queue-tag`).waitFor()
    await gone.edit('-# Removed from queue')
    await p.evaluate(([c, m]) => fetch(`/client/channels/${c}/messages/${m}`, { method: 'DELETE' }), [thread.id, fourth] as const)
    await p.locator(`#m-${fourth}`).waitFor({ state: 'detached' })
    await p.waitForTimeout(300)
    expect(await p.locator(`#m-${gone.id}`).count()).toBe(0)
    expect(await p.locator(`#m-${first}`).count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
