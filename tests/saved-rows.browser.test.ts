// What he keeps for a time or for later has one look: Reminders and Bookmarks of the Inbox are the card and the rows of Scheduled,
// on a computer, an iPad and a phone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { atRest, behaviour, ready, startFold, type Fold } from './fold-kit.ts'

const HOUR = 3_600_000
let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 180_000)
afterAll(() => f?.stop())

/** Of each row: its height, and where its sign, its words, its time and what acts on it stand in it. */
const rows = (list: Locator) => list.locator('.reminder-row').evaluateAll((all) => all.map((row) => {
  const r = row.getBoundingClientRect(), card = row.closest('.db-card')!.getBoundingClientRect()
  const at = (of: string) => { const e = row.querySelector(of)?.getBoundingClientRect(); return e && { x: Math.round(e.left - r.left), end: Math.round(r.right - e.right), y: Math.round(e.top + e.height / 2 - r.top), bottom: Math.round(e.bottom - r.top) } }
  return { due: row.classList.contains('due'), edge: row.getAttribute('data-edge'), height: Math.round(r.height), inside: r.left >= card.left && r.right <= card.right, sign: at('.plan-sign'), words: at('.reminder-text'), when: at('.reminder-when'), does: at('.reminder-actions'), acts: at('.reminder-cancel svg, .hold-row-quick svg') }
}))

async function opened(name: string, page: Page) {
  const finger = name !== 'computer', web = f.demo.website.id, now = Date.now()
  const base = { cron: null, message_id: null, last_run_at: null, created_at: now - 24 * HOUR, kind: 'reminder', next_at: null, status: 'pending' }
  await page.route('**/client/schedules', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { schedules: [
    { ...base, id: '701', channel_id: web, content: 'Pay the harbour', last_run_at: now - 60_000, status: 'done' },
    { ...base, id: '703', channel_id: web, content: 'Ask for the posts', next_at: now + HOUR },
    { ...base, id: '704', channel_id: web, content: 'Send the tide table to everyone who asked for it last week, with the new hours, and to the harbour as well'.padEnd(420, ' and again'), next_at: now + 26 * HOUR },
  ] } }) : r.fallback())
  await page.route('**/client/bookmarks', (r) => r.fulfill({ json: { bookmarks: ['Tide table', 'The lamps on the pier go on at dusk and off at six, and the timer for it is in the shed beside the old boat'.padEnd(420, ' and again')].map((content, i) => ({ message: { id: String(1300000000000000000n + BigInt(i)), channel_id: web, content, timestamp: new Date(now - (i + 1) * 5 * HOUR).toISOString(), edited_timestamp: null, attachments: [], embeds: [], mentions: [], mention_roles: [], components: [], type: 0, author: { id: f.demo.kimaki.id, username: 'robin', global_name: 'Robin', avatar: null } }, channel: { id: web, name: 'website', type: 0, guild_id: '1' }, saved_at: new Date(now - HOUR).toISOString() })) } }))
  await f.go(page, `#/c/${web}`)
  if (name === 'phone') await f.go(page, '#/inbox')
  else await page.locator('.inbox-button').first()[finger ? 'tap' : 'click']()
  const inbox = page.locator('.inbox-panel')
  await inbox.waitFor()
  return {
    inbox,
    list: async (tab: 'Reminders' | 'Bookmarks') => {
      if (!finger) await inbox.getByRole('tab', { name: tab }).click()
      else {
        const chip = inbox.getByRole('button', { name: tab, exact: true })
        if (await chip.count()) await chip.tap()
        else {
          await inbox.getByRole('button', { name: 'More' }).tap()
          await page.getByRole('menuitem', { name: tab }).tap()
        }
      }
      const list = page.getByRole('region', { name: tab, exact: true }).last()
      await list.waitFor()
      await atRest(page)
      return list
    },
    back: async () => { if (finger) { await page.locator('.panel-back').last().tap(); await atRest(page) } },
  }
}

for (const [name, size, touch] of [['computer', 'desktop', false], ['ipad', { width: 1194, height: 834 }, true], ['phone', 'phone', true]] as const) {
  test.skipIf(!behaviour)(`${name}: Reminders and Bookmarks are rows on one card, and one that is due has its buttons at hand`, async () => {
    const p = await f.page(size as never, undefined, (touch ? { ios: true, touch: true } : {}) as never)
    try {
      const { list, back } = await opened(name, p)
      const reminders = await rows(await list('Reminders'))
      await back()
      const bookmarks = await rows(await list('Bookmarks'))
      const [due, ...waits] = reminders, plain = [...waits, ...bookmarks]
      expect(plain).toHaveLength(4)
      expect([...reminders, ...bookmarks].every((r) => r.inside)).toBe(true)
      // One look wherever they come from: one line of words, or two where they are long, for by them he finds it again.
      expect(plain.map((r) => r.height)).toEqual([52, 70, 52, 70])
      for (const some of [plain.filter((r) => r.height === 52), plain.filter((r) => r.height > 52)])
        for (const part of ['sign', 'words', 'when'] as const) expect(new Set(some.map((r) => `${r[part]!.x} ${r[part]!.y}`)).size, part).toBe(1)
      for (const r of plain) expect(Math.abs(r.acts!.y - r.height / 2), 'what acts on it stands in its middle').toBeLessThanOrEqual(1)
      expect([due!.due, due!.sign!.x, due!.words!.x]).toEqual([true, plain[0]!.sign!.x, plain[0]!.words!.x])
      // It waits for him, as a question does; what is still to come has no edge.
      expect([due!.edge, ...plain.map((r) => r.edge)]).toEqual(['waiting', null, null, null, null])
      // Done and Later beside the words where there is room, ending where the crosses do, else under them, from where the words begin.
      const { does, when } = due!
      if (name !== 'phone') expect(does!.end).toBe(14)
      else expect([does!.y > when!.bottom, due!.height > 52]).toEqual([true, true])
    } finally { await p.context().close() }
  }, 90_000)
}
