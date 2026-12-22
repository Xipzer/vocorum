// A spoilered file's name is hidden wherever a file is named in one line, by the one rule (the app's
// shownFileName in spoiler-file.ts, on src/spoiler-text.ts): the excerpt that names a message in
// selection, and the Workspace's title and its menu of the thread's files. A file that is no spoiler
// keeps its name.
// A file that only its component covers (a bot's box or file with `spoiler: true`) is hidden in the same places,
// and its picture is not drawn in the Media and Pins tabs.
// Synthetic messages on a test hub; a computer and a phone, both engines.
import fs from 'node:fs'
import path from 'node:path'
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

test.skipIf(!ready)('a file only its component covers is not named or drawn in Media, Files, Pins or the Workspace', async () => {
  const picture = fs.readFileSync(path.resolve(import.meta.dirname, '../docs/images', 'overview.png'))
  const send = (to: { send: (m: never) => Promise<Message> }) => to.send({ flags: 1 << 15, files: [new AttachmentBuilder(picture, { name: 'otter-pond.png' }), new AttachmentBuilder(Buffer.from('# Otter'), { name: 'otter-walk.md' })], components: [
    { type: 12, items: [{ spoiler: true, media: { url: 'attachment://otter-pond.png' } }] },
    { type: 17, spoiler: true, components: [{ type: 13, file: { url: 'attachment://otter-walk.md' } }] },
  ] } as never)
  const project = f.demo.website
  await (await send(project)).pin()
  const thread = await f.demo.kimaki.threads.create({ name: 'Watch the river' })
  await send(thread)
  const phone = await f.page('phone', { theme: 'dark' }), desk = await f.page('desktop', { theme: 'dark' })
  const asked: string[] = []
  for (const p of [phone, desk]) p.on('request', (r) => { if (/otter/.test(r.url())) asked.push(r.url()) })
  const said = (p: typeof phone) => p.evaluate(() => /otter[\w-]*/i.exec(document.documentElement.outerHTML)?.[0] ?? null)
  try {
    await f.go(phone, `#/c/${project.id}`)
    await phone.locator('.chat-header .chat-title').tap()
    await phone.getByRole('tab', { name: 'Media' }).tap()
    await phone.locator('.search-media-tile', { hasText: 'Spoiler' }).waitFor()
    expect(await said(phone)).toBeNull()
    await phone.getByRole('tab', { name: 'Files' }).tap()
    await phone.locator('.find-row', { hasText: 'Spoiler' }).first().waitFor()
    expect(await said(phone)).toBeNull()
    await phone.getByRole('tab', { name: 'Pins' }).tap()
    await phone.locator('.pin-media').getByRole('button', { name: 'Show spoiler' }).first().waitFor()
    expect(await phone.locator('.pin-media').getByRole('button', { name: 'Show spoiler' }).count()).toBe(2)
    expect(await said(phone)).toBeNull()
    await f.go(desk, `#/c/${thread.id}?w=`)
    await desk.locator('.wsp-title').waitFor()
    await expect.poll(() => desk.locator('.wsp-title .look-name').innerText()).toBe('Spoiler')
    await desk.locator('.wsp-title').click()
    await desk.locator('.sheet-item', { hasText: 'Spoiler' }).first().waitFor()
    expect(await said(desk)).toBeNull()
    expect(asked).toEqual([])
  } finally { await phone.context().close(); await desk.context().close() }
}, 60_000)
