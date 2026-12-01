// Row 2 of the fold defaults: the line above the message box ("X is working", "is typing", the
// scheduled count) lies over room the chat keeps for it at its end, so the chat does not step up
// when an agent starts and down when it stops, and the message box keeps its size. FOLD_SHOTS takes the pair's stills (fold-kit.ts).

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'

let f: Fold
let work: ThreadChannel

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Tidy the release script' })
  for (let i = 1; i <= 16; i++) await work.send(`Step ${i} of the release script reads its version from package.json now.`)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const working = (p: Page) => p.locator('.footer .footer-line', { hasText: 'is working' })
const box = (p: Page) => p.evaluate(() => {
  const list = document.querySelector('.app > .chat .messages')!.getBoundingClientRect()
  const footer = document.querySelector('.app > .chat .footer')!.getBoundingClientRect()
  return { list: Math.round(list.height), footer: Math.round(footer.top) }
})

async function open(size: Size) {
  const p = await f.page(size)
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.message', { hasText: 'Step 16 of' }).waitFor()
  return p
}

test.skipIf(!behaviour)('the chat keeps its height while an agent starts working and when it stops', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await open(size)
    const idle = await box(p)
    // The chat keeps room at its end for the line, which lies over it.
    expect(await p.locator('.app > .chat .messages .status-room').count()).toBe(1)
    await work.sendTyping()
    await working(p).waitFor()
    expect(await box(p)).toEqual(idle)
    await work.send('Step 17 done.')
    await working(p).waitFor({ state: 'detached', timeout: 15_000 })
    expect(await box(p)).toEqual(idle)
    await p.context().close()
  }
}, 90_000)

test.skipIf(!stills)('stills: the agent starts working while he reads', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await open(size)
    const anchor = p.locator('.app > .chat .footer')
    await still(p, `02-${size}-idle`, anchor)
    await work.sendTyping()
    await working(p).waitFor()
    await still(p, `02-${size}-working`, anchor)
    await work.send('Step done.')
    await working(p).waitFor({ state: 'detached', timeout: 15_000 })
    await p.context().close()
  }
}, 90_000)
