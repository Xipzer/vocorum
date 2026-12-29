// Hours without a connection, with the app closed and opened in them: what he wrote and pressed stands as he left it, with the
// time he wrote it at, and what this device had is still there to be read and heard. Both engines (FOLD_ENGINE=webkit).
import { execFileSync } from 'node:child_process'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, type TestDevice } from './helpers.ts'
import { hubGap } from './hub-gap.ts'
import { pdf } from './pdf-kit.ts'

let f: Fold, owner: TestDevice
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  owner = await pairedDevice(f.hub, 'other')
}, 120_000)
afterAll(async () => { await f?.stop() })

/** A phone whose clock is the test's, and `lose` its line, `back` it. `kept`: the device has the open chat for the next start. */
async function phone(channel: string) {
  const p = await f.page('phone', {}, { touch: true })
  await p.clock.install()
  let away = false
  const offline = { status: 502, headers: { 'x-vocorum-app': 'no-connection', 'x-vocorum-why': 'offline' }, json: { error: "Can't reach the hub." } }
  await p.route('**/attachments/**', (r) => (away ? r.fulfill(offline) : r.fallback()))
  const gap = await hubGap(f, p, false, { answer: (r) => (away ? r.fulfill(offline) : r.fallback()) })
  await f.go(p, `#/c/${channel}`)
  await p.locator('.app > .chat .message').last().waitFor()
  return {
    p,
    lose: async () => { away = true; await gap.away() },
    back: async () => { away = false; await gap.back() },
    kept: (words: string) => expect.poll(async () => { await p.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await p.clock.runFor(1000); return (await has(p, 'vocorum-start', 'start', '"last"')) && has(p, 'vocorum-messages', 'pages', words) }, { timeout: 20_000 }).toBe(true),
    reopen: async () => { await p.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await p.reload(); await p.locator('.app > .chat .message').last().waitFor() },
  }
}
/** Whether what the device keeps there has these words in it. */
const has = (p: Page, name: string, store: string, words: string) => p.evaluate(([name, store, words]) => new Promise<boolean>((done) => {
  const open = indexedDB.open(name)
  open.onerror = () => done(false)
  open.onsuccess = () => {
    if (!open.result.objectStoreNames.contains(store)) { open.result.close(); return done(false) }
    const of = open.result.transaction(store).objectStore(store), keys = of.getAllKeys(), all = of.getAll()
    all.onsuccess = () => { open.result.close(); done(JSON.stringify([keys.result, all.result]).includes(words)) }
  }
}), [name, store, words] as const)

test.skipIf(!behaviour)('a message that waits says when it was written, also after the app was opened again', async () => {
  const channel = f.demo.thread.id
  const { p, lose, kept, reopen } = await phone(channel)
  try {
    await kept('The reducer skipped turns with')
    await lose()
    const box = p.getByRole('textbox', { name: /Message/ }).first()
    await box.fill('Hold the third')
    await p.getByRole('button', { name: 'Send', exact: true }).first().click()
    const row = p.locator('.message', { hasText: 'Hold the third' }), says = () => row.innerText().then((t) => t.match(/\d\d:\d\d/)?.[0])
    await expect.poll(says).toMatch(/:/)
    const wrote = await says()
    await p.clock.fastForward('03:00:00')
    await reopen()
    await row.waitFor()
    expect(await says()).toBe(wrote)
  } finally { await p.context().close() }
}, 60_000)
