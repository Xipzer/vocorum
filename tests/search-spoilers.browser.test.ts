// A search result never shows a spoiler's words: its snippet says Spoiler where the spoiler is, a
// message found by a word that is only inside a spoiler still lists (as in Discord's search) with
// that word neither shown nor marked, and a spoilered file's name is hidden too, in a snippet and in
// the Files rows. Synthetic messages on a test hub; a phone and a computer, both engines.
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.website.send('The gate code is ||hunter2|| for tonight')
  await f.demo.website.send({ content: 'The orchard plan is attached', files: [new AttachmentBuilder(Buffer.from('plan'), { name: 'SPOILER_meadow-ledger.txt' })] })
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const field = (p: Page) => p.getByRole('textbox', { name: 'Search messages' })
const words = async (el: ReturnType<Page['locator']>) => (await el.innerText()).replace(/\s+/g, ' ').trim()
async function search(p: Page, words: string) {
  await field(p).fill(words)
  await p.keyboard.press('Enter')
  // What the last words found stays until these are answered.
  await p.locator('.search-body:not([aria-busy]) [data-result]').first().waitFor()
  return p.locator('.search-panel [data-result]').first()
}

for (const size of ['phone', 'desktop'] as const) {
  test.skipIf(!ready)(`${size}: a result's snippet says Spoiler for a spoiler, and a word only inside one is not shown or marked`, async () => {
    const p = size === 'phone' ? await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true }) : await f.page('desktop', { theme: 'dark' })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.chat-header').filter({ visible: true }).first().waitFor()
      if (size === 'phone') await p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
      else await p.locator('.chat-header .search-field').click()
      await field(p).waitFor()
      // A word beside the spoiler: marked, and the spoiler hidden.
      const beside = await search(p, 'gate')
      expect(await beside.locator('.snippet mark').allInnerTexts()).toEqual(['gate'])
      expect(await words(beside.locator('.snippet'))).toBe('The gate code is Spoiler for tonight')
      // The word inside it: the message is still found, the word is not in the page.
      const inside = await search(p, 'hunter2')
      await expect.poll(() => words(inside.locator('.snippet'))).toBe('The gate code is Spoiler for tonight')
      expect(await inside.locator('.snippet mark').count()).toBe(0)
      expect(await p.locator('.search-panel').innerText()).not.toContain('hunter2')
      // A spoilered file found by its name: the name stays hidden.
      const file = await search(p, 'meadow')
      await expect.poll(() => words(file.locator('.snippet'))).toBe('The orchard plan is attached Spoiler')
      expect((await p.locator('.search-panel .result .snippet').allInnerTexts()).join(' ')).not.toContain('meadow')
      // Files (the rows Search and the channel's page share): its row says Spoiler, never its name.
      await p.locator('.search-panel').getByRole('tab', { name: 'Files' }).click()
      await p.locator('.search-panel .find-row:not(.outlines *)').first().waitFor()
      const names = await p.locator('.search-panel .find-row:not(.outlines *) b').allInnerTexts()
      expect(names).toContain('Spoiler')
      expect(names.join(' ')).not.toContain('meadow')
    } finally { await p.context().close() }
  }, 60_000)
}
