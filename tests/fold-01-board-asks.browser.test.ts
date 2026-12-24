// Row 1 of the fold defaults: an agent's board published with `open: true` marks the thread's
// Workspace button instead of opening the Workspace. Since the Workspace became a popover it opens
// only from his click: the old "Open it" choice in Settings opens nothing either. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message, ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState } from './helpers.ts'
import { snowflake } from '../src/config.ts'

let f: Fold
let carrier: Message
let work: ThreadChannel
const fence = (kind: string, value: unknown) => '```board:' + kind + '\n' + JSON.stringify(value) + '\n```'
const board = (v: number, open: boolean) => ({
  name: 'board.panel.md',
  attachment: Buffer.from(`---\npanel: board\ntitle: Footer fix\nv: ${v}\n${open ? 'open: true\n' : ''}---\n## Now\n${fence('step', { id: 'now', label: v > 1 ? 'Ready for your review' : 'Reading the reducer' })}\n\n## Facts\nShort turns lost their footer.\n`),
})

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Review the footer fix' })
  for (let i = 1; i <= 14; i++) await work.send(`Checked case ${i} of the footer: it shows after a short turn as it should.`)
  carrier = await work.send({ content: 'Board updated', files: [board(1, false)] })
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const thread = () => `#/c/${work.id}`
const region = (p: Page) => p.getByRole('complementary', { name: 'Workspace' })
const button = (p: Page) => p.locator('.chat-header .chat-actions button[aria-label^="Workspace"]:visible')
let version = 1
async function ask(p: Page) {
  version++
  await carrier.edit({ content: 'Board updated', attachments: [], files: [board(version, true)] })
  await f.hub.events.flush()
  await p.waitForTimeout(800)
}
const chatWidth = (p: Page) => p.locator('.app > .chat').evaluate((el) => el.getBoundingClientRect().width)

test.skipIf(!behaviour)('a board the agent asks to show marks the Workspace button and opens nothing; opening it clears the mark', async () => {
  const p = await f.page()
  await f.go(p, thread())
  await p.locator('.composer textarea').focus()
  const width = await chatWidth(p)
  expect(await button(p).getAttribute('class')).not.toContain('with-dot')
  await ask(p)
  expect(await region(p).count()).toBe(0)
  expect(await chatWidth(p)).toBe(width)
  await expect.poll(() => button(p).getAttribute('class')).toContain('with-dot')
  expect(await button(p).getAttribute('aria-label')).toBe('Workspace: the agent asks you to look')
  expect(await p.evaluate(() => document.activeElement?.matches('.composer textarea'))).toBe(true)
  await button(p).click()
  await region(p).getByText('Ready for your review').waitFor()
  await region(p).getByRole('button', { name: 'Close', exact: true }).click()
  await region(p).waitFor({ state: 'detached' })
  expect(await button(p).getAttribute('class')).not.toContain('with-dot')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('the old "Open it" choice opens nothing: the request marks the button', async () => {
  const p = await f.page('desktop', { boardAsks: 'open' })
  await f.go(p, thread())
  await p.locator('.composer textarea').focus()
  await ask(p)
  await expect.poll(() => button(p).getAttribute('class')).toContain('with-dot')
  expect(await region(p).count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const change of ['me', 'device'] as const) test.skipIf(!behaviour)(`Workspace mark: a previous ${change === 'me' ? 'account' : 'device'} leaves no live request`, async () => {
  const p = await f.page('desktop', { theme: change === 'me' ? 'vocorum' : 'dark' })
  if (engine === 'webkit') await pairedEvents(f, p)
  const next = snowflake()
  let replaced = false
  try {
    await rewriteState(p, s => {
      if (replaced) s[change].id = next
      return s
    })
    await f.go(p, thread())
    await button(p).waitFor()
    const mark = () => button(p).getAttribute('aria-label')
    await ask(p)
    await expect.poll(mark).toBe('Workspace: the agent asks you to look')
    replaced = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: work.guildId })
    await expect.poll(() => new URL(p.url()).hash.startsWith(thread())).toBe(false)
    await p.evaluate(hash => { location.hash = hash }, thread())
    await p.locator('.message', { hasText: 'Checked case 14 of' }).waitFor()
    expect(await mark()).toBe('Workspace')
    expect(await region(p).count()).toBe(0)
    await ask(p)
    await expect.poll(mark).toBe('Workspace: the agent asks you to look')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!stills)('stills: the agent asks to show its board while he reads the chat', async () => {
  const p = await f.page()
  await f.go(p, thread())
  await p.locator('.composer textarea').focus()
  const anchor = p.locator('.message', { hasText: 'Checked case 3 of' })
  await still(p, '01-reading', anchor)
  await ask(p)
  await still(p, '01-asked', anchor)
  await p.context().close()
}, 60_000)
