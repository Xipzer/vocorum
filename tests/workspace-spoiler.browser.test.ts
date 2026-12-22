// The Workspace opens on the thread's newest file by itself. A file sent as a spoiler is covered there
// as it is in the chat (Media.tsx SpoilerCover) until he asks for it: before that nothing of it is in
// the Workspace, not its words, its name or its address, and a text file is not fetched. Each version
// is asked for by itself, and one not asked for is never drawn beside the one shown (Compare). Its
// name follows the same mark, as a file asked for in the chat shows its name: the title and the menu
// call a file Spoiler until he has asked for it, then by its name, and asking for one names no other.
// A file that is no spoiler opens as it did. Synthetic messages on a test hub; a computer, both engines.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

const image = (name: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../docs/images', name))
const done = 'Done: all above.\n-# *kimaki ⋅ main ⋅ 4m 12s ⋅ 9% ⋅ claude-opus-5-5*'

let f: Fold
let notes: ThreadChannel, maps: ThreadChannel, lists: ThreadChannel
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  notes = await f.demo.kimaki.threads.create({ name: 'Plan the heron walk' })
  await notes.send({ content: 'An older one.', files: [new AttachmentBuilder(Buffer.from('# Otter\n\nUnder the old mill.'), { name: 'SPOILER_otter-holt.md' })] })
  await notes.send({ content: 'The open one.', files: [new AttachmentBuilder(Buffer.from('# Route\n\nOpen to all.'), { name: 'route-notes.md' })] })
  await notes.send({ content: 'The newer one.', files: [new AttachmentBuilder(Buffer.from('# Heron\n\nThey nest by the weir.'), { name: 'SPOILER_heron-plan.md' })] })
  await notes.send(done)
  await f.hub.sessions.recompute(notes.id)
  maps = await f.demo.kimaki.threads.create({ name: 'Draw the pond map' })
  await maps.send({ content: 'A first one.', files: [new AttachmentBuilder(image('overview.png'), { name: 'SPOILER_pond-map.png' })] })
  await maps.send({ content: 'A second one.', files: [new AttachmentBuilder(image('dms.png'), { name: 'pond-map-2.png' })] })
  await maps.send(done)
  await f.hub.sessions.recompute(maps.id)
  lists = await f.demo.kimaki.threads.create({ name: 'List the reed beds' })
  await lists.send({ content: 'A first one.', files: [new AttachmentBuilder(Buffer.from('# Reeds\n\nThe north bed.'), { name: 'reed-list.md' })] })
  await lists.send({ content: 'A second one.', files: [new AttachmentBuilder(Buffer.from('# Reeds\n\nThe south bed too.'), { name: 'SPOILER_reed-list-2.md' })] })
  await lists.send(done)
  await f.hub.sessions.recompute(lists.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const SECRET = /heron-plan|weir|otter/i
// What the Workspace calls the file shown (its title), and each file in its menu.
const title = (p: Page) => p.locator('.workspace-pop .wsp-title .look-name').innerText()
const rows = async (p: Page) => {
  await p.locator('.workspace-pop .wsp-title').click()
  await p.locator('.sheet-item').first().waitFor()
  const all = (await p.locator('.sheet-item .sheet-item-text').allTextContents()).map((t) => t.trim())
  await p.keyboard.press('Escape')
  await p.locator('.sheet-item').first().waitFor({ state: 'detached' })
  return all
}

test.skipIf(!ready)('a spoilered newest file is covered until asked for: nothing of it in the Workspace, and not fetched', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  const asked: string[] = []
  p.on('request', (r) => asked.push(r.url()))
  try {
    await f.go(p, `#/c/${notes.id}`)
    await p.locator('.message', { hasText: 'Done: all' }).waitFor()
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    const pop = p.locator('.workspace-pop')
    await pop.waitFor()
    const cover = pop.getByRole('button', { name: 'Show spoiler' })
    await expect.poll(() => cover.count(), { timeout: 10_000 }).toBe(1)
    const html = await pop.evaluate((el) => el.outerHTML)
    expect.soft(SECRET.test(html), `in the Workspace while covered: ${SECRET.exec(html)?.[0]}`).toBe(false)
    expect.soft(await pop.locator('.look-body').count(), 'a viewer while covered').toBe(0)
    expect.soft(asked.filter((u) => SECRET.test(u)), 'fetched while covered').toEqual([])
    expect.soft(await title(p), 'its title while covered').toBe('Spoiler')
    // The cover is the chat's card, drawn as one here too: its ground and its line, not bare words on the pane.
    const card = await cover.evaluate((el) => { const s = getComputedStyle(el); return { ground: s.backgroundColor !== 'rgba(0, 0, 0, 0)', line: s.boxShadow !== 'none' } })
    expect.soft(card).toEqual({ ground: true, line: true })
    // Asked for from the keyboard: it is the file, and focus stays in the Workspace.
    await cover.focus()
    await p.keyboard.press('Enter')
    await expect.poll(() => pop.locator('.look-doc').innerText().catch(() => '')).toContain('They nest by the weir.')
    expect(await cover.count()).toBe(0)
    expect(await p.evaluate(() => Boolean(document.activeElement?.closest('.workspace-pop')))).toBe(true)
    // Asked for, it has its name, in the title and in the menu; the other spoilered file is not named.
    expect.soft(await title(p), 'its title once asked for').toBe('heron-plan.md')
    expect.soft(await pop.locator('.wsp-title').getAttribute('aria-label')).toBe("heron-plan.md: the thread's files")
    const named = await rows(p)
    // (A row reads its name, then who sent it and when.)
    expect.soft(named.map((t) => ['heron-plan.md', 'route-notes.md', 'Spoiler'].find((name) => t.startsWith(name)) ?? t), 'the menu once one is asked for').toEqual(['heron-plan.md', 'route-notes.md', 'Spoiler', 'Open on Another Device'])
    expect.soft(named.join(' ')).not.toMatch(/otter/i)
    // A file that is no spoiler opens as it did.
    await pop.locator('.wsp-title').click()
    await p.locator('.sheet-item', { hasText: 'route-notes.md' }).click()
    await expect.poll(() => pop.locator('.look-doc').innerText().catch(() => '')).toContain('Open to all.')
    expect(await cover.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('versions: a spoilered older version is not compared with, and is covered when stepped to', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${maps.id}`)
    await p.locator('.message', { hasText: 'Done: all' }).waitFor()
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    const pop = p.locator('.workspace-pop')
    const cover = pop.getByRole('button', { name: 'Show spoiler' })
    const compare = pop.getByRole('button', { name: 'Compare with the previous version' })
    const hidden = pop.locator('img[src*="SPOILER_pond-map"]')
    // The newest is no spoiler: shown at once, with nothing of the older one beside it.
    await pop.locator('img.look-image').waitFor()
    expect(await cover.count()).toBe(0)
    expect.soft(await compare.count(), 'Compare with a covered version').toBe(0)
    // Stepped to, the older one is covered, and the way back stays.
    await pop.getByRole('button', { name: 'Older version' }).click()
    await expect.poll(() => cover.count(), { timeout: 10_000 }).toBe(1)
    expect.soft(await hidden.count(), 'the covered picture in the Workspace').toBe(0)
    // The file is called by its newest version, which is no spoiler; the covered one's own name is nowhere.
    expect.soft(await title(p)).toBe('pond-map-2.png')
    expect.soft(await pop.evaluate((el) => /pond-map\.png/.test(el.outerHTML)), "the covered version's name in the Workspace").toBe(false)
    expect(await pop.getByRole('button', { name: 'Newer version' }).isEnabled()).toBe(true)
    // Asked for, it is the picture; then the newer one can be compared with it.
    await cover.click()
    await expect.poll(() => hidden.count()).toBe(1)
    await pop.getByRole('button', { name: 'Newer version' }).click()
    await expect.poll(() => compare.count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('names: a file whose newest version is covered is called by the version shown if that is open, else Spoiler', async () => {
  const p = await f.page({ width: 1440, height: 900 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${lists.id}`)
    await p.locator('.message', { hasText: 'Done: all' }).waitFor()
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    const pop = p.locator('.workspace-pop')
    const cover = pop.getByRole('button', { name: 'Show spoiler' })
    // It opens on the newest, a spoiler: covered and not named, in the title and in the menu.
    await expect.poll(() => cover.count(), { timeout: 10_000 }).toBe(1)
    expect.soft(await title(p)).toBe('Spoiler')
    expect.soft((await rows(p)).join(' ')).not.toMatch(/reed-list/)
    // The older version is no spoiler: shown, the file has that version's name.
    await pop.getByRole('button', { name: 'Older version' }).click()
    await expect.poll(() => pop.locator('.look-doc').innerText().catch(() => '')).toContain('The north bed.')
    expect.soft(await title(p)).toBe('reed-list.md')
    expect.soft((await rows(p)).join(' ')).not.toMatch(/reed-list-2/)
    // Back on the newest it is covered and Spoiler again, until he asks for it.
    await pop.getByRole('button', { name: 'Newer version' }).click()
    await expect.poll(() => cover.count()).toBe(1)
    expect.soft(await title(p)).toBe('Spoiler')
    await cover.click()
    await expect.poll(() => pop.locator('.look-doc').innerText().catch(() => '')).toContain('The south bed too.')
    expect.soft(await title(p)).toBe('reed-list-2.md')
  } finally { await p.context().close() }
}, 60_000)
