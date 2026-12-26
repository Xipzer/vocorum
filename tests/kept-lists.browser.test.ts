// Without a connection a chat's pins, links and members are what they were last (before, nothing
// was shown), and they are read again by themselves when the hub is back.
// Once his rights in the chat have changed nothing of them is shown.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const kind of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${kind}: pins, links and members outlast the connection`, async () => {
  const phone = kind === 'phone'
  const thread = await f.demo.kimaki.threads.create({ name: `Ebb ${kind}` })
  await (await thread.send('The tide table: https://example.com/tides')).pin()
  const p = await f.page(kind)
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${thread.id}`)
    const head = p.locator('.chat-header')
    const tab = (name: string) => p.locator('.channel-panel').getByRole('tab', { name }).or(p.locator('.channel-panel').getByRole('button', { name, exact: true })).first()
    const show = async (name: string) => {
      // A thread with an agent opens on it, with the members under it.
      if (phone) return tab(name === 'Members' ? 'Agent' : name).tap()
      if (name === 'Links') return
      await head.getByRole('button', { name: name === 'Pins' ? 'Pinned Messages' : name }).click()
    }
    const gone = async () => { if (!phone) { await p.keyboard.press('Escape'); await p.locator('.pins-panel').waitFor({ state: 'detached' }) } }
    if (phone) await head.locator('.chat-title').tap()
    await show('Pins')
    await p.locator('.pin:not(.outlines *)').waitFor()
    await gone()
    if (phone) { await show('Links'); await p.locator('.find-row:not(.outlines *)').waitFor() }
    await show('Members')
    const member = p.locator('button.member').first()
    await member.waitFor()
    if (!phone) await show('Members')
    await hub.away()
    await p.locator('.offline-notice').waitFor()
    await show('Pins')
    await p.locator('.pin:not(.outlines *)').waitFor()
    expect(await p.locator('.side-panel .not-loaded').count()).toBe(0)
    const later = await thread.send('And the wind: https://example.com/wind')
    await later.pin()
    if (phone) {
      await show('Links')
      await p.locator('.find-row:not(.outlines *)').waitFor()
      await show('Members')
      await member.waitFor()
      expect(await p.locator('.channel-panel .not-loaded').count()).toBe(0)
      await show('Pins')
    }
    await hub.back()
    await expect.poll(() => p.locator('.pin:not(.outlines *)').count(), { timeout: 10_000 }).toBe(2)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('desktop: pins kept from before are not shown once his rights changed while the hub was away', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Slack water' })
  await (await thread.send('Only for the crew.')).pin()
  const p = await f.page('desktop')
  try {
    const hub = await hubGap(f, p)
    await f.go(p, `#/c/${thread.id}`)
    const button = p.locator('.chat-header').getByRole('button', { name: 'Pinned Messages' })
    await button.click()
    await p.locator('.pin:not(.outlines *)').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.pins-panel').waitFor({ state: 'detached' })
    await hub.away()
    // The next answer names other rights for this chat, and the pins are never answered.
    await p.route(/\/client\/state/, async (r) => {
      const { 'x-vocorum-state': _, ...headers } = r.request().headers()
      const answer = await r.fetch({ headers }), state = await answer.json()
      for (const t of state.threads) if (t.id === thread.id) t.permissions = String(BigInt(t.permissions) & ~(1n << 13n))
      await r.fulfill({ response: answer, json: state })
    })
    await hub.back()
    await p.locator('.offline-notice').waitFor({ state: 'detached' })
    await p.route(/\/pins/, () => {})
    await expect.poll(async () => {
      if (!await p.locator('.pins-panel').count()) await button.click()
      return [await p.locator('.pin:not(.outlines *)').count(), await p.locator('.pins-panel .outlines').count()]
    }, { timeout: 10_000 }).toEqual([0, 1])
  } finally { await p.context().close() }
}, 60_000)
