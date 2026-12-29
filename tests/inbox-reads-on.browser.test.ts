// A long absence leaves more in the Inbox than it is given at once: his mentions past the newest hundred counted in the red
// number and stood in no list, and of his unread chats it named twenty-five and said how many more there were. Both go on as he
// comes to their end, like every list.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

const MENTIONS = 230, CHATS = 40
let f: Fold
beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  for (let i = 0; i < MENTIONS; i++) await f.demo.website.send(`<@${f.owner}> Mention ${i} of many.`)
  await f.hub.search.flush()
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

const down = (p: Page, box: string) => p.locator(box).evaluate((el) => {
  let at: Element | null = el
  while (at && !(at.scrollHeight > at.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(at).overflowY))) at = at.parentElement
  if (at) at.scrollTop = at.scrollHeight
})
const reads = (p: Page) => { const asked: string[] = []; p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/client/inbox') asked.push(u.search) }); return asked }

test.skipIf(!behaviour)('the phone: every mention is there, the next hundred as he comes to the end of these', async () => {
  const p = await f.page('phone', {}, { touch: true }), asked = reads(p)
  try {
    await f.go(p, '#/inbox')
    const of = (n: number) => p.locator('.notifications').getByText(`Mention ${n} of many.`)
    await of(MENTIONS - 1).waitFor()
    await of(MENTIONS - 100).waitFor({ state: 'attached' })
    await p.waitForTimeout(500)
    expect(await of(MENTIONS - 101).count()).toBe(0)
    expect(asked.filter((q) => q.includes('before='))).toEqual([])
    for (const last of [MENTIONS - 200, 0]) await expect.poll(async () => { await down(p, '.notifications'); return of(last).count() }, { timeout: 15_000 }).toBe(1)
    expect(asked.filter((q) => q.includes('before='))).toHaveLength(2)
    // Read again (a new one comes) the list is as long as he had it.
    await f.demo.website.send(`<@${f.owner}> One more.`)
    await p.locator('.notifications').getByText('One more.').waitFor()
    await expect.poll(() => asked.some((q) => /limit=2[23]\d/.test(q))).toBe(true)
    await p.waitForTimeout(500)
    expect(await of(0).count()).toBe(1)
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a computer: Mentions and For you read on, and Unreads names every chat', async () => {
  for (let i = 0; i < CHATS; i++) await (await f.demo.kimaki.threads.create({ name: `Unread chat ${i}` })).send('Something new.')
  const p = await f.page('desktop', { mentionsDensity: 'all' }), { website } = f.demo
  const told = (await f.hub.search.mentionCounts(f.owner, {}, new Set([website.id])))[website.id]!
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+i')
    for (const tab of [/^Mentions/, /^For you/]) {
      await p.locator('.inbox-panel').getByRole('tab', { name: tab }).click()
      // One card for the chat they are in: its newest three, and how many more.
      await expect.poll(async () => { await down(p, '.inbox-panel .panel-body'); return p.locator('.inbox-panel').getByText(/more mentions$/).first().textContent().catch(() => '') }, { timeout: 20_000 }).toBe(`${told - 3} more mentions`)
    }
    await p.locator('.inbox-panel').getByRole('tab', { name: /^Unreads/ }).click()
    await expect.poll(async () => { await down(p, '.inbox-panel .panel-body'); return p.locator('.inbox-panel').getByText('Unread chat 0', { exact: true }).count() }, { timeout: 20_000 }).toBeGreaterThan(0)
  } finally { await p.context().close() }
}, 120_000)
