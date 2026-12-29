// A link to a chat that no list has, and no answer came: "Channel unavailable" said of it that there is no such chat.
import { expect, test } from 'vitest'
import { behaviour, ready, shots, startFold } from './fold-kit.ts'

test.skipIf(!ready || !behaviour)('a chat for which no answer comes is not called unavailable until the hub says so', async () => {
  const f = await startFold()
  try {
    const { kimaki } = f.demo, unknown = '123456789012345678'
    for (const size of ['phone', 'desktop'] as const) {
      const p = await f.page(size, {}, size === 'phone' ? { touch: true } : undefined)
      await f.go(p, `#/c/${kimaki.id}`)
      let cut = true
      await p.route((url) => url.pathname.includes(`/channels/${unknown}`), (route) => (cut ? route.abort() : route.fallback()))
      await p.evaluate((id) => { location.hash = `#/c/${id}` }, unknown)
      const said = p.getByText("Couldn't load this conversation")
      await said.waitFor()
      expect(await p.getByText('Channel unavailable').count()).toBe(0)
      if (shots) await p.screenshot({ path: `${shots}/chat-unanswered-${size}.png` })
      cut = false
      await p.getByRole('button', { name: 'Retry' }).click()
      await p.getByText('Channel unavailable').waitFor()
      expect(await said.count()).toBe(0)
      await p.context().close()
    }
  } finally { await f.stop() }
}, 120_000)
