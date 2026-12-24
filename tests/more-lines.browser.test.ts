// The line that says how many more there are stands under the words of the rows above it, with the
// card's room below, in Unreads, Mentions and the finished runs of Agents.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const left = (l: Locator) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getBoundingClientRect().left) })
type Session = Record<string, unknown> & { id: string }
// The fleet and its sessions as a hub with these would send them.
async function fleet(p: Page, machines: Array<{ name: string; online: boolean }>, states: string[]) {
  await p.route('**/client/overview', async (r) => {
    const reply = await (await r.fetch()).json() as { machines: object[]; sessions: Session[] }
    const like = reply.sessions[0]!
    await r.fulfill({ json: { ...reply,
      machines: machines.map((m) => ({ waiting: 0, running: 0, failed: 0, ...m })),
      sessions: states.map((state, i) => ({ ...like, ask: undefined, activity: undefined, id: String(BigInt(like.id) + BigInt(i + 1)), title: `Session ${i + 1}`, state, machine: machines[0]?.name ?? null, since: new Date(Date.now() - (state === 'done' ? 2 * 86_400_000 : 0) - (i + 1) * 60_000).toISOString() })) } })
  })
}

test.skipIf(!behaviour)('Unreads and Mentions: the line starts where the messages do, with the card\'s room under it', async () => {
  const p = await f.page('desktop', {})
  await f.go(p, NO_CHAT)
  for (let i = 0; i < 4; i++) await f.demo.website.send(`<@${f.owner}> line ${i}`)
  // The hub finds mentions in its index, written a moment after the messages.
  await f.hub.search.flush()
  await p.locator('.user-panel > .inbox-button').click()
  for (const [tab, says] of [['Unreads', '1 more unread message'], ['Mentions', '1 more mention']] as const) {
    await p.getByRole('tab', { name: tab }).click()
    const card = p.locator('.unread-chat').filter({ hasText: '#website' }), more = card.locator('.unread-more')
    await more.waitFor()
    expect(await more.innerText()).toBe(says)
    expect(await left(more)).toBe(await left(card.locator('.cm-text').last()))
    const room = await card.evaluate((el) => Math.round(el.getBoundingClientRect().bottom - el.querySelector('.unread-more')!.getBoundingClientRect().bottom))
    expect(room).toBeGreaterThanOrEqual(12)
  }
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('Agents, Today: Show more of what finished before today starts where the rows\' titles do', async () => {
  const p = await f.page('desktop', {})
  await fleet(p, [{ name: 'maple', online: true }], Array(6).fill('done'))
  await f.go(p, NO_CHAT)
  await openDashboardTab(p, 'Today')
  const more = p.locator('.ov-more')
  await more.waitFor()
  expect(await left(more)).toBe(await left(p.locator('.ov-section.done .ov-title').last()))
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: Agents with more finished runs, ${size}, ${theme}`, async () => {
    const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
    await fleet(p, [{ name: 'maple', online: true }, { name: 'cedar', online: true }, { name: 'birch', online: false }], ['busy', 'waiting', ...Array(6).fill('done')])
    await f.go(p, size === 'phone' ? '#/channels' : NO_CHAT)
    await openDashboardTab(p, 'Today', size === 'phone')
    await p.locator('.ov-more').scrollIntoViewIfNeeded()
    await still(p, `more-agents-${size}-${theme}`)
    if (size === 'desktop') {
      await p.locator('.user-panel > .inbox-button').click()
      await p.getByRole('tab', { name: /Unreads/ }).click()
      if (theme === 'vocorum') for (let i = 0; i < 5; i++) await f.demo.website.send(`Build ${i + 1} of 5 passed.`)
      await p.locator('.unread-more').first().waitFor()
      await still(p, `more-unreads-${theme}`)
    }
    await p.context().close()
  }, 60_000)
