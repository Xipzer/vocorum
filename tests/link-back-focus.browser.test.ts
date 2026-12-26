// batch340 L1 and T1, on a computer.
// L1: a link that opens the Inbox (#/inbox, #/requests/<id>) leaves no Back that does nothing: the Inbox
// is no Back layer there, so the link's entry and the one under it show the same chat, and the first
// Back reaches the channel behind. A channel clicked after the link is a Back step as before.
// T1: when Threads loses Create (the right to start a thread goes while it is open) and Create had focus,
// focus stays in the panel (its close, or in a popout, which has none, its first control), never on
// nothing. Synthetic hub, both engines.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 60_000)
afterAll(async () => { await f?.stop() })

const at = (p: Page) => new URL(p.url()).hash
const go = (p: Page, hash: string) => p.evaluate(h => { location.hash = h }, hash)

async function desk() {
  const p = await f.page('desktop')
  if (engine === 'webkit') await pairedEvents(f, p)
  return p
}

for (const links of [['#/inbox'], ['#/requests/0123456789ab'], ['#/inbox', '#/requests/0123456789ab']] as const) {
  test.skipIf(!ready)(`computer, ${links.join(' then ')}: the first Back reaches the channel behind`, async () => {
    const p = await desk()
    try {
      const behind = `#/c/${f.demo.website.id}`, here = `#/c/${f.demo.kimaki.id}`
      await f.go(p, behind)
      await go(p, here)
      await p.waitForFunction(h => location.hash === h, here)
      await p.locator('.chat-header').first().waitFor()
      await p.waitForTimeout(400)
      for (const link of links) {
        await go(p, link)
        await p.locator('.inbox-panel').waitFor()
        await p.waitForTimeout(300)
      }
      expect(at(p)).toBe(here)
      await p.goBack()
      await expect.poll(() => at(p), { timeout: 3000 }).toBe(behind)
      await p.waitForTimeout(400)
      expect(at(p)).toBe(behind)
    } finally { await p.context().close() }
  }, 40_000)
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: after links to messages of the open chat the first Back reaches the channel behind`, async () => {
  const p = size === 'desktop' ? await desk() : await f.page('phone', {}, { touch: true, ios: true })
  try {
    if (size === 'phone' && engine === 'webkit') await pairedEvents(f, p)
    const behind = `#/c/${f.demo.website.id}`, here = `#/c/${f.demo.kimaki.id}`
    const one = await f.demo.kimaki.send('Harbour plan'), two = await f.demo.kimaki.send('Harbour map')
    await f.go(p, behind)
    await go(p, here)
    for (const m of [one, two]) {
      await p.locator(`.chat-history #m-${m.id}`).waitFor()
      await p.waitForTimeout(400)
      await go(p, `${here}/${m.id}`)
      await p.locator(`.chat-history #m-${m.id}.highlight`).waitFor()
      expect(at(p)).toBe(here)
    }
    await p.waitForTimeout(400)
    await p.goBack()
    await expect.poll(() => at(p), { timeout: 3000 }).toBe(behind)
    await p.waitForTimeout(400)
    expect(at(p)).toBe(behind)
    // Forward again, and the chat itself is one step as ever.
    await p.goForward()
    await expect.poll(() => at(p), { timeout: 3000 }).toBe(here)
  } finally { await p.context().close() }
}, 40_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: a link to a message of another chat leads back to the chat it is in, also when it is followed again`, async () => {
  const p = size === 'desktop' ? await desk() : await f.page('phone', {}, { touch: true, ios: true })
  try {
    if (size === 'phone' && engine === 'webkit') await pairedEvents(f, p)
    const here = `#/c/${f.demo.kimaki.id}`, there = `#/c/${f.demo.website.id}`, light = await f.demo.website.send('Harbour light')
    await f.go(p, here)
    for (let i = 0; i < 3; i++) {
      await go(p, `${there}/${light.id}`)
      await p.locator(`.chat-history #m-${light.id}.highlight`).waitFor()
      expect(at(p)).toBe(there)
      await p.waitForTimeout(400)
      await p.goBack()
      await expect.poll(() => at(p), { timeout: 3000 }).toBe(here)
      await p.waitForTimeout(400)
      expect(at(p)).toBe(here)
    }
  } finally { await p.context().close() }
}, 40_000)

test.skipIf(!ready)('computer: a channel opened after an Inbox link is one Back step, and the link none', async () => {
  const p = await desk()
  try {
    const behind = `#/c/${f.demo.website.id}`, here = `#/c/${f.demo.kimaki.id}`, after = `#/c/${f.demo.thread.id}`
    await f.go(p, behind)
    await go(p, here)
    await p.waitForFunction(h => location.hash === h, here)
    await p.waitForTimeout(400)
    await go(p, '#/inbox')
    await p.locator('.inbox-panel').waitFor()
    await p.waitForTimeout(300)
    await go(p, after)
    await p.waitForFunction(h => location.hash === h, after)
    await p.waitForTimeout(400)
    await p.goBack()
    await expect.poll(() => at(p)).toBe(here)
    await p.waitForTimeout(400)
    expect(at(p)).toBe(here)
    await p.goBack()
    await expect.poll(() => at(p)).toBe(behind)
  } finally { await p.context().close() }
}, 40_000)

test.skipIf(!ready)('computer: Threads losing Create while Create has focus keeps focus in the panel', async () => {
  const p = await desk()
  try {
    const id = f.demo.kimaki.id
    await f.go(p, `#/c/${id}`)
    await p.locator('.chat-header').first().waitFor()
    await p.locator('.chat-header').getByRole('button', { name: 'Threads', exact: true }).first().click()
    const panel = p.locator('.side-panel', { has: p.locator('.panel-title', { hasText: 'Threads' }) })
    const create = panel.locator('.panel-head').getByRole('button', { name: 'Create', exact: true })
    await create.focus()
    expect(await create.evaluate(el => el === document.activeElement)).toBe(true)
    const channel = await p.evaluate(async (id) => (await (await fetch('/client/state')).json()).channels.find((c: { id: string }) => c.id === id), id)
    f.hub.events.send('CHANNEL_UPDATE', { ...channel, permissions: '0' })
    await create.waitFor({ state: 'detached' })
    await expect.poll(() => p.evaluate(() => {
      const el = document.activeElement
      return el && el !== document.body ? `${el.closest('.side-panel') ? 'panel' : 'outside'} ${el.className}` : 'nothing'
    })).toMatch(/^panel /)
    // Escape still closes the panel from there.
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 40_000)
