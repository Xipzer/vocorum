// A change to who may see a channel that the hub never answers (the connection died without a word): its controls
// were off for good. The wait ends, he is told it may have been made, not that it failed, and before anything can
// be pressed again the page shows what the hub has.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const made of [true, false]) test.skipIf(!behaviour)(`Private channel, no answer from the hub, which ${made ? 'made the change' : 'never got it'}`, async () => {
  const p = await f.page('desktop')
  try {
    const { id } = await f.demo.kimaki.guild.channels.create({ name: `plans-${made}` })
    await p.clock.install()
    await f.go(p, `#/c/${id}`)
    const asked: string[] = []
    await p.route(`**/client/channels/${id}/private`, async (r) => {
      asked.push('private')
      if (made) await r.fetch()
    })
    await p.getByRole('button', { name: 'Add members or roles' }).click()
    const layer = p.locator('.settings-layer'), choice = layer.getByRole('switch', { name: 'Private channel' })
    await choice.click()
    await expect.poll(() => asked.length).toBe(1)
    await expect.poll(() => choice.isDisabled()).toBe(true)
    let read = 0
    p.on('request', (r) => { if (new URL(r.url()).pathname === '/client/state') read++ })
    await p.clock.runFor(61_000)
    const note = layer.getByRole('alert').filter({ hasText: 'The change may have been made' })
    await note.waitFor()
    await expect.poll(() => choice.isEnabled()).toBe(true)
    expect(await choice.getAttribute('aria-checked')).toBe(String(made))
    expect(asked).toEqual(['private'])
    expect(read).toBeGreaterThan(0)
  } finally { await p.unrouteAll({ behavior: 'ignoreErrors' }); await p.context().close() }
}, 60_000)
