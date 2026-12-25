// A brand-new hub: one server, one friend, no agent. What only an agent fills is not offered or says how to get one, and
// nothing there says what is not so (a message that would start a thread, a search he never typed).
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, signedContext, startEmptyFold } from './fold-kit.ts'
import { memberDevice, vocorumLook } from './helpers.ts'

let f: Awaited<ReturnType<typeof startEmptyFold>>, friend: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startEmptyFold()
  friend = (await memberDevice(f.hub, 'sam')).device.cookie!
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

const general = async (p: Page) => {
  await p.goto(f.origin)
  await p.locator('.chat-header').first().waitFor({ state: 'attached' })
}
const empty = (p: Page) => p.locator('.side-panel .empty')
const rows = (p: Page) => p.locator('.sheet').getByRole('menuitem').allInnerTexts()

test.skipIf(!behaviour)('computer, its owner: no agent to list, link or feed; Agents and Machines say how to get one', async () => {
  const p = await f.page('desktop')
  try {
    await general(p)
    const header = p.locator('.chat-header')
    await header.getByRole('button', { name: 'Members' }).waitFor()
    await header.getByRole('button', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
    expect(await p.getByRole('menuitem', { name: /^Linked sessions/ }).count()).toBe(0)
    await p.keyboard.press('Escape')
    for (const [name, tab, title] of [['Agents', 'Failed', 'No agents yet'], ['Machines', 'Logs', 'No machines yet']] as const) {
      await p.getByRole('button', { name, exact: true }).click()
      await p.getByRole('tab', { name: tab }).click()
      await expect.poll(() => empty(p).locator('b').innerText()).toBe(title)
      expect(await empty(p).locator('span').last().innerText()).toMatch(/^Open Vocorum on .+ to connect it\.$/)
      await p.keyboard.press('Escape')
    }
    // The hub's own computer has services with no agent on it.
    await p.getByRole('button', { name: 'Machines', exact: true }).click()
    await p.getByRole('tab', { name: 'Services' }).click()
    await expect.poll(() => p.locator('.side-panel').innerText()).not.toMatch(/No machines yet/)
    // What the owner uses of the app can be counted with no agent too: its page keeps its way in.
    await p.getByRole('tab', { name: 'Usage' }).click()
    await p.getByRole('button', { name: 'Usage page' }).click()
    await p.getByRole('tab', { name: 'Activity' }).click()
    await p.getByText('Counting is off. Nothing is stored.').waitFor()
    await general(p)
    await header.getByRole('button', { name: 'Threads', exact: true }).click()
    await p.getByText('Threads in this channel show here.').waitFor()
    await p.keyboard.press('Escape')
    await header.getByRole('button', { name: 'More', exact: true }).click()
    await p.locator('.sheet').waitFor()
    expect((await rows(p)).join('|')).not.toMatch(/output feed/)
    await p.keyboard.press('Escape')
    await p.locator('.sidebar .channel').first().click({ button: 'right' })
    await p.locator('.sheet').waitFor()
    expect((await rows(p)).join('|')).not.toMatch(/output feed/)
    await p.locator('.sheet').getByRole('menuitem', { name: 'Edit Channel' }).click()
    const settings = p.locator('.settings-layer')
    await settings.getByText('Shown in the channel header.', { exact: true }).waitFor()
    expect(await settings.getByRole('button', { name: 'Output view' }).count()).toBe(0)
    expect(await settings.getByText('Sessions', { exact: true }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: Search says there is nothing, not that his words are wrong', async () => {
  const p = await f.page('desktop')
  try {
    await general(p)
    await p.getByRole('button', { name: /^Search messages/ }).click()
    await expect.poll(() => empty(p).innerText()).toBe('No recent searches')
    for (const [tab, title] of [['Media', 'No media'], ['Pins', 'No pinned messages'], ['Links', 'No links'], ['Files', 'No files']] as const) {
      await p.getByRole('tab', { name: tab }).or(p.locator('.side-panel').getByRole('button', { name: tab, exact: true })).first().click()
      await expect.poll(() => empty(p).locator('b').innerText()).toBe(title)
    }
    await p.keyboard.press('Control+a')
    await p.locator('.side-panel input').first().fill('lantern')
    await expect.poll(() => empty(p).locator('b').innerText()).toBe('No results')
  } finally { await p.context().close() }
}, 60_000)

const sam = async (size: { width: number; height: number }, touch: boolean) => {
  const login = 'sam@example.test'
  const context = await f.browser.newContext({ viewport: size, isMobile: touch, hasTouch: touch, serviceWorkers: 'block', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': login } })
  await signedContext(context, friend, f.origin, login)
  await vocorumLook(context)
  return context.newPage()
}

test.skipIf(!behaviour)('phone, a friend: who can connect an agent is said', async () => {
  const p = await sam({ width: 390, height: 844 }, true)
  try {
    await general(p)
    await p.getByRole('button', { name: 'Agents', exact: true }).tap()
    await expect.poll(() => empty(p).innerText()).toMatch(/^\s*No agents yet\s+The owner of this hub can connect one\.\s*$/)
  } finally { await p.context().close() }
}, 60_000)

// Services, logs and accounts are read by the owner alone: a friend had outlines there that never became anything.
test.skipIf(!behaviour)('computer, a friend: only what he may use is offered', async () => {
  const p = await sam({ width: 1440, height: 900 }, false)
  try {
    await general(p)
    await p.getByRole('button', { name: 'Machines', exact: true }).click()
    await expect.poll(() => empty(p).locator('b').innerText()).toBe('No machines yet')
    expect(await p.locator('.side-panel').getByRole('tab').count()).toBe(0)
    await p.keyboard.press('Escape')
    await p.locator('.sidebar .channel').first().click({ button: 'right' })
    await p.locator('.sheet').waitFor()
    expect((await rows(p)).join('|')).not.toMatch(/Edit Channel/)
    await p.keyboard.press('Escape')
    await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).click()
    await p.locator('.sheet').waitFor()
    expect((await rows(p)).join('|')).not.toMatch(/Edit Channel/)
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Direct messages', exact: true }).click()
    // With none at all there is nobody on the left to pick: it is said once, in the chat's place.
    const none = p.locator('.dm-empty')
    await expect.poll(() => none.allInnerTexts()).toEqual([expect.stringMatching(/^\s*No direct messages yet\s+Talk to one person, away from the channels\.\s*New message$/)])
    expect(await p.locator('.no-channel .dm-empty').count()).toBe(1)
    expect(await p.getByText('No conversation open').count()).toBe(0)
    await none.getByRole('button', { name: 'New message' }).click()
    await p.locator('.sheet').getByRole('menuitem', { name: /owner/ }).waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: a search that fails says what did not come', async () => {
  const p = await f.page('desktop')
  try {
    await p.route('**/client/search**', (r) => r.fulfill({ status: 500, json: { error: 'x' } }))
    await general(p)
    await p.getByRole('button', { name: /^Search messages/ }).click()
    await p.locator('.side-panel').getByRole('tab', { name: 'Files' }).or(p.locator('.side-panel').getByRole('button', { name: 'Files', exact: true })).first().click()
    await p.getByRole('alert').filter({ hasText: "Couldn't load the results." }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
