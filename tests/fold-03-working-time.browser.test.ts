// Row 3 of the fold defaults: while an agent works, nothing joins the end of the chat. The time
// since its last message ("is working · 12s") is on the line above the message box instead of a
// row under the newest message. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, places, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let work: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Profile the cold start' })
  for (let i = 1; i <= 30; i++) await work.send(`Measurement ${i}: the cold start takes ${400 + i * 7} ms on the test machine.`)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const working = (p: Page) => p.locator('.footer .footer-line', { hasText: 'is working' })
async function open(size: 'desktop' | 'phone') {
  const p = await f.page(size)
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.message', { hasText: 'Measurement 30:' }).waitFor()
  return p
}

test.skipIf(!behaviour)('while the agent works nothing joins the end of the chat, and the line above the box counts the time', async () => {
  const p = await open('desktop')
  const rows = '.app > .chat .messages .message'
  const at = async () => (await places(p, rows)).map((place) => place.split(' @ ')[1])
  const before = await at()
  await work.sendTyping()
  await working(p).waitFor()
  await expect.poll(() => working(p).textContent()).toMatch(/^Workstation is working · \d+s$/)
  expect(await p.locator('.app > .chat .messages .working-tail').count()).toBe(0)
  expect(await at()).toEqual(before)
  await p.context().close()
}, 60_000)

test.skipIf(!stills)('stills: the agent starts working at the end of the chat', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await open(size)
    const anchor = p.locator('.message', { hasText: 'Measurement 30:' })
    await still(p, `03-${size}-idle`, anchor)
    await work.sendTyping()
    await working(p).waitFor()
    await p.waitForTimeout(1500)
    await still(p, `03-${size}-working`, anchor)
    await p.context().close()
  }
}, 90_000)
