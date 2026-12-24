// The dot on the Workspace button is lit only for what the Workspace shows when he opens it, and goes out once he has
// seen it (R210: it stood over an empty Workspace, for a question that was in the chat).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ButtonStyle, ComponentType, type ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const hub = async (thread: string, path: string, method: string, body?: string, headers: Record<string, string> = {}) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${thread}/items/${path}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, ...headers }, body })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}
const doc = (thread: string, id: string, title: string, show = false) =>
  hub(thread, id, 'PUT', `# ${title}\n\nAll of it.`, { 'content-type': 'text/markdown', 'x-ws-kind': 'doc', 'x-ws-title': encodeURIComponent(title), ...(show && { 'x-ws-show': '1' }) })
const form = (thread: string, id: string, title: string) =>
  hub(thread, id, 'PUT', JSON.stringify({ title, sections: [{ title: 'Needs you', items: [{ id: 'one', title: 'Question one', choices: [{ label: 'Yes' }, { label: 'No' }] }] }] }), { 'content-type': 'application/json', 'x-ws-kind': 'briefing' })
/** The files of an item are gone, and the item is still named. */
const lose = async (thread: string, id: string) => {
  for (const row of (await f.hub.store.db.execute({ sql: 'SELECT attachment FROM workspace_versions WHERE thread = ? AND id = ?', args: [thread, id] })).rows)
    await f.hub.store.db.execute({ sql: 'DELETE FROM attachments WHERE id = ?', args: [String(row['attachment'])] })
}

beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

async function made(name: string): Promise<ThreadChannel> {
  const thread = await f.demo.kimaki.threads.create({ name })
  await thread.send('Measured it.')
  await waitFor(() => f.hub.sessions.summaryOf(thread.id)?.machine)
  return thread
}
async function open(thread: string, size: 'desktop' | 'phone' | { width: number; height: number } = 'desktop') {
  const p = await f.page(size, {}, size === 'desktop' ? {} : { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  await f.go(p, `#/c/${thread}`)
  await p.locator('.message').last().waitFor()
  await button(p).waitFor()
  return p
}
const button = (p: Page) => p.locator('.chat-header button[aria-label^="Workspace"]:visible')
const pop = (p: Page) => p.locator('.workspace-pop')
const lit = async (p: Page) => (await button(p).getAttribute('class'))!.includes('with-dot')
const stays = async (p: Page, on: boolean) => { await p.waitForTimeout(900); expect(await lit(p)).toBe(on) }

for (const size of ['desktop', 'phone', { width: 1024, height: 768 }] as const) test.skipIf(!behaviour)(`${typeof size === 'string' ? size : 'iPad'}: a question and a mention in the chat light nothing over an empty Workspace`, async () => {
  const thread = await made('What we exposed')
  await thread.send({ content: `<@${f.hub.options.config.ownerUserId}> may I go on?`, components: [{ type: ComponentType.ActionRow, components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, label: 'Go on', customId: 'go' }] }] })
  const p = await open(thread.id, size)
  await p.getByRole('button', { name: 'Go on' }).waitFor()
  await stays(p, false)
  await button(p).click()
  await pop(p).locator('.wsp-empty').waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('asked to look: lit, the Workspace opens at that one and not at the newest, and the dot is out', async () => {
  const thread = await made('Two papers')
  const p = await open(thread.id)
  await stays(p, false)
  await doc(thread.id, 'plan', 'The plan', true)
  await expect.poll(() => lit(p)).toBe(true)
  await doc(thread.id, 'notes', 'The notes')
  await stays(p, true)
  await button(p).click()
  await pop(p).locator('.look-doc h1', { hasText: 'The plan' }).waitFor()
  await expect.poll(() => lit(p)).toBe(false)
  await p.reload()
  await button(p).waitFor()
  await stays(p, false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('closed after the agent asked, or its file gone: nothing is lit, at once and after a reload', async () => {
  const thread = await made('Closed again')
  const p = await open(thread.id)
  await doc(thread.id, 'plan', 'The plan', true)
  await expect.poll(() => lit(p)).toBe(true)
  await hub(thread.id, 'plan', 'DELETE')
  await expect.poll(() => lit(p)).toBe(false)
  await doc(thread.id, 'sketch', 'The sketch', true)
  await expect.poll(() => lit(p)).toBe(true)
  await lose(thread.id, 'sketch')
  await p.reload()
  await button(p).waitFor()
  await p.locator('.ws-card').last().waitFor()
  await stays(p, false)
  await button(p).click()
  await pop(p).locator('.wsp-empty').waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a form not sent: lit also once he has looked, out when it is closed or its page is gone', async () => {
  const thread = await made('A form')
  await form(thread.id, 'ask', 'The gate')
  await doc(thread.id, 'notes', 'The notes')
  const p = await open(thread.id)
  await expect.poll(() => lit(p)).toBe(true)
  await button(p).click()
  await expect.poll(() => p.evaluate(() => location.hash)).toContain('w=ask')
  await pop(p).getByRole('button', { name: 'Close', exact: true }).click()
  await stays(p, true)
  await hub(thread.id, 'ask/form', 'POST', JSON.stringify({ state: 'closed' }), { 'content-type': 'application/json' })
  await expect.poll(() => lit(p)).toBe(false)
  await form(thread.id, 'more', 'The posts')
  await expect.poll(() => lit(p)).toBe(true)
  await lose(thread.id, 'more')
  await p.reload()
  await button(p).waitFor()
  await expect.poll(() => lit(p)).toBe(false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('looked at on the phone: the dot goes out on the computer too', async () => {
  const thread = await made('Both screens')
  const p = await open(thread.id), phone = await open(thread.id, 'phone')
  await doc(thread.id, 'plan', 'The plan', true)
  await expect.poll(() => lit(p)).toBe(true)
  await expect.poll(() => lit(phone)).toBe(true)
  await button(phone).click()
  await pop(phone).locator('.look-doc h1', { hasText: 'The plan' }).waitFor()
  await expect.poll(() => lit(p)).toBe(false)
  await phone.context().close()
  await p.context().close()
}, 60_000)
