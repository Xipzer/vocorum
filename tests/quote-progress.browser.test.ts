import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'

test.skipIf(!behaviour)('a cold archived thread and repeated navigation through comparison lines stay responsive', async () => {
  const f = await startFold()
  try {
    const target = await f.demo.kimaki.threads.create({ name: 'Archived calculations' })
    const other = await f.demo.kimaki.threads.create({ name: 'Other messages' })
    const first = await other.send('Other conversation')
    const body = await target.send('>5\n>>\n>\tplain\n> first quote\n>\n> second quote\n>x\n>>> rest of message')
    await target.setArchived(true)
    const p = await f.page('desktop')
    try {
      await f.go(p, `#/c/${target.id}`)
      const row = p.locator(`#m-${body.id}`)
      await row.waitFor({ timeout: 5000 })
      const text = await row.textContent()
      for (const raw of ['>5', '>>', '>\tplain', '>x']) expect(text).toContain(raw)
      expect(await row.locator('blockquote').allTextContents()).toEqual(['first quote\n\nsecond quote', 'rest of message'])
      await p.locator('.locked-banner', { hasText: 'archived' }).waitFor()
      await p.evaluate(([a, b]) => {
        for (let i = 0; i < 32; i++) location.hash = `#/c/${i % 2 ? a : b}`
        location.hash = `#/c/${b}`
      }, [target.id, other.id])
      await p.locator(`#m-${first.id}`).waitFor({ timeout: 5000 })
      await p.evaluate(id => { location.hash = `#/c/${id}` }, target.id)
      await row.waitFor({ timeout: 5000 })
      expect(await p.evaluate(() => new Promise<boolean>(resolve => requestAnimationFrame(() => resolve(true))))).toBe(true)
    } finally { await p.context().close() }
  } finally { await f.stop() }
}, 60_000)
