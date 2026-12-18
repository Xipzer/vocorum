// Drawers are optional: no column, drawer or panel opens because of the window's width or on a
// first visit. Scheduled and a voice room's chat open from their buttons,
// and stay as he left them on this device, across reloads and wider windows.

import { openDashboardTab } from './dashboard-tab.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { seedVoiceRoom } from './voice-room-seed.ts'

let f: Fold
let work: ThreadChannel
let room: { id: string }
const WIDTHS = [1440, 2000, 2560, 3840]

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Port the importer' })
  await work.send('Ported the first table.\n-# *kimaki ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5-5*')
  await work.send(`<@${f.owner}> **Question:** Keep the old importer for a week?`)
  await f.hub.sessions.recompute(work.id)
  room = await seedVoiceRoom(f.hub, f.demo)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const docked = (p: Page) => p.locator('.side-panel:not(.popout)')
const activity = (p: Page) => p.getByRole('complementary', { name: 'Activity' })
const activityButton = (p: Page) => p.locator('.app > .chat > .chat-header').getByRole('button', { name: 'Activity', exact: true })
const scheduled = (p: Page) => p.locator('.agents-panel:has(.scheduled-list)')
const thread = async (p: Page) => {
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
}
const settle = (p: Page) => p.waitForTimeout(400)

test.skipIf(!behaviour)('a first visit opens no column, drawer or panel, at 1440, 2000, 2560 and 3840px', async () => {
  for (const width of WIDTHS) {
    const p = await f.page({ width, height: 1200 })
    await thread(p)
    await settle(p)
    expect(await docked(p).count(), `session thread at ${width}`).toBe(0)
    await f.go(p, '#/inbox')
    await p.locator('.mentions-page').waitFor()
    await settle(p)
    expect(await docked(p).count(), `Mentions at ${width}`).toBe(0)
    await f.go(p, `#/c/${room.id}`)
    await p.locator('.voice-view').waitFor()
    await settle(p)
    expect(await p.locator('.voice-chat').count(), `voice room at ${width}`).toBe(0)
    await p.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('no Activity column at any width: the conversation has no Activity button', async () => {
  for (const width of [1440, 2560, 3840]) {
    const p = await f.page({ width, height: 1200 })
    await thread(p)
    await settle(p)
    expect(await activityButton(p).count(), `${width}`).toBe(0)
    expect(await activity(p).count(), `${width}`).toBe(0)
    await p.context().close()
  }
}, 120_000)

test.skipIf(!behaviour)('Scheduled opens through Agents, is kept across a reload, and once closed stays closed on a wider window', async () => {
  for (const width of [1440, 2560]) {
    const p = await f.page({ width, height: 1200 })
    await f.go(p, '#/inbox')
    await p.locator('.mentions-page').waitFor()
    expect(await scheduled(p).count()).toBe(0)
    await openDashboardTab(p, 'Scheduled')
    await scheduled(p).waitFor()
    const next = await p.context().newPage()
    await next.goto(p.url())
    await next.locator('.agents-button').waitFor()
    expect(await scheduled(next).count()).toBe(0)
    await next.close()
    await p.reload()
    await scheduled(p).waitFor()
    await scheduled(p).getByRole('button', { name: 'Close', exact: true }).click()
    await scheduled(p).waitFor({ state: 'detached' })
    await p.setViewportSize({ width: width * 2, height: 1200 })
    await p.reload()
    await p.locator('.inbox-button').waitFor()
    expect(await p.locator('.inbox-panel').count()).toBe(0)
    await settle(p)
    expect(await scheduled(p).count(), `wider than ${width}`).toBe(0)
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('a voice room\'s chat opens from its button, is kept across a reload, and once closed stays closed on a wider window', async () => {
  const p = await f.page({ width: 1440, height: 1000 })
  await f.go(p, `#/c/${room.id}`)
  const view = p.locator('.voice-view'), chat = view.locator('.voice-chat')
  await view.locator('.chat-header').getByRole('button', { name: 'Show chat' }).click()
  await chat.locator('.message').last().waitFor()
  await p.reload()
  await chat.locator('.message').last().waitFor()
  await view.locator('.chat-header').getByRole('button', { name: 'Hide chat' }).click()
  await chat.waitFor({ state: 'detached' })
  await p.setViewportSize({ width: 3840, height: 1200 })
  await p.reload()
  await view.locator('.chat-header').getByRole('button', { name: 'Show chat' }).waitFor()
  await settle(p)
  expect(await chat.count()).toBe(0)
  await p.context().close()
}, 60_000)
