// Edit Channel, One conversation (R187): one long chat with the agent in the channel, in place of a thread for each
// message. Against the hub's own half; the computer's Kimaki is made up and keeps the choice.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, type Fold } from './fold-kit.ts'
import { folderKimaki } from './folder-kimaki.ts'
import { pairedDevice, rewriteState } from './helpers.ts'

let f: Fold, desk: Awaited<ReturnType<typeof folderKimaki>>
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  desk = await folderKimaki(f.hub, 'maple', '/srv/work', ['projects', 'projects-bind', 'projects-coordinator'])
  desk.modes.set(f.demo.kimaki.id, false)
}, 120_000)
afterAll(async () => { await desk?.stop(); await f?.stop() })

async function edit(size: 'desktop' | 'phone' = 'desktop', { offered = true, answer, status = 200 }: { offered?: boolean; answer?: object; status?: number } = {}) {
  const p = await f.page(size)
  const asked: string[] = []
  p.on('request', (r) => { if (r.url().endsWith('/coordinator')) asked.push(r.method()) })
  // A hub from before the switch does not say it.
  if (!offered) await rewriteState(p, (s) => ({ ...s, features: (s.features ?? []).filter((x: string) => x !== 'channel-coordinator') }))
  if (answer) await p.route('**/coordinator', (r) => r.fulfill({ status, json: answer }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') { await p.locator('.chat-header .chat-title').first().tap(); await p.getByRole('button', { name: 'More options' }).tap() }
  else await p.locator('.chat-header button[aria-label="More"]').first().click()
  await p.locator('.sheet-item', { hasText: 'Edit Channel' }).click()
  const page = p.locator('.settings-layer')
  await page.waitFor()
  const nav = page.getByRole('button', { name: 'Overview', exact: true })
  if (size === 'phone' && (await nav.isVisible().catch(() => false))) await nav.click()
  await page.getByText('Topic', { exact: true }).waitFor()
  return { p, page, asked, sw: page.getByRole('switch', { name: 'One conversation' }) }
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`turned on and off, and the computer keeps it: ${size}`, async () => {
  desk.modes.set(f.demo.kimaki.id, false)
  const { p, page, sw } = await edit(size)
  await sw.scrollIntoViewIfNeeded()
  expect(await sw.getAttribute('aria-checked')).toBe('false')
  await page.getByText('Messages here go to one long chat, not a new thread each.').waitFor()
  await still(p, `one-conversation-${size}`)
  if (behaviour) {
    await sw.click()
    await expect.poll(() => desk.modes.get(f.demo.kimaki.id)).toBe(true)
    await expect.poll(() => sw.getAttribute('aria-disabled')).toBeNull()
    expect(await sw.getAttribute('aria-checked')).toBe('true')
    await sw.click()
    await expect.poll(() => desk.modes.get(f.demo.kimaki.id)).toBe(false)
    // Room to press, and its words whole.
    expect(await page.locator('.settings-item', { has: p.getByRole('switch', { name: 'One conversation' }) }).evaluate((el) => {
      const words = el.querySelector('.settings-item-text')!, end = words.getBoundingClientRect().right, knob = el.querySelector('[role=switch]')!.getBoundingClientRect()
      return words.scrollWidth <= words.clientWidth && end <= knob.left && knob.right <= innerWidth
    })).toBe(true)
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('chosen on one device, the same page open on another says it too', async () => {
  desk.modes.set(f.demo.kimaki.id, false)
  const here = await edit(), there = await edit('phone')
  await there.sw.waitFor()
  expect(await there.sw.getAttribute('aria-checked')).toBe('false')
  await here.sw.click()
  await expect.poll(() => there.sw.getAttribute('aria-checked'), { timeout: 3000 }).toBe('true')
  desk.modes.set(f.demo.kimaki.id, false)
  for (const { p } of [here, there]) await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('what was asked before a press does not take the press back', async () => {
  desk.modes.set(f.demo.kimaki.id, false)
  const { p, sw } = await edit()
  await sw.waitFor()
  let answer = () => {}, answered = false
  await p.route('**/coordinator', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    const was = await r.fetch()
    await new Promise<void>((go) => { answer = go })
    await r.fulfill({ response: was })
    answered = true
  })
  // Another device of his changed something: the page asks anew, and is answered after his press.
  const asks = p.waitForRequest('**/coordinator'), other = await pairedDevice(f.hub, 'Pier desk')
  await other.json(`/client/channels/${f.demo.kimaki.id}/coordinator`, { method: 'PUT', json: { on: false } })
  await asks
  await sw.click()
  await expect.poll(() => desk.modes.get(f.demo.kimaki.id)).toBe(true)
  await expect.poll(() => sw.getAttribute('aria-disabled')).toBeNull()
  answer()
  await expect.poll(() => answered).toBe(true)
  await p.waitForTimeout(300)
  expect(await sw.getAttribute('aria-checked')).toBe('true')
  desk.modes.set(f.demo.kimaki.id, false)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a computer that went away meanwhile: the switch goes back and says why', async () => {
  const { p, page, sw } = await edit()
  await sw.waitFor()
  await p.route('**/coordinator', (r) => r.request().method() === 'PUT' ? r.fulfill({ status: 409, json: { error: 'maple is not connected' } }) : r.fallback())
  await sw.click()
  await page.getByText('maple is not connected').waitFor()
  expect(await sw.getAttribute('aria-checked')).toBe('false')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('off or too old: the row says which computer, and nothing can be pressed', async () => {
  for (const [state, words] of [['away', 'is off or not connected.'], ['old', 'to use this.']] as const) {
    const { p, page, sw } = await edit('desktop', { answer: { machine: 'maple', state, on: null } })
    await page.getByText(words).waitFor()
    expect(await sw.isDisabled()).toBe(true)
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('no agent there: no row; and a hub that does not offer it is not asked', async () => {
  const none = await edit('desktop', { answer: { machine: null } })
  await expect.poll(() => none.asked.length).toBeGreaterThan(0)
  await none.p.waitForTimeout(300)
  expect(await none.sw.count()).toBe(0)
  await none.p.context().close()
  const quiet = await edit('desktop', { offered: false })
  await quiet.p.waitForTimeout(500)
  expect([quiet.asked, await quiet.sw.count()]).toEqual([[], 0])
  await quiet.p.context().close()
}, 60_000)

test.skipIf(!behaviour)('no answer as it opens: the switch comes by itself once the hub is back; where he may not, it is not asked again', async () => {
  for (const [status, comes] of [[503, true], [403, false]] as const) {
    const { p, sw, asked } = await edit('desktop', { answer: { error: 'no' }, status })
    await expect.poll(() => asked.length).toBe(1)
    await p.waitForTimeout(300)
    expect(await sw.count()).toBe(0)
    await p.unroute('**/coordinator')
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    if (comes) await sw.waitFor()
    else {
      await p.waitForTimeout(500)
      expect(asked).toEqual(['GET'])
    }
    await p.context().close()
  }
}, 60_000)
