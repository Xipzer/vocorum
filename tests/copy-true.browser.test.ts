// "Copied" is said when the words are on the clipboard, and only then: also of words that the hub has yet to give, of a row that
// goes meanwhile, and of a second press before the first is done. A clipboard that takes nothing is said once.
import type { Page, Route } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { clipboard, emptied, fillWords, menuOn, openWords, type Filled } from './copy-kit.ts'

let f: Fold, s: Filled
beforeAll(async () => { if (behaviour) { f = await startFold(); s = await fillWords(f) } }, 180_000)
afterAll(async () => { if (f) await f.stop() })

const FILE = 'export const lamps = 3\nexport const rope = 40'
const copied = (p: Page) => p.getByRole('status').filter({ hasText: /^Copied$/ }), failed = (p: Page) => p.getByRole('alert').filter({ hasText: 'Could not copy. Try again.' })
const copy = async (p: Page, id: string) => {
  await menuOn(p, p.locator(`#m-${id} .message-body`))
  await p.getByRole('menuitem', { name: 'Copy Text', exact: true }).click()
  await expect.poll(() => p.getByRole('menuitem').count()).toBe(0)
}
/** From now on the hub's answers for a file wait until they are let go; this row has read its own already. */
async function held(p: Page, id: string) {
  const row = p.locator(`#m-${id}`)
  await row.scrollIntoViewIfNeeded()
  await row.getByText('lamps').waitFor()
  const waiting: Route[] = []
  await p.route('**/attachments/**', (route) => { waiting.push(route) })
  return { asked: () => waiting.length, go: async (how: (route: Route) => Promise<void> = (route) => route.continue()) => { for (const route of waiting.splice(0)) await how(route) } }
}

for (const screen of ['phone', 'computer'] as const) {
  test.skipIf(!behaviour)(`${screen}: words that come from the hub are copied when they are there, also of a row that is gone by then`, async () => {
    const p = await openWords(f, s, screen)
    try {
      const sent = await s.room.send({ files: [{ name: 'harbour.ts', attachment: Buffer.from(FILE) }] }), row = p.locator(`#m-${sent.id}`)
      const hub = await held(p, sent.id)
      await emptied(p)
      await copy(p, sent.id)
      await expect.poll(hub.asked).toBeGreaterThan(0)
      await sent.delete()
      await row.waitFor({ state: 'detached' })
      expect(await copied(p).count()).toBe(0)
      await hub.go()
      await copied(p).waitFor()
      expect((await clipboard(p)).text).toBe(FILE)
      expect(await failed(p).count()).toBe(0)
    } finally { await p.context().close() }
  }, 90_000)

  test.skipIf(!behaviour)(`${screen}: words that do not come are said once, and what was there stays`, async () => {
    const p = await openWords(f, s, screen)
    try {
      const hub = await held(p, s.ids['text file']!)
      await emptied(p)
      await copy(p, s.ids['text file']!)
      await expect.poll(hub.asked).toBeGreaterThan(0)
      await hub.go((route) => route.fulfill({ status: 404, body: '' }))
      await failed(p).waitFor()
      expect(await failed(p).count()).toBe(1)
      expect(await copied(p).count()).toBe(0)
      expect((await clipboard(p)).text).toBe('nothing copied')
    } finally { await p.context().close() }
  }, 90_000)
}

test.skipIf(!behaviour)('what was copied last is what is there, though the words of the press before it come later', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    const hub = await held(p, s.ids['text file']!)
    await copy(p, s.ids['text file']!)
    await expect.poll(hub.asked).toBeGreaterThan(0)
    await copy(p, s.ids['callout']!)
    await copied(p).waitFor()
    await hub.go()
    await p.waitForTimeout(500)
    expect((await clipboard(p)).text).toBe('**Before it goes out:** the third lamp is dark.\n- **Rope:** too short.')
    expect(await copied(p).count()).toBe(1)
    expect(await failed(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a clipboard that refuses is said once, for words that are there, for those that come, and for a selection', async () => {
  const p = await openWords(f, s, 'computer')
  try {
    await p.evaluate(() => {
      const no = async () => { throw new DOMException('Denied', 'NotAllowedError') }
      Object.assign(navigator.clipboard, { writeText: no, write: no })
    })
    for (const kind of ['callout', 'text file']) {
      await copy(p, s.ids[kind]!)
      await failed(p).waitFor()
      expect(await failed(p).count()).toBe(1)
      expect(await copied(p).count()).toBe(0)
      await failed(p).waitFor({ state: 'detached', timeout: 20_000 })
    }
  } finally { await p.context().close() }
}, 90_000)
