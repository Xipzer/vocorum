// On a phone a side panel (Search, Pinned messages, Members) is a page over the chat, so Back
// closes it before it changes the channel: the browser's Back, and the iOS edge swipe that is the
// same Back in the app. Closed by its own back arrow, it takes its Back step with it, so the next
// Back goes to the previous channel at once. On a computer a side panel stays beside the chats
// and Back changes the channel under it, as before.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const opener = (p: Page, label: string) => p.locator('.chat-header').getByRole('button', { name: label, exact: true }).filter({ visible: true }).first()

// Search and the Inbox are panels of their own; Pins and Members are tabs of the channel's page,
// which is a sheet over the chat (a layer Back already closes), and are held to the same rule.
const panels = [
  ['Search', '.search-panel', (p: Page) => opener(p, 'Search messages').tap()],
  // The Inbox opens from the list; with no channel behind it, the list's arrow opens the list.
  ['Inbox', '.inbox-panel', async (p: Page) => { await opener(p, 'Channels').tap(); await p.locator('.sidebar.open .user-panel').waitFor(); await p.locator('.user-panel .inbox-button').tap() }],
  ['Pins', '.panel-sheet', async (p: Page) => { await p.locator('.chat-header .chat-title').first().tap(); await p.locator('.panel-sheet').getByRole('tab', { name: 'Pins' }).tap() }],
  ['Members', '.panel-sheet', async (p: Page) => { await p.locator('.chat-header .chat-title').first().tap(); await p.locator('.panel-sheet').getByRole('tab', { name: 'Members' }).tap() }],
] as const
const at = (p: Page) => new URL(p.url()).hash

const layers = (p: Page) => p.evaluate(() => JSON.stringify(history.state?.layers ?? []))
// A channel behind this one, unless the panel is reached from the list (a phone's list arrow
// goes back to the channel behind when there is one).
async function start(p: Page, behind: boolean) {
  if (engine === 'webkit') await pairedEvents(f, p)
  const origin = `#/c/${f.demo.kimaki.id}`
  if (behind) {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(h => { location.hash = h }, origin)
    await p.waitForFunction(h => location.hash === h, origin)
  } else await f.go(p, origin)
  await p.locator('.chat-header').waitFor()
  await p.waitForTimeout(400)
  return origin
}

for (const [name, panel, show] of panels) {
  test.skipIf(!ready)(`phone, ${name}: Back closes the panel and keeps the channel; the next Back changes it`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      const behind = name !== 'Inbox'
      const origin = await start(p, behind)
      await show(p)
      const open = p.locator(panel)
      await open.waitFor()
      await p.goBack()
      await open.waitFor({ state: 'detached' })
      expect(at(p)).toBe(origin)
      if (behind) {
        await p.goBack()
        await expect.poll(() => at(p)).toBe(`#/c/${f.demo.website.id}`)
      }
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!ready)(`phone, ${name}: its back arrow takes its Back step with it`, async () => {
    const p = await f.page('phone', {}, { touch: true, ios: true })
    try {
      const behind = name !== 'Inbox'
      const origin = await start(p, behind)
      const before = await layers(p)
      await show(p)
      const open = p.locator(panel)
      await open.waitFor()
      await open.locator('.panel-back').first().tap()
      await open.waitFor({ state: 'detached' })
      await p.waitForTimeout(300)
      expect(at(p)).toBe(origin)
      // Its Back step went with it: nothing of it is left for Back to step over.
      if (behind) expect(await layers(p)).toBe(before)
      if (behind) {
        await p.goBack()
        await expect.poll(() => at(p)).toBe(`#/c/${f.demo.website.id}`)
        expect(await open.count()).toBe(0)
      }
    } finally { await p.context().close() }
  }, 40_000)
}

test.skipIf(!ready)('a computer: Back changes the channel under an open Search, as before', async () => {
  const p = await f.page('desktop')
  try {
    await start(p, true)
    await p.keyboard.press('Control+Shift+F')
    await p.locator('.search-panel').waitFor()
    await p.goBack()
    await expect.poll(() => at(p)).toBe(`#/c/${f.demo.website.id}`)
    expect(await p.locator('.search-panel').count()).toBe(1)
  } finally { await p.context().close() }
}, 40_000)
