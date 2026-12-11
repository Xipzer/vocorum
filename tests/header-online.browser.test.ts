// A phone's chat header, as Discord's iPhone app: the topic under the name where the channel has
// one; where it has none, "● N Online", counted as the member list counts. A computer shows neither
// count.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

test.skipIf(!behaviour)('phone: no topic, "N Online" as the member list counts; a topic stays the sub-line', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const sub = p.locator('.chat-header .chat-sub')
    await sub.first().waitFor()
    const said = await p.locator('.chat-header .sub-online').innerText()
    expect(said).toMatch(/^\d+ Online$/)
    await p.locator('.chat-header .sub-online .presence.online').waitFor()
    // The member list's own count of who is online.
    // The channel's page opens on its Members.
    await p.locator('.chat-title').tap()
    const listed = await p.locator('.side-panel .member:not(.away)').count()
    expect(Number(said.split(' ')[0])).toBe(listed)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .sub-topic').waitFor()
    expect(await p.locator('.chat-header .sub-online').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('computer: no Online count in the header', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header').waitFor()
    await p.waitForTimeout(300)
    expect(await p.locator('.chat-header .sub-online').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent).length)).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
