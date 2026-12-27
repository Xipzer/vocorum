// In a chat shorter than its pane something goes from its end: what stands above comes down whole, from where it stood.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('the start of a short chat is seen whole as its newest message goes', async () => {
  const f = await startFold()
  try {
    const { hub } = f, home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: hub.options.config.guildId, name: 'general', type: 0 } })
    const p = await f.page('desktop', {}, { motion: true })
    await f.go(p, `#/c/${home.id}`)
    const send = (content: string) => p.evaluate(({ id, content }) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content, nonce: String(Math.random()).slice(2, 18) }) }).then(async (r) => ((await r.json()) as { id: string }).id), { id: home.id, content })
    await send('One')
    const last = await send(Array.from({ length: 9 }, (_, i) => `Line ${i}`).join('\n'))
    await p.locator('.message', { hasText: 'Line 8' }).waitFor()
    await p.waitForTimeout(2000)
    // Held on its way, to be looked at.
    await p.evaluate(() => {
      const { animate } = Element.prototype, w = window as unknown as { held: number }
      w.held = 0
      Element.prototype.animate = function (...how) {
        const run = animate.apply(this, how)
        if (this.closest('.chat-history') && JSON.stringify(how[0]).includes('translate')) { run.pause(); run.currentTime = 60; w.held++ }
        return run
      }
    })
    await p.evaluate((where) => fetch(where, { method: 'DELETE' }).then((r) => r.status), `/client/channels/${home.id}/messages/${last}`)
    await expect.poll(() => p.evaluate(() => (window as unknown as { held: number }).held)).toBeGreaterThan(0)
    expect(await p.locator('.start-icon').evaluate((disc) => {
      const r = disc.getBoundingClientRect()
      return document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).some((there) => disc.contains(there))
    }), 'it is cut off on its way').toBe(true)
  } finally { await f.stop() }
}, 60_000)
