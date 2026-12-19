// The Workspace's address names what is shown (`?w=<file>@<v>`), and every step it takes is in the
// history. A spoilered file he has not asked to see is not named there either: while it is covered
// its address is its attachment (`?w=a:<id>`), as the Workspace opens on it by itself, as he chooses
// it in the menu and as he steps through its versions. Asked for, it has its name, as its title
// does. A link from a covered file's address, or one that names it, opens covered for whoever has it
// and does not keep the name. Every address the page writes is read here (pushState, replaceState,
// and where it stands). Synthetic messages on a test hub; a computer, both engines.
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

const done = 'Done: all above.\n-# *kimaki ⋅ main ⋅ 4m 12s ⋅ 9% ⋅ claude-opus-5-5*'

let f: Fold
let notes: ThreadChannel, lists: ThreadChannel
const file = { otter: '', heron: '', reeds1: '', reeds2: '' }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const sent = async (thread: ThreadChannel, content: string, name: string, words: string) => (await thread.send({ content, files: [new AttachmentBuilder(Buffer.from(words), { name })] })).attachments.first()!.id
  notes = await f.demo.kimaki.threads.create({ name: 'Plan the heron walk' })
  file.otter = await sent(notes, 'An older one.', 'SPOILER_otter-holt.md', '# Otter\n\nUnder the old mill.')
  await sent(notes, 'The open one.', 'route-notes.md', '# Route\n\nOpen to all.')
  file.heron = await sent(notes, 'The newer one.', 'SPOILER_heron-plan.md', '# Heron\n\nThey nest by the weir.')
  await notes.send(done)
  await f.hub.sessions.recompute(notes.id)
  lists = await f.demo.kimaki.threads.create({ name: 'List the reed beds' })
  file.reeds1 = await sent(lists, 'A first one.', 'reed-list.md', '# Reeds\n\nThe north bed.')
  file.reeds2 = await sent(lists, 'A second one.', 'SPOILER_reed-list-2.md', '# Reeds\n\nThe south bed too.')
  await lists.send(done)
  await f.hub.sessions.recompute(lists.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

// Every address the page writes into the history, and where it stands whenever that changes.
type Kept = { written: string[] }
const watched = async (p: Page) => {
  await p.addInitScript(() => {
    const kept = ((window as unknown as { kept: Kept }).kept = { written: [] as string[] })
    for (const way of ['pushState', 'replaceState'] as const) {
      const real = history[way].bind(history)
      history[way] = (state: unknown, unused: string, url?: string | URL | null) => { if (url != null) kept.written.push(String(url)); real(state, unused, url) }
    }
    const here = () => kept.written.push(location.href)
    addEventListener('hashchange', here)
    addEventListener('popstate', here)
  })
  return p
}
const written = (p: Page) => p.evaluate(() => (window as unknown as { kept: Kept }).kept.written.concat(location.href))
const at = (p: Page) => p.evaluate(() => new URLSearchParams(location.hash.split('?')[1] ?? '').get('w'))
const open = async (p: Page, thread: ThreadChannel, w = '') => {
  await f.go(p, `#/c/${thread.id}${w}`)
  await p.locator('.message', { hasText: 'Done: all' }).waitFor()
  if (!w) await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
  await p.locator('.workspace-pop').waitFor()
}
const cover = (p: Page) => p.locator('.workspace-pop').getByRole('button', { name: 'Show spoiler' })
// A file chosen in the Workspace's menu, by what its row says: the `nth` such row (two files say
// Spoiler; the menu may start with Back). The menu has gone before anything else is done.
const choose = async (p: Page, says: string, nth = 0) => {
  await p.locator('.workspace-pop .wsp-title').click()
  const row = p.locator('.sheet-item', { hasText: says }).nth(nth)
  await row.waitFor()
  await row.click()
  await p.locator('.sheet-item').first().waitFor({ state: 'detached' })
}

test.skipIf(!ready)('a covered file is in the address by its attachment, not its name: opened, chosen, gone back to; asked for, it has its name', async () => {
  const p = await watched(await f.page({ width: 1440, height: 900 }, { theme: 'dark' }))
  try {
    // The Workspace opens on the newest file, a spoiler.
    await open(p, notes)
    await expect.poll(() => cover(p).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => at(p)).toBe(`a:${file.heron}`)
    // The other spoilered file, chosen in the menu (the second row that says Spoiler): a step in the history.
    await choose(p, 'Spoiler', 1)
    await expect.poll(() => at(p)).toBe(`a:${file.otter}`)
    expect(await cover(p).count()).toBe(1)
    // The file that is no spoiler is named, as it was.
    await choose(p, 'route-notes.md')
    await expect.poll(() => at(p)).toBe('route-notes.md@1')
    // Back through those steps: each covered file is where it was, still not named.
    await p.goBack()
    await expect.poll(() => at(p)).toBe(`a:${file.otter}`)
    await p.goBack()
    await expect.poll(() => at(p)).toBe(`a:${file.heron}`)
    await expect.poll(() => cover(p).count()).toBe(1)
    expect((await written(p)).filter((u) => /heron|otter/i.test(u)), 'addresses that named a covered file').toEqual([])
    // Asked for, the file has its name there, in the same step of the history.
    const steps = await p.evaluate(() => history.length)
    await cover(p).click()
    await expect.poll(() => at(p)).toBe('heron-plan.md@1')
    expect(await p.evaluate(() => history.length)).toBe(steps)
    expect((await written(p)).filter((u) => /otter/i.test(u)), 'the file not asked for is still not named').toEqual([])
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)("a covered file's versions are stepped through without its name in the address", async () => {
  const p = await watched(await f.page({ width: 1440, height: 900 }, { theme: 'dark' }))
  try {
    await open(p, lists)
    await expect.poll(() => cover(p).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => at(p)).toBe(`a:${file.reeds2}`)
    // Its older version is no spoiler and is shown, but the file's address would name its newest.
    await p.locator('.workspace-pop').getByRole('button', { name: 'Older version' }).click()
    await expect.poll(() => at(p)).toBe(`a:${file.reeds1}`)
    await expect.poll(() => p.locator('.workspace-pop .look-doc').innerText().catch(() => '')).toContain('The north bed.')
    await p.locator('.workspace-pop').getByRole('button', { name: 'Newer version' }).click()
    await expect.poll(() => at(p)).toBe(`a:${file.reeds2}`)
    await expect.poll(() => cover(p).count()).toBe(1)
    expect((await written(p)).filter((u) => /reed-list/i.test(u)), 'addresses that named the covered file').toEqual([])
    await cover(p).click()
    await expect.poll(() => at(p)).toBe('reed-list.md@2')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a link to a covered file opens covered for whoever has it, and a link that names it does not keep the name', async () => {
  // The link he would share while it is covered.
  const next = await watched(await f.page({ width: 1440, height: 900 }, { theme: 'dark' }))
  try {
    await open(next, notes, `?w=a:${file.heron}`)
    await expect.poll(() => cover(next).count(), { timeout: 10_000 }).toBe(1)
    expect(await at(next)).toBe(`a:${file.heron}`)
    expect(await next.locator('.workspace-pop').evaluate((el) => /heron-plan|weir/i.test(el.outerHTML))).toBe(false)
    expect((await written(next)).filter((u) => /heron-plan/i.test(u))).toEqual([])
  } finally { await next.context().close() }
  // A link that names the file (shared after he asked for it): covered for the next person, and
  // the address they are left with is the attachment's.
  const named = await watched(await f.page({ width: 1440, height: 900 }, { theme: 'dark' }))
  try {
    await open(named, notes, '?w=heron-plan.md@1')
    await expect.poll(() => cover(named).count(), { timeout: 10_000 }).toBe(1)
    await expect.poll(() => at(named)).toBe(`a:${file.heron}`)
    expect(await named.evaluate(() => /heron-plan/i.test(location.href))).toBe(false)
  } finally { await named.context().close() }
}, 90_000)
