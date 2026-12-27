// The rows that come and go, and those of one screen alone: what waits for the agent, a chat with news, an earlier one of a mention
// that came again, the pins in the message box's own card, a message still on its way. Each gives its words, as a list's do
// (copy-lists.browser.test.ts).
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { copiedNow, emptied, menuOn } from './copy-kit.ts'
import { waitFor } from './helpers.ts'

let f: Fold, queue: string, quiet: string
const fromBot = (route: string, method: string, body: unknown) =>
  fetch(`${f.hub.localUrl}${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (const n of [4, 5]) await f.demo.website.send(`<@${f.owner}> Tide board: **${n} lamps** are dark.`)
  await (await f.demo.kimaki.send({ flags: 32768, components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: '**Mind the step,** it is wet.' }] }] } as never)).pin()
  queue = (await f.demo.kimaki.threads.create({ name: 'Import the archive' })).id
  quiet = (await f.demo.kimaki.threads.create({ name: 'Nothing here yet' })).id
  await (await f.demo.kimaki.threads.fetch(queue))!.send('Batch 1 is in.')
  await fromBot('/hub/hello', 'POST', { features: ['delivery'] })
  await waitFor(() => f.hub.sessions.summaryOf(queue)?.sendChoice === true)
  const from = { kind: 'agent', name: 'Relay (Bridge)' }, at = Date.now() - 100_000
  expect((await fromBot(`/hub/queues/${queue}`, 'PUT', { seq: 1, merge_auto: false, left: [], sleep: null, items: [
    { id: 'q-1', from, text: `Run the **import** for <@${f.owner}> again`, queuedAt: at },
    { id: 'q-2', from, text: 'Merged', queuedAt: at, parts: [{ id: 'p-1', from, text: 'First the lamps', queuedAt: at }, { id: 'p-2', from, text: 'Then the rope', queuedAt: at }] },
  ] })).status).toBe(200)
  await f.hub.search.flush()
  await f.hub.events.flush()
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

const open = async (touch: boolean, chat: string) => {
  const p = await f.page(touch ? 'phone' : 'desktop', {}, { touch, ios: touch, motion: 'reduced' })
  if (engine === 'chromium') await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await f.go(p, chat)
  return p
}
/** The menu of a row, and what its Copy Text gives. */
async function copies(p: Page, rows: Locator, on: string) {
  const row = rows.filter({ hasText: on }).first()
  await row.waitFor()
  await emptied(p)
  const menu = await menuOn(p, row, on)
  await p.getByRole('menuitem', { name: 'Copy Text', exact: true }).click()
  const words = await copiedNow(p)
  await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
  return { menu, words }
}

test.skipIf(!behaviour)('computer: a chat with news, and the earlier one of a mention that came again', async () => {
  const p = await open(false, `#/c/${quiet}`)
  try {
    await f.demo.website.send('The **ferry** is late.')
    await p.locator('.user-panel .inbox-button').first().click()
    await p.locator('.inbox-panel').getByRole('tab', { name: 'Unreads' }).click()
    expect(await copies(p, p.locator('.inbox-panel .cm-row'), 'ferry')).toEqual({ menu: ['Copy Text'], words: 'The **ferry** is late.' })
    await f.go(p, '#/inbox')
    const line = p.locator('.cm-row', { hasText: '5 lamps' })
    expect(await copies(p, line, 'lamps')).toEqual({ menu: ['Copy Text', 'Mark Unread', 'Jump', 'Dismiss'], words: '@owner Tide board: **5 lamps** are dark.' })
    await line.locator('.cm-main').click()
    expect(await copies(p, line.locator('.cm-repeats li'), '4 lamps')).toEqual({ menu: ['Copy Text', 'Mark Unread', 'Jump', 'Dismiss'], words: '@owner Tide board: **4 lamps** are dark.' })
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: the pins in the message box\'s own card', async () => {
  const p = await open(false, `#/c/${f.demo.kimaki.id}`)
  try {
    await p.locator('.composer textarea').first().fill('/pins')
    await p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: /\/pins/ }).first().click()
    expect(await copies(p, p.locator('.vcard-list li'), 'Mind the step')).toEqual({ menu: ['Copy Text'], words: '**Mind the step,** it is wet.' })
  } finally { await p.context().close() }
}, 60_000)

for (const touch of [true, false]) test.skipIf(!behaviour)(`${touch ? 'phone' : 'computer'}: what waits for the agent, and a message on its way`, async () => {
  const p = await open(touch, `#/c/${queue}`), press = (l: Locator) => (touch ? l.tap() : l.click())
  try {
    await press(p.locator('.send-strip .strip-count').first())
    const rows = p.locator('.wait-panel[data-open] .queue-row')
    const one = await copies(p, rows, 'import'), both = await copies(p, rows, 'as one')
    expect([one.words, both.words]).toEqual(['Run the **import** for @owner again', 'First the lamps\n\nThen the rope'])
    for (const { menu } of [one, both]) expect(menu[0]).toBe('Copy Text')
    await f.go(p, `#/c/${quiet}`)
    await p.route('**/client/channels/*/messages', (r) => (r.request().method() === 'POST' ? undefined : r.fallback()))
    const box = p.locator('.composer textarea').first()
    await box.fill('I bring the **rope**')
    await (touch ? p.getByRole('button', { name: 'Send', exact: true }).tap() : box.press('Enter'))
    expect(await copies(p, p.locator('.chat-history .message'), 'I bring')).toEqual({ menu: ['Copy Text'], words: 'I bring the **rope**' })
  } finally { await p.context().close() }
}, 60_000)
