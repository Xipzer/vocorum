// A spoilered file's name is hidden wherever a file is named in one line, by the one rule (the app's
// shownFileName in spoiler-file.ts, on src/spoiler-text.ts): the excerpt that names a message in
// selection, and the Workspace's title and its menu of the thread's files. A file that is no spoiler
// keeps its name.
// Synthetic messages on a test hub; a computer, both engines.
import { AttachmentBuilder, type Message, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
let work: ThreadChannel
let hidden: Message, open: Message
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  hidden = await f.demo.website.send({ files: [new AttachmentBuilder(Buffer.from('ledger'), { name: 'SPOILER_meadow-ledger.txt' })] })
  open = await f.demo.website.send({ files: [new AttachmentBuilder(Buffer.from('notes'), { name: 'orchard-notes.txt' })] })
  work = await f.demo.kimaki.threads.create({ name: 'Plan the meadow' })
  await work.send({ content: 'The open notes.', files: [new AttachmentBuilder(Buffer.from('# Orchard\n\nOpen notes.'), { name: 'orchard-notes.md' })] })
  await work.send({ content: 'The hidden plan.', files: [new AttachmentBuilder(Buffer.from('# Meadow\n\nThe plan.'), { name: 'SPOILER_meadow-plan.md' })] })
  await work.send('Done: both are above.\n-# *kimaki ⋅ main ⋅ 4m 12s ⋅ 9% ⋅ claude-opus-5-5*')
  await f.hub.sessions.recompute(work.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!ready)('selection: a message that is only a spoilered file is named Spoiler, another by its file', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const row = p.locator(`#m-${open.id}`)
    await row.waitFor()
    await row.hover()
    await row.getByRole('button', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: 'Select Messages', exact: true }).click()
    const label = (id: string) => p.locator(`button[data-pick-id="${id}"]`).getAttribute('aria-label')
    await p.locator(`button[data-pick-id="${hidden.id}"]`).waitFor()
    expect(await label(open.id)).toMatch(/: orchard-notes\.txt$/)
    expect(await label(hidden.id)).toMatch(/: Spoiler$/)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("the Workspace: its title and its menu call a spoilered file Spoiler", async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${work.id}`)
    await p.locator('.message', { hasText: 'Done: both' }).waitFor()
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    const pop = p.locator('.workspace-pop')
    await pop.waitFor()
    // The newest file is the spoilered one: the title does not say its name.
    await expect.poll(() => pop.locator('.wsp-title .look-name').innerText()).toBe('Spoiler')
    expect(await pop.locator('.wsp-title').getAttribute('aria-label')).not.toContain('meadow')
    // The mark that opens the menu stands right after a short name, not where an 8-letter one would end.
    expect(await pop.locator('.wsp-title').evaluate((e) => {
      const text = document.createRange(); text.selectNodeContents(e.querySelector('.look-name')!)
      return e.querySelector('svg')!.getBoundingClientRect().left - text.getBoundingClientRect().right
    })).toBeLessThanOrEqual(5)
    await pop.locator('.wsp-title').click()
    const labels = (await p.locator('.sheet-item .sheet-item-text').allTextContents()).map((t) => t.trim())
    expect(labels.some((t) => t.startsWith('Spoiler'))).toBe(true)
    expect(labels.some((t) => t.startsWith('orchard-notes.md'))).toBe(true)
    expect(labels.join(' ')).not.toContain('meadow')
  } finally { await p.context().close() }
}, 60_000)
