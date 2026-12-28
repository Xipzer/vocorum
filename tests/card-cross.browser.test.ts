// A card of several lines has its quick button on its first line, at its upper right corner, in line with the words there;
// what stands under it (place, words, choices, a form's line) has the card's whole width, and a form's arrow ends where the
// cross does. It used to stand in a column of its own in the middle of the card's height, beside no line, and every line
// ended 44 px early for it. Agents (Waiting), the Inbox's bookmarks and reminders, a
// queued message and a job, on a phone and an iPad. (A row of two lines, as in Agents' other lists, has it on the middle of both.)
// Nothing of it moves when a row's words come later.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, waitFor } from './helpers.ts'

let f: Fold, thread = ''
const LONG = 'The nightly copy of the archive ended after two hours and all of its parts were read again, so nothing is left to do here and the old ones can go'
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Check the archive reports' })
  thread = t.id
  const send = async (route: string, body: unknown, method = 'PUT', more: Record<string, string> = {}) => {
    const r = await fetch(`${f.origin}/hub/${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json', ...more }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error(`${route}: ${r.status} ${await r.text()}`)
  }
  await send('hello', { features: ['delivery'] }, 'POST')
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
  await send(`jobs/${thread}/check-1`, { label: 'Reviewing the archive', value: 69, max: 633, unit: 'records', cancellable: true, run_id: 'card_cross_run_00001', at: 1, message_id: (await t.send('Report')).id })
  const owner = await pairedDevice(f.hub, 'card-cross')
  const mine = (await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: LONG } })).id
  await send(`queues/${thread}`, { seq: 1, merge_auto: true, sleep: null, left: [], items: [
    { id: 'q-mine', messageId: mine, queuedAt: Date.now() - 60_000 },
    { id: 'q-agent', from: { kind: 'agent', name: 'Relay (Bridge)' }, text: LONG, queuedAt: Date.now() },
  ] })
  await send(`workspace/${f.demo.thread.id}/items/cover`, { title: 'The cover', sections: [{ title: 'Needs you', items: [{ id: 'one', title: 'Question one', choices: [{ label: 'Yes' }, { label: 'No' }] }] }] }, 'PUT', { 'x-ws-kind': 'briefing' })
  const saved = await f.demo.website.send(`<@${f.owner}> ${LONG}`)
  await owner.fetch(`/client/bookmarks/${f.demo.website.id}/${saved.id}`, { method: 'PUT' })
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: f.demo.kimaki.id, at: Date.now() + 86_400_000, content: LONG } })
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: f.demo.website.id, at: Date.now() + 2 * 86_400_000, content: LONG } })
  await f.hub.events.flush()
}, 180_000)
afterAll(async () => { await f?.stop() })

const sessions = (words: boolean) => {
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString(), at = { machine: 'Studio', project: 'archive-importer-for-the-reports-of-the-year' }
  return [
    { id: f.demo.thread.id, title: 'Pick the cover and the title for the spring issue of the garden paper this week', ...at, state: 'waiting', since: ago(10), ...(words && { ask: { text: LONG, messageId: '101' } }) },
    { id: '8003', title: 'Move the site', ...at, state: 'failed', since: ago(3), error: LONG },
    { id: '8004', title: 'Tidy the changelog', ...at, state: 'done', since: ago(50), lastMessageId: '123456789012345678' },
  ]
}

// Of one row: how far its buttons' signs are off the middle of its first line; what the words of that line and the reach of
// the buttons share; what a finger has of each; where the last sign and an arrow under it end, and how far from that edge the
// widest line under the buttons ends. All in whole px.
const card = (row: Locator, first: string, under: string) => row.evaluate((el, [first, under]) => {
  // Word by word (a space at a line's end hangs over it), as far as its element shows them.
  const lines = (of: Element) => [...of.childNodes].filter((n) => n.nodeType === 3).flatMap((n) => [...n.textContent!.matchAll(/\S+/g)].flatMap((word) => {
    const r = document.createRange()
    r.setStart(n, word.index)
    r.setEnd(n, word.index + word[0].length)
    const shown = getComputedStyle(of).overflowX === 'visible' ? Infinity : of.getBoundingClientRect().right
    return [...r.getClientRects()].map((b) => ({ left: b.left, right: Math.min(b.right, shown), top: b.top, bottom: b.bottom, height: b.height })).filter((b) => b.right - b.left > 1)
  }))
  const buttons = [...el.querySelectorAll('.hold-row-quick > button')], signs = buttons.map((b) => b.querySelector('svg')!.getBoundingClientRect())
  const line = lines(el.querySelector(first!)!)[0]!, middle = line.top + line.height / 2
  const reach = buttons.map((b) => b.getBoundingClientRect()), end = Math.max(...signs.map((s) => s.right))
  const words = [...el.querySelectorAll('.hold-row-content *')].flatMap(lines)
  const meet = words.filter((w) => reach.some((r) => w.left < r.right - 0.5 && r.left < w.right - 0.5 && w.top < r.bottom - 1.5 && r.top < w.bottom - 1.5))
  const ink = (svg: Element) => Math.max(...[...svg.querySelectorAll('path')].map((p) => p.getBoundingClientRect().right))
  const arrow = el.querySelector('.ov-form > svg'), low = [...el.querySelectorAll(under!)].map((w) => w.getBoundingClientRect().right)
  return {
    off: signs.map((s) => Math.round(s.top + s.height / 2 - middle)).filter((n) => Math.abs(n) > 1),
    meet: meet.length,
    finger: reach.map((r) => [Math.round(r.width), Math.round(r.height), [[-21, 0], [21, 0], [0, -21], [0, 21]].every(([x, y]) => el.contains(document.elementFromPoint(r.left + 22 + x!, r.top + 22 + y!)?.closest('.hold-row-quick') ?? null))]),
    arrow: arrow ? Math.abs(ink(arrow) - ink(buttons.at(-1)!.querySelector('svg')!)) <= 1 : null,
    whole: low.length > 0 && Math.abs(Math.max(...low) - end) <= 1,
  }
}, [first, under] as const)
const good = (n: number, arrow: true | null = null) => ({ off: [], meet: 0, finger: Array(n).fill([44, 44, true]), arrow, whole: true })
const both = { off: 0, tall: 52, meet: 0, finger: good(1).finger }
const two = async (row: Locator, first: string) => {
  const { meet, finger } = await card(row, first, first)
  return { ...await row.evaluate((el) => { const r = el.getBoundingClientRect(), s = el.querySelector('.hold-row-quick svg')!.getBoundingClientRect(); return { off: Math.round(s.top + s.height / 2 - r.top - r.height / 2), tall: Math.round(r.height) } }), meet, finger }
}

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['a narrow phone', { width: 320, height: 640 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: a card's buttons stand on its first line, and what is under them has its whole width`, async () => {
    const open = async (hash: string, words?: boolean) => {
      const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
      if (words !== undefined) await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [], sessions: sessions(words), server_time_ms: Date.now() } }))
      await f.go(p, hash)
      return p
    }
    const list = async (p: Page) => { if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap() }
    // The row before its words are here, then with them: what stood there stands where it was.
    let p!: Page, before: unknown
    for (const words of [false, true]) { p = await open(`#/c/${f.demo.kimaki.id}`, words); try {
      await list(p)
      await p.locator('.user-panel > .agents-button').tap()
      const panel = p.locator('.agents-panel')
      const tab = async (which: string) => { await panel.getByRole('tab', { name: new RegExp(`^${which}`) }).tap(); await panel.locator('.hold-row[data-quick]').first().waitFor() }
      await tab('Waiting')
      const waiting = panel.locator(':is(.ov-item, .run-row)').filter({ hasText: 'Pick the cover' })
      await waiting.locator('.ov-form').waitFor()
      const place = () => waiting.evaluate((el) => { const top = el.getBoundingClientRect(), at = (s: string) => { const b = el.querySelector(s)!.getBoundingClientRect(); return [b.left - top.left, b.top - top.top].map(Math.round) }; return [at('.hold-row-quick svg'), at('.ov-title'), at('.ov-age'), at('.ov-where')] })
      if (!words) { before = await place(); continue }
      await waiting.locator('.ov-line').waitFor()
      await expect.poll(place).toEqual(before)
      await expect.poll(() => card(waiting, '.ov-title', '.ov-line, .ov-form')).toEqual(good(1, true))
      await tab('Failed')
      await expect.poll(() => two(panel.locator('.run-row').first(), '.ov-title')).toEqual(both)
      await tab('Today')
      await expect.poll(() => two(panel.locator('.run-row').first(), '.ov-title')).toEqual(both)
      await tab('Scheduled')
      await expect.poll(() => two(panel.locator('.reminder-row', { hasText: '#website' }), '.reminder-text')).toEqual(both)
      await expect.poll(() => two(panel.locator('.reminder-row', { hasText: '#kimaki' }), '.reminder-text')).toEqual(both)
    } finally { await p.context().close() } }
    for (const [what, n] of [['Bookmarks', 2], ['Reminders', 1]] as const) {
      p = await open(`#/c/${f.demo.website.id}`)
      try {
        await list(p)
        await p.locator('.user-panel > .inbox-button').tap()
        const inbox = p.locator('.inbox-panel'), direct = inbox.getByRole('button', { name: what, exact: true })
        await inbox.locator('.notif, .reminder-row, button').first().waitFor()
        if (await direct.count()) await direct.first().tap()
        else { await inbox.getByRole('button', { name: 'More' }).first().tap(); await p.locator('.sheet-layer .sheet-item', { hasText: what }).tap() }
        const row = inbox.locator('.reminder-row').first()
        await row.waitFor()
        await expect.poll(() => two(row, '.reminder-text')).toEqual({ ...both, tall: 70, finger: good(n).finger })
      } finally { await p.context().close() }
    }
    p = await open(`#/c/${thread}`)
    try {
      await p.locator('.chat-history .message').last().waitFor()
      await p.locator('.send-strip .strip-count').tap()
      const rows = p.locator('.wait-panel[data-open] .queue-row')
      await rows.first().waitFor()
      for (const [i, n] of [[0, 2], [1, 1]] as const) await expect.poll(async () => { const { off, meet, finger } = await card(rows.nth(i), '.queue-who', '.queue-text'); return { off, meet, finger } }).toEqual({ off: [], meet: 0, finger: good(n).finger })
      // In WebKit this fixture's machine never reads as online, so a job offers no Cancel there.
      if (engine === 'chromium') await expect.poll(async () => { const { off, meet } = await card(p.locator('.wait-panel[data-open] .job-row').first(), '.job-label', '.job-meter'); return { off, meet } }).toEqual({ off: [], meet: 0 })
    } finally { await p.context().close() }
  }, 180_000)
