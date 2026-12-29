// A document he reads in the Workspace gets a new version: it is shown at the place he was reading, not at
// its top, and an older version steps to that place too. One he has read elsewhere keeps his place in it.
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const notes = (v: number) => ({ name: v === 1 ? 'notes.md' : `notes-${v}.md`, attachment: Buffer.from(`# Pass ${v}\n\n` + Array.from({ length: 65 }, (_, n) => `Paragraph ${n} of pass ${v}.`).join('\n\n')) })
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: a new version of the document he reads keeps his place`, async () => {
    const thread: ThreadChannel = await f.demo.kimaki.threads.create({ name: `Notes ${size}` })
    await thread.send({ content: 'Notes', files: [notes(1)] })
    const p = await f.page(size)
    try {
      await f.go(p, `#/c/${thread.id}?w=notes.md@1`)
      const pop = p.locator('.workspace-pop'), body = pop.locator('.look-body')
      const at = (value?: number) => body.evaluate((el, y) => { if (y !== undefined) el.scrollTop = y; return el.scrollTop }, value)
      await body.locator('h1', { hasText: 'Pass 1' }).waitFor()
      expect(await at(600)).toBe(600)
      await thread.send({ content: 'Again', files: [notes(2)] })
      await body.locator('h1', { hasText: 'Pass 2' }).waitFor()
      await expect.poll(() => at()).toBe(600)
      await at(900)
      // WebKit moves it a moment later where no finger did.
      await p.waitForTimeout(300)
      await pop.getByRole('button', { name: 'Older version' }).click()
      await body.locator('h1', { hasText: 'Pass 1' }).waitFor()
      await expect.poll(() => at()).toBe(600)
      await pop.getByRole('button', { name: 'Newer version' }).click()
      await body.locator('h1', { hasText: 'Pass 2' }).waitFor()
      await expect.poll(() => at()).toBe(900)
    } finally {
      await p.context().close()
    }
  }, 60_000)
}
