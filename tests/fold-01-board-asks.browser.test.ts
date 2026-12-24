// Row 1 of the fold defaults: a document an agent asks to show (`show: true`) marks the thread's
// Workspace button instead of opening the Workspace. Since the Workspace became a popover it opens
// only from his click: the old "Open it" choice in Settings opens nothing either. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState } from './helpers.ts'
import { snowflake } from '../src/config.ts'

let f: Fold
let work: ThreadChannel
let quiet: ThreadChannel
const publish = async (text: string, show: boolean, to = work.id) => {
  const res = await fetch(`${f.hub.localUrl}/hub/workspace/${to}/items/notes`, { method: 'PUT', body: text,
    headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': 'Footer%20fix', ...(show && { 'x-ws-show': '1' }) } })
  expect(res.status).toBe(200)
}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Review the footer fix' })
  for (let i = 1; i <= 14; i++) await work.send(`Checked case ${i} of the footer: it shows after a short turn as it should.`)
  await publish('Reading the reducer.', false)
  // Never asked in by a card.
  quiet = await f.demo.kimaki.threads.create({ name: 'Nothing published here' })
  await quiet.send('Checked case 14 of the footer.')
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const thread = () => `#/c/${work.id}`
const region = (p: Page) => p.getByRole('complementary', { name: 'Workspace' })
const button = (p: Page) => p.locator('.chat-header .chat-actions button[aria-label^="Workspace"]:visible')
async function ask(p: Page) {
  await publish('Ready for your review.', true)
  await f.hub.events.flush()
  await p.waitForTimeout(800)
}
const chatWidth = (p: Page) => p.locator('.app > .chat').evaluate((el) => el.getBoundingClientRect().width)

test.skipIf(!behaviour)('a document the agent asks to show marks the Workspace button and opens nothing; opening it clears the mark', async () => {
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
  // The request as it arrives, for a document he has looked at: its card in the chat marks the button until then.
  const live = () => f.hub.events.send('WORKSPACE_ITEM', { thread_id: quiet.id, id: 'notes', kind: 'doc', title: 'Footer fix', v: 1, show: true }, { channelId: quiet.id, history: true })
  try {
    await rewriteState(p, s => {
      if (replaced) s[change].id = next
      return s
    })
    await f.go(p, `#/c/${quiet.id}`)
    await button(p).waitFor()
    await publish('Ready for your review.', false, quiet.id)
    expect(await p.evaluate(async (path) => (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"v":1}' })).ok, `/client/threads/${quiet.id}/workspace/notes/seen`)).toBe(true)
    const mark = () => button(p).getAttribute('aria-label')
    live()
    await expect.poll(mark).toBe('Workspace: the agent asks you to look')
    replaced = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: work.guildId })
    await expect.poll(() => new URL(p.url()).hash.startsWith(`#/c/${quiet.id}`)).toBe(false)
    await p.evaluate(hash => { location.hash = hash }, `#/c/${quiet.id}`)
    await p.locator('.message', { hasText: 'Checked case 14 of' }).waitFor()
    expect(await mark()).toBe('Workspace')
    expect(await region(p).count()).toBe(0)
    live()
    await expect.poll(mark).toBe('Workspace: the agent asks you to look')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!stills)('stills: the agent asks to show its document while he reads the chat', async () => {
  const p = await f.page()
  await f.go(p, thread())
  await p.locator('.composer textarea').focus()
  const anchor = p.locator('.message', { hasText: 'Checked case 3 of' })
  await still(p, '01-reading', anchor)
  await ask(p)
  await still(p, '01-asked', anchor)
  await p.context().close()
}, 60_000)
