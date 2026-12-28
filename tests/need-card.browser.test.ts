// The card of an agent that waits for him is one part (NeedCard.tsx): Agents and the Inbox have the same
// one, with the same things at the same places, and he answers in either without opening the chat.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const LONG = 'A very long name of a thread that goes on and on until even a wide list has to break it in two lines, and cuts it there'
const asks = () => ({ id: f.demo.thread.id, title: 'Harbour guide', state: 'waiting', since: ago(50), machine: 'studio', project: 'harbour',
  ask: { text: 'Put the new map on the front page now?', messageId: '101', choices: [{ customId: 'yes', label: 'Put it there now', style: 3 }, { customId: 'no', label: 'Keep the old one', style: 2 }] } })
const all = () => [asks(),
  { id: f.demo.website.id, title: LONG, state: 'waiting', since: ago(3), machine: 'workstation', project: 'website', ask: { text: 'Which cover should we use?', messageId: '102' } },
  { id: f.demo.kimaki.id, title: 'Tidy the changelog', state: 'failed', since: ago(12), machine: 'studio', project: 'library', error: 'The provider did not answer' }]
async function open(p: Page, sessions: object[]) {
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [], sessions } }))
  await f.go(p, `#/c/${f.demo.website.id}`)
}
const inbox = async (p: Page) => { await p.locator('.inbox-button').first().click(); const panel = p.locator('.inbox-panel'); await panel.locator('.need-card').first().waitFor(); return panel }
/** Every part of a card: what it says, how, and where in the card it stands. Its ground is that of the list's other cards. */
const parts = (card: Locator) => card.evaluate((el) => {
  const c = el.getBoundingClientRect(), look = (e: Element) => { const s = getComputedStyle(e); return [s.color, `${s.fontWeight} ${s.fontSize}/${s.lineHeight}`, s.borderColor, s.borderRadius] }
  return { size: [c.width, c.height], look: look(el), parts: [...el.querySelectorAll('.st, .ov-title, .ov-age, .ov-where, .ov-line, .button, .ov-open, .ov-dismiss')].map((e) => { const b = e.getBoundingClientRect(); return [e.className, e.textContent, ...[b.x - c.x, b.y - c.y, b.width, b.height].map((n) => Math.round(n * 10) / 10), ...look(e)] }) }
})

test.skipIf(!behaviour)('a computer: the card of the Inbox is that of Agents, part for part', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await open(p, all())
    const titles = ['Harbour guide', LONG], seen: Record<string, unknown> = {}
    for (const title of titles) {
      const card = (await openDashboardTab(p, 'Waiting')).locator('.need-card', { hasText: title })
      await card.waitFor()
      seen[title] = await parts(card)
    }
    await p.keyboard.press('Escape')
    const panel = await inbox(p)
    for (const title of titles) expect(await parts(panel.locator('.need-card', { hasText: title })), title).toEqual(seen[title])
    // The time straight after the title, the place under it, the X at the upper right, on the first line, as far in as the crosses of the rows on a card.
    const at = await panel.locator('.need-card', { hasText: 'Harbour guide' }).evaluate((card) => {
      const of = (s: string) => card.querySelector(s)!.getBoundingClientRect(), c = card.getBoundingClientRect(), title = of('.ov-title'), age = of('.ov-age'), where = of('.ov-where'), x = of('.ov-dismiss svg'), first = document.createRange()
      first.selectNodeContents(card.querySelector('.ov-title')!)
      const line = first.getClientRects()[0]!
      return { time: Math.round(age.left - title.right), under: where.top >= line.bottom - 4, start: where.left - title.left, x: Math.abs(x.top + x.height / 2 - line.top - line.height / 2) <= 1.5, end: Math.round(c.right - x.right) }
    })
    expect(at).toEqual({ time: 8, under: true, start: 0, x: true, end: 15 })
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('the Inbox: he answers there, the chat stays as it is, and the card goes from both lists; a press that fails says so', async () => {
  const p = await f.page('desktop')
  try {
    let accepted = false
    const sent: unknown[] = []
    await p.route('**/client/interactions', (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { acknowledged: accepted } }) })
    await open(p, [asks()])
    const url = p.url(), panel = await inbox(p), yes = panel.getByRole('button', { name: 'Put it there now' })
    await yes.click()
    await panel.getByText(/bot didn't answer/).waitFor()
    accepted = true
    await yes.click()
    await panel.locator('.need-card').waitFor({ state: 'detached' })
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({ customId: 'yes', messageId: '101', channelId: f.demo.thread.id })
    expect(p.url()).toBe(url)
    expect(await panel.getByText('Alert dismissed').count()).toBe(0)
    await expect.poll(() => p.locator('.agents-button .count-badge').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a phone: its words are part of what a tap opens, and stand where a computer has them', async () => {
  const p = await f.page('phone')
  try {
    await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [], sessions: all() } }))
    await f.go(p, '#/channels')
    const card = (await openDashboardTab(p, 'Waiting', true)).locator('.need-card', { hasText: 'Harbour guide' }), words = card.locator('.ov-line')
    await words.waitFor()
    const at = await card.evaluate((el) => { const of = (s: string) => el.querySelector(s)!.getBoundingClientRect(); return { start: of('.ov-line').left - of('.ov-title').left, under: of('.ov-line').top - of('.ov-where').bottom, answers: of('.ov-choices').top - of('.ov-line').bottom } })
    expect(at).toEqual({ start: 0, under: 6, answers: 10 })
    await words.tap()
    await expect.poll(() => p.evaluate(() => location.hash)).toBe(`#/c/${f.demo.thread.id}`)
  } finally { await p.context().close() }
}, 60_000)
