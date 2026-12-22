// Row 6 of the fold defaults: while the pointer rests on Agents
// its rows keep their places. A session that starts waiting on him leaves Running when the
// pointer leaves, not under it; the count on Waiting says it at once. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, places, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
const FOOTER = '-# *kimaki ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5-5*'
const RUNNING = ['Bump the parser', 'Clean the fixtures', 'Rename the config keys', 'Split the router', 'Pin the test runner', 'Drop the old flag']
const threads: Record<string, ThreadChannel> = {}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (const title of RUNNING) {
    const t = (threads[title] = await f.demo.kimaki.threads.create({ name: title }))
    await t.send(`Started on ${title.toLowerCase()}.\n${FOOTER}`)
    // A current agent signal, not just an unanswered message, marks work as running.
    await f.hub.twin.simulateUserMessage({ channelId: t.id, userId: f.owner, content: `${title}, please` })
    await t.sendTyping()
  }
  for (const t of Object.values(threads)) await f.hub.sessions.recompute(t.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const row = (p: Page, title: string) => p.locator('.agents-panel .run-row', { hasText: title })
const rows = (p: Page) => places(p, '.agents-panel .run-row').then((all) => all.map((place) => place.replace(/^.* @ /, '')))
let asked = 0
async function ask(title: string) {
  asked++
  await threads[title]!.send(`**Question:** Should the docs move too? (${asked})`)
  await f.hub.sessions.recompute(threads[title]!.id)
  await f.hub.events.flush()
}

test.skipIf(!behaviour)('a session that starts waiting leaves the running rows only when the pointer does', async () => {
  const p = await f.page()
  await f.go(p, NO_CHAT)
  await openDashboardTab(p, 'Running')
  const target = row(p, 'Split the router')
  await target.waitFor()
  const box = (await target.boundingBox())!
  await p.mouse.move(box.x + 60, box.y + 12)
  await p.waitForTimeout(200)
  const before = await rows(p)
  const waits = async () => Number(await p.locator('.agents-panel [role=tab] .count-badge').innerText().catch(() => 0)), waiting = await waits()
  await ask('Pin the test runner')
  await p.waitForTimeout(1500)
  expect(await rows(p)).toEqual(before)
  expect(await waits()).toBe(waiting + 1)
  expect(await p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('.run-row')?.textContent, [box.x + 60, box.y + 12])).toContain('Split the router')
  await p.mouse.move(box.x + 60, 5)
  await row(p, 'Pin the test runner').waitFor({ state: 'detached' })
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: a session starts waiting while his pointer rests on a row', async () => {
  const p = await f.page()
  await f.go(p, NO_CHAT)
  await openDashboardTab(p, 'Running')
  const target = row(p, 'Split the router')
  await target.waitFor()
  await p.waitForTimeout(500)
  const box = (await target.boundingBox())!
  const pointer = { x: box.x + 60, y: box.y + 12 }
  await p.mouse.move(pointer.x, pointer.y)
  await still(p, '06-pointing', target, { pointer })
  await ask('Rename the config keys')
  await p.waitForTimeout(1500)
  await still(p, '06-waiting', target, { pointer })
  await p.context().close()
}, 60_000)
