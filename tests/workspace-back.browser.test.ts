// The Workspace and Back. Opened by its button in the chat's header, it is one step: Back closes it and
// leaves him in the chat (the popover's own write of the item it shows names that same entry, it adds
// none). A link to another chat's Workspace that comes while one is open goes there: that chat, and
// its Workspace on its own file.
import type { Page } from 'playwright-core'
import { AttachmentBuilder, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold, a: ThreadChannel, b: ThreadChannel
const md = (title: string) => Buffer.from(`# ${title}\n\nSome notes for the test.\n`)
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  a = await f.demo.kimaki.threads.create({ name: 'Plan the walk' })
  await a.send('Starting the plan.')
  await a.send({ content: 'Notes attached.', files: [new AttachmentBuilder(md('Walk notes'), { name: 'notes.md' })] })
  b = await f.demo.kimaki.threads.create({ name: 'Plan the ferry' })
  await b.send('Starting the ferry plan.')
  await b.send({ content: 'Times attached.', files: [new AttachmentBuilder(md('Ferry times'), { name: 'times.md' })] })
  await f.hub.sessions.recompute(a.id)
  await f.hub.sessions.recompute(b.id)
}, 120_000)
afterAll(async () => { await f?.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
const hash = (p: Page) => p.evaluate(() => location.hash)
async function openThread(p: Page, t: ThreadChannel, text: string) {
  await f.go(p, `#/c/${t.id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
  await p.locator('.message', { hasText: text }).waitFor()
}

test.skipIf(!behaviour)('a computer: Back closes a Workspace opened by its header button, in one step', async () => {
  const p = await f.page('desktop')
  try {
    await openThread(p, a, 'Notes attached.')
    const before = await p.evaluate(() => history.length)
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop(p).locator('.look-doc h1', { hasText: 'Walk notes' }).waitFor()
    await expect.poll(() => hash(p)).toBe(`#/c/${a.id}?w=notes.md@1`)
    await p.waitForTimeout(500)
    expect.soft(await p.evaluate(() => history.length)).toBe(before + 1)
    await p.goBack()
    await pop(p).waitFor({ state: 'detached' })
    expect(await hash(p)).toBe(`#/c/${a.id}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a computer: a link to another chat's Workspace while one is open goes to that chat and its file", async () => {
  const p = await f.page('desktop')
  try {
    await openThread(p, a, 'Notes attached.')
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop(p).locator('.look-doc h1', { hasText: 'Walk notes' }).waitFor()
    await p.evaluate((h) => { location.hash = h }, `#/c/${b.id}?w=`)
    await p.locator('.app > .chat .message', { hasText: 'Times attached.' }).waitFor()
    await pop(p).locator('.look-doc h1', { hasText: 'Ferry times' }).waitFor()
    await expect.poll(() => hash(p)).toBe(`#/c/${b.id}?w=times.md@1`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a computer: an entry an agent's open once marked reads as shut, whatever was kept open", async () => {
  const p = await f.page('desktop')
  try {
    await openThread(p, a, 'Notes attached.')
    // He kept it open in this thread (the button), then went Back: the entry before it.
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop(p).locator('.look-doc h1', { hasText: 'Walk notes' }).waitFor()
    await p.goBack()
    await pop(p).waitFor({ state: 'detached' })
    // An entry from before the Workspace opened only from his click, marked by an agent's open: true.
    await p.evaluate((thread) => history.replaceState({ ...history.state, vocorumBoard: { thread, open: true, auto: true } }, ''), a.id)
    await p.reload()
    await p.locator('.message', { hasText: 'Notes attached.' }).waitFor()
    await p.waitForTimeout(800)
    expect(await pop(p).count()).toBe(0)
    expect(await hash(p)).toBe(`#/c/${a.id}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)("a computer: an entry another account left says nothing to his Workspace, which then names its file", async () => {
  const p = await f.page('desktop')
  try {
    await openThread(p, a, 'Notes attached.')
    // He keeps it open in this thread (the button), then goes Back: the entry before it, shut for him.
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop(p).locator('.look-doc h1', { hasText: 'Walk notes' }).waitFor()
    await p.goBack()
    await pop(p).waitFor({ state: 'detached' })
    const me = await p.evaluate((thread) => Object.keys(localStorage).find((k) => k.startsWith('board-open:') && k.endsWith(`:${thread}`))?.split(':')[1], a.id)
    expect(me).toBeTruthy()
    // That entry as another account left it (one signed in before him in this tab).
    await p.evaluate((thread) => history.replaceState({ ...history.state, vocorumBoard: { account: 'someone-else', thread, open: false } }, ''), a.id)
    await p.reload()
    // His own kept-open draws it, and what it shows is named in the address, as his.
    await pop(p).locator('.look-doc h1', { hasText: 'Walk notes' }).waitFor()
    await expect.poll(() => hash(p)).toBe(`#/c/${a.id}?w=notes.md@1`)
    expect(await p.evaluate(() => history.state?.vocorumBoard?.account)).toBe(me)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: the Workspace goes with its chat as the list comes, and nothing of it stays over the list', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    await openThread(p, a, 'Notes attached.')
    const at = `#/c/${a.id}?w=notes.md@1`
    await p.evaluate((h) => { location.hash = h }, at)
    const doc = pop(p).locator('.look-doc h1', { hasText: 'Walk notes' })
    await doc.waitFor()
    const list = p.locator('.sidebar.open'), toList = () => p.locator('.app > .chat .chat-header .menu').click()
    await toList()
    await list.waitFor()
    await pop(p).waitFor({ state: 'detached' })
    await p.reload()
    await p.locator('.message, .sidebar.open').first().waitFor()
    if (await list.count()) expect(await pop(p).count()).toBe(0)
    else { await doc.waitFor(); await toList(); await list.waitFor(); await pop(p).waitFor({ state: 'detached' }) }
    // Its row opens the chat alone, without a sheet that rises and goes.
    await p.evaluate(() => { const w = window as unknown as { seen: number }; w.seen = 0; new MutationObserver(() => { w.seen += document.querySelectorAll('.workspace-pop').length }).observe(document.body, { childList: true, subtree: true }) })
    await p.locator(`.sidebar [data-nav="${a.id}"]`).first().click()
    await list.waitFor({ state: 'detached' })
    await p.waitForTimeout(700)
    expect(await p.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0)
    // Back to the address that names it: there again, and it stays.
    await p.evaluate((h) => { location.hash = h }, at)
    await doc.waitFor()
    await p.waitForTimeout(700)
    expect(await pop(p).count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
