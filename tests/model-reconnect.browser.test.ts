// His quick Model menu over a connection that drops and comes back (seen on a copy of a real hub): it stood open, but
// every pick was refused with "The thread changed", and one whose list was still on its way said "The catalogue
// changed" until he pressed Retry. What was read stands, and what was on its way is read again by itself.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'
import { kimakiModel, seedThreads, type ModelCall } from './kimaki-model-bot.ts'

let f: Fold, calls: ModelCall[], ids: string[]
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  calls = await kimakiModel(f.demo)
  ids = (await seedThreads(f.demo, ['Picked after, phone', 'Picked after, computer', 'Read after', 'Level after', 'Working, picked after', 'Working, dialog'].map((name) => ({ name, model: 'anthropic/claude-opus-5-5', level: 'high' })))).map((t) => t.id)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const sheet = (p: Page) => p.locator('.sheet-layer .sheet').last()
const chip = (p: Page) => p.getByRole('button', { name: /^Change model/ }).filter({ visible: true }).last()
async function gap(p: Page, hub: Awaited<ReturnType<typeof hubGap>>) {
  await hub.away()
  await p.locator('.offline-notice').waitFor()
  const read = p.waitForResponse((r) => new URL(r.url()).pathname === '/client/state')
  await hub.back()
  await read
  await p.locator('.offline-notice').waitFor({ state: 'detached' })
  await p.waitForTimeout(400)
}

for (const phone of [true, false]) test.skipIf(!behaviour)(`${phone ? 'phone' : 'computer'}: a model picked from a menu that outlasted a lost connection is set`, async () => {
  const id = ids[phone ? 0 : 1]!, p = await f.page(phone ? 'phone' : 'desktop', {}, phone ? { touch: true } : {})
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${id}`)
    await (phone ? chip(p).tap() : chip(p).click())
    const maker = sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true })
    await maker.waitFor()
    await gap(p, hub)
    await (phone ? maker.tap() : maker.click())
    const model = p.getByRole('menuitemradio', { name: 'Claude Fable 5.2' })
    await model.waitFor()
    await gap(p, hub)
    await (phone ? model.tap() : model.click())
    await expect.poll(() => calls.filter((c) => c.channelId === id).at(-1)?.model).toBe('anthropic/claude-fable-5-2')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a list on its way as the connection went keeps its outlines, and comes by itself after', async () => {
  const p = await f.page('phone', {}, { touch: true })
  try {
    const hub = await hubGap(f, p)
    let hold = true
    await p.route('**/client/autocomplete', async (r) => { if (!hold) await r.fallback() })
    await f.go(p, `#/c/${ids[2]!}`)
    await chip(p).tap()
    await sheet(p).locator('.outlines').waitFor()
    await hub.away()
    const note = sheet(p).locator('.not-loaded')
    // That the hub is away is the notice's to say, once.
    await p.locator('.offline-notice').waitFor()
    expect([await sheet(p).locator('.outlines').count(), await note.count()], 'its outlines, its errors').toEqual([1, 0])
    hold = false
    await hub.back()
    await sheet(p).getByRole('menuitem', { name: 'Anthropic', exact: true }).waitFor()
    expect(await note.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// The start of a run is not known from a lost connection until the list of sessions is read again.
for (const [n, what] of [[4, 'a model picked before its run is known again is set'], [5, 'the dialog with every model stays open']] as const) test.skipIf(!behaviour)(`a working agent: ${what}`, async () => {
  const id = ids[n]!, p = await f.page('desktop'), start = Date.now() - 600_000
  try {
    let hold = false
    await p.route('**/client/overview*', async (r) => {
      if (hold) return
      const body = await (await r.fetch()).json() as { sessions: Array<Record<string, unknown>> }
      const sessions = body.sessions.map((s) => (s['id'] === id ? { ...s, activity: undefined, state: 'busy', since: new Date().toISOString(), runStartedAt: start } : s))
      await r.fulfill({ json: { ...body, sessions } })
    })
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${id}`)
    await chip(p).click()
    await sheet(p).getByRole('menuitem', { name: n === 4 ? 'Anthropic' : 'Browse Models', exact: true }).click()
    const model = n === 4 ? p.getByRole('menuitemradio', { name: 'Claude Fable 5.2' }) : p.locator('.bulk-model-row', { hasText: 'Claude Fable 5.2' })
    await model.waitFor()
    hold = n === 4
    await gap(p, hub)
    await model.click()
    if (n === 5) await p.locator('.bulk-model').getByRole('button', { name: 'Change', exact: true }).click()
    await expect.poll(() => calls.filter((c) => c.channelId === id).at(-1)?.model).toBe('anthropic/claude-fable-5-2')
  } finally { await p.context().close() }
}, 60_000)
