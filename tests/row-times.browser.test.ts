// On touch a row's time stands straight after its header's words, on the same line, never at the row's
// far edge or beside its buttons (as the Inbox's age stands after its title,
// inbox-ages). Every row of ours with a header and a time, on a phone and an iPad: an Agents row (Running,
// Waiting, Failed, Today, Asked) in the Agents panel and on the Dashboard page, and a queued message. A title
// shorter than its place (project, machine) keeps its time beside it all the same; one of two lines has it on the first.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, rewriteState, waitFor } from './helpers.ts'

let f: Fold
let thread = ''

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Check the archive reports' })
  thread = t.id
  await t.send('Report')
  const send = async (route: string, body: unknown, method = 'PUT') => {
    const r = await fetch(`${f.origin}/hub/${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (r.status !== 200) throw new Error(`${route}: ${r.status} ${await r.text()}`)
  }
  await send('hello', { features: ['delivery'] }, 'POST')
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
  const owner = await pairedDevice(f.hub, 'row-times')
  const mine = (await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'Check the numbers for section one' } })).id
  await send(`queues/${thread}`, { seq: 1, merge_auto: true, sleep: null, left: [], items: [
    { id: 'q-mine', messageId: mine, queuedAt: Date.now() - 60_000 },
    { id: 'q-agent', from: { kind: 'agent', name: 'Relay (Bridge)' }, text: 'Check the numbers for section two', queuedAt: Date.now() },
  ] })
  await f.hub.events.flush()
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

const overview = () => {
  const now = Date.now(), since = new Date(now).toISOString()
  return { machines: [{ name: 'Studio', online: true, running: 1, waiting: 2, failed: 1 }], server_time_ms: now, sessions: [
    { id: '8001', title: 'Fix the flaky gateway test', machine: 'Studio', project: 'archive-importer', state: 'busy', since, runStartedAt: now - 125_000 },
    { id: '8002', title: 'Release notes for 2.4', machine: 'Studio', project: 'archive-importer', state: 'waiting', since, question: 'Which version name?' },
    // A title shorter than its place.
    { id: '8005', title: 'Fix', machine: 'Studio', project: 'archive-importer-for-the-reports', state: 'waiting', since, question: 'Light or dark?' },
    { id: '8003', title: 'Move site to static hosting', machine: 'Studio', project: 'archive-importer', state: 'failed', since },
    { id: '8004', title: 'Tidy the changelog', machine: 'Studio', project: 'archive-importer', state: 'done', since: new Date(now - 2 * 86_400_000).toISOString(), lastMessageId: '123456789012345678' },
  ] }
}

const LONG = 'Every picture on the page should load before the text jumps, on a phone too, and please look at the ones with a frame'
const asks = () => ['Send the prices to Sam', LONG].map((words, i) => ({ id: `s1:${i}`, machine: 'studio', thread, title: 'Shop hours', message_id: '103', words, state: 'open', at: Date.now() - 3_600_000, changed: Date.now() - 3_600_000 }))

// Each row's time against the words it follows (`follows`: the header, or what ends the header's line):
// how far after the last of those words it starts, whether it is on their line, and its words.
const times = (rows: Locator, follows: string, time: string) => rows.evaluateAll((all, [follows, time]) => all.map((row) => {
  const t = row.querySelector(time!)!, h = [...row.querySelectorAll(follows!)].filter((e) => e !== t && !t.contains(e) && e.getClientRects().length > 0).pop()!
  const words = [...h.childNodes].filter((n) => n.nodeType === 3 && (n.textContent ?? '').trim())
  const range = document.createRange()
  if (words.length) { range.setStartBefore(words[0]!); range.setEndAfter(words[words.length - 1]!) } else range.selectNodeContents(h)
  const end = [...range.getClientRects()].filter((b) => b.width > 0).pop()!, b = t.getBoundingClientRect(), mid = b.top + b.height / 2
  return { header: (words.length ? words.map((n) => n.textContent ?? '').join('') : h.textContent ?? '').trim().slice(0, 30), time: Boolean((t.textContent ?? '').trim()), after: Math.round(b.left - end.right), sameLine: mid > end.top && mid < end.bottom }
}), [follows, time] as const)
  // Beside: within 12px after the last word, as the Inbox's age after its title (inbox-ages); otherwise how far it stands.
  .then((all) => all.map(({ after, ...row }) => ({ ...row, beside: after >= 0 && after <= 12 ? true : `${after}px after` })).sort((a, b) => a.header.localeCompare(b.header)))
const beside = (header: string) => ({ header, time: true, sameLine: true, beside: true })

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: a row's time stands straight after its header's words`, async () => {
    // `agents`: the Agents lists are given to the page as the hub's answer (the hub's own keeps the thread's queue).
    const open = async (hash: string, agents = true) => {
      const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
      if (agents) {
        await p.route('**/client/overview*', (r) => r.fulfill({ json: overview() }))
        await p.route('**/client/asks**', (r) => r.fulfill({ json: { asks: asks(), missing: [] } }))
        await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []), 'asks'] }))
      }
      await f.go(p, hash)
      return p
    }
    const rest = async (p: Page, row: Locator) => { await row.first().waitFor(); await p.waitForTimeout(400) }
    // The Agents panel.
    let p = await open(`#/c/${f.demo.kimaki.id}`)
    try {
      if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel > .agents-button').tap()
      const panel = p.locator('.agents-panel')
      const tab = async (which: RegExp) => { await panel.getByRole('tab', { name: which }).tap(); await rest(p, panel.locator(':is(.ov-item, .run-row)')) }
      await tab(/^Waiting/)
      expect(await times(panel.locator(':is(.ov-item, .run-row)'), '.ov-title', '.ov-age')).toEqual([beside('Fix'), beside('Release notes for 2.4')])
      await tab(/^Failed/)
      expect(await times(panel.locator(':is(.ov-item, .run-row)'), '.ov-title', '.ov-age')).toEqual([beside('Move site to static hosting')])
      await tab(/^Today/)
      expect(await times(panel.locator(':is(.ov-item, .run-row)'), '.ov-title', '.ov-age')).toEqual([beside('Tidy the changelog')])
      expect(await times(panel.locator('.today-row'), '.today-title', '.today-time')).toEqual(['Fix', 'Fix the flaky gateway test', 'Move site to static hosting', 'Release notes for 2.4'].map(beside))
      await panel.getByRole('tab', { name: /^Asked/ }).tap()
      await rest(p, panel.locator('.asked-row'))
      const asked = await times(panel.locator('.asked-row'), '.asked-words', '.today-time')
      expect(asked.filter((row) => !LONG.startsWith(row.header))).toEqual([beside('Send the prices to Sam')])
      expect(await panel.locator('.asked-row', { hasText: LONG }).evaluate((row) => {
        // The words, not their box: that has room for marks over the letters.
        const words = row.querySelector('.asked-words')!, time = row.querySelector('.today-time')!.getBoundingClientRect(), run = document.createRange()
        run.selectNodeContents(words)
        const lines = [...run.getClientRects()], mid = (time.top + time.bottom) / 2
        return [lines.at(-1)!.top >= lines[0]!.bottom - 1, mid > lines[0]!.top && mid < lines[0]!.bottom, time.left >= words.getBoundingClientRect().right]
      }), 'two lines: the time is on the first, after them').toEqual([true, true, true])
      await tab(/^Running/)
      expect(await times(panel.locator('.run-row'), '.ov-title', '.ov-age')).toEqual([beside('Fix the flaky gateway test')])
    } finally { await p.context().close() }
    // A queued message: after who it is from, and that one's label.
    p = await open(`#/c/${thread}`, false)
    try {
      await p.locator('.chat-history .message').last().waitFor()
      await p.locator('.send-strip .strip-count').tap()
      const rows = p.locator('.wait-panel[data-open] .queue-row')
      await rest(p, rows)
      expect(await times(rows, '.queue-who, .queue-label', '.queue-ago')).toEqual([beside('agent'), beside('You')])
    } finally { await p.context().close() }
  }, 120_000)
