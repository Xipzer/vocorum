// The small menus and cards on a slow and on a cut connection (R154): the outline of their rows, then what could
// not be read, with Retry in place. The model menus have it in new-thread-model and model-sheet-at-once.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  await (await f.demo.website.send('Release checklist')).pin()
}, 120_000)
afterAll(async () => { await f?.stop() })

async function held(p: Page, url: RegExp) {
  let way: 'hold' | 'cut' | 'free' = 'hold'
  const waiting: Route[] = []
  await p.route(url, (r) => (way === 'free' ? r.fallback() : way === 'cut' ? r.abort() : void waiting.push(r)))
  const settle = (to: 'cut' | 'free') => async () => {
    way = to
    for (const r of waiting.splice(0)) await (to === 'cut' ? r.abort() : r.fallback()).catch(() => {})
  }
  return { cut: settle('cut'), free: settle('free') }
}
const shot = async (p: Page, name: string) => { if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/${name}.png` }) }

for (const size of ['desktop', 'phone'] as const) {
  for (const [command, url, label, words] of [
    ['/pins', /\/client\/channels\/\d+\/pins/, 'Loading pinned messages', 'Release checklist'],
    ['/links', /\/client\/channels\/\d+\/links/, 'Loading linked sessions', 'No sessions are linked to this thread.'],
  ] as const) test.skipIf(!behaviour)(`${size}: ${command} waits with the outline of its rows, and says what it could not read, with Retry`, async () => {
    const p = await f.page(size, { theme: 'dark' })
    const line = await held(p, url)
    await f.go(p, `#/c/${command === '/links' ? f.demo.thread.id : f.demo.website.id}`)
    const box = p.locator('.composer textarea').first()
    await box.fill(command)
    await p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: new RegExp(command) }).first().click()
    const card = p.locator('.vcard')
    await card.getByRole('status', { name: label }).locator('.outline').first().waitFor()
    await shot(p, `${size}${command.replace('/', '-')}-slow`)
    await line.cut()
    await card.getByRole('alert').waitFor()
    await shot(p, `${size}${command.replace('/', '-')}-cut`)
    await line.free()
    await card.getByRole('button', { name: 'Retry' }).click()
    await card.getByText(words).waitFor()
    expect(await card.locator('.outlines, .error-note').count()).toBe(0)
    await p.context().close()
  }, 60_000)
}
