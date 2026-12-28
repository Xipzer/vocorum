// A touch row's one or two most used actions stand on the row as buttons a finger reaches (44pt), and
// the hold menu keeps them with the rest (HoldRow's `quick`). The rows
// that have them: Agents Waiting, Failed and Today's unopened ones (Dismiss, the one row and its one action), a bookmark (Remind Me, Remove Bookmark), a reminder
// (Cancel Reminder), a scheduled message (Cancel Message), a queued prompt (Delete, and Edit before it
// on his own message), a job (Cancel Job), a recent search and a shared attachment (Remove). The other
// rows have none: a Running row (it has Stop), and every kind that is Discord's own, which a
// hold alone opens: a channel, a thread, a direct message, a message, a notification, a member.

import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { backToList, behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, waitFor } from './helpers.ts'
import { holdRow } from './hold-kit.ts'
import { searchServer } from './whole-server-search.ts'

let f: Fold
let thread = ''
let mine = ''
let owner: Awaited<ReturnType<typeof pairedDevice>>
const NOW = new Date().toISOString()

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Check the archive reports' })
  thread = t.id
  const send = async (route: string, body: unknown, method = 'PUT') => {
    const r = await fetch(`${f.origin}/hub/${route}`, { method, headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (r.status !== 200) throw new Error(`${route}: ${r.status} ${await r.text()}`)
  }
  await send('hello', { features: ['delivery'] }, 'POST')
  await waitFor(() => f.hub.sessions.summaryOf(thread)?.sendChoice === true)
  await send(`jobs/${thread}/check-1`, { label: 'Reviewing the archive', value: 69, max: 633, unit: 'records', cancellable: true, run_id: 'quick_marks_run_00001', at: 1, message_id: (await t.send('Report')).id })
  owner = await pairedDevice(f.hub, 'quick-marks')
  // The queue: a message he wrote himself (it can be edited), then an agent's.
  mine = (await owner.json(`/client/channels/${thread}/messages`, { method: 'POST', json: { content: 'Check the numbers for section one before the review' } })).id
  await send(`queues/${thread}`, { seq: 1, merge_auto: true, sleep: null, left: [], items: [
    { id: 'q-mine', messageId: mine, queuedAt: Date.now() - 60_000 },
    { id: 'q-agent', from: { kind: 'agent', name: 'Relay (Bridge)' }, text: 'Check the numbers for section two', queuedAt: Date.now() },
  ] })
  const saved = await f.demo.website.send(`<@${f.owner}> The build box is back`)
  await owner.fetch(`/client/bookmarks/${f.demo.website.id}/${saved.id}`, { method: 'PUT' })
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: f.demo.kimaki.id, at: Date.now() + 86_400_000, content: 'Renew the certificate' } })
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: f.demo.website.id, at: Date.now() + 2 * 86_400_000, content: 'Post the weekly numbers' } })
  await f.hub.events.flush()
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

const sessions = [
  { id: '8001', title: 'Fix the flaky gateway test', machine: 'Studio', state: 'busy', since: NOW },
  { id: '8002', title: 'Release notes for 2.4', machine: 'Studio', state: 'waiting', since: NOW, question: 'Which version name?' },
  { id: '8003', title: 'Move site to static hosting', machine: 'Studio', state: 'failed', since: NOW },
  { id: '8004', title: 'Tidy the changelog', machine: 'Studio', state: 'done', since: new Date(Date.now() - 2 * 86_400_000).toISOString(), lastMessageId: '123456789012345678' },
]

// A row's quick buttons (read until they are so: a panel or a dialog that slides in has its rows where they
// rest a moment later): each one's action and name, its size, whether a finger 20px off its middle sideways,
// and up and down as far as its row goes, still lands on it, whether it is in the window, and whether it stands clear of every word of the row.
const quick = (row: Locator) => row.locator('.hold-row-quick > button').evaluateAll((all) => all.map((el) => {
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  const own = (dx: number, dy: number) => el.contains(document.elementFromPoint(x + dx, y + dy))
  // Up and down it has its row: to the row's own edge, 20px at most (rows under 44px tile at their edges).
  const edge = el.closest('.hold-row')!.getBoundingClientRect(), up = Math.min(20, Math.floor(y - edge.top) - 1), down = Math.min(20, Math.floor(edge.bottom - y) - 1)
  const words = [...el.closest('.hold-row')!.querySelectorAll(':scope > .hold-row-content *')].filter((w) => w.children.length === 0 && (w.textContent ?? '').trim() && w.getClientRects().length > 0)
  // Its words themselves, as far as they show: a line under a card's button may have the card's whole width.
  const over = words.filter((w) => {
    const box = w.getBoundingClientRect(), of = document.createRange()
    of.selectNodeContents(w)
    return [...of.getClientRects()].some((b) => b.width > 0 && b.left < r.right - 0.5 && r.left < Math.min(b.right, box.right) - 0.5 && b.top < r.bottom - 0.5 && r.top < b.bottom - 0.5)
  })
  return { action: el.getAttribute('data-action'), name: el.getAttribute('aria-label'), size: [Math.round(parseFloat(getComputedStyle(el, '::before').width)), Math.round(parseFloat(getComputedStyle(el, '::before').height))], touch: [Math.round(r.width), Math.round(r.height) === (el.closest('[data-card]') ? 44 : Math.min(44, Math.round(edge.height)))], reach: own(0, -up) && own(0, down) && own(-20, 0) && own(20, 0), inView: r.right <= innerWidth + 0.5 && r.left >= 0, over: over.map((w) => (w.textContent ?? '').trim().slice(0, 30)) }
}))
// `box`: the button as drawn (its `::before`), its glyph and 6px round it, by the row's text: 28 on a row of 15 or
// 16px words, 26 on one of 12 to 14 (HoldRow). `touch`: the button itself is the reach, not drawn: 44 wide and as tall
// as its row, 44 at most, so rows under 44 tile at their edges; on a card, whose edge is further out than its row, 44.
const button = (action: string, name: string, box: 26 | 28) => ({ action, name, size: [box, box], touch: [44, true], reach: true, inView: true, over: [] })
const menuItems = (p: Page) => p.locator('.sheet-layer .sheet-item').allInnerTexts().then((all) => all.map((t) => t.trim()))
const tapQuick = (row: Locator, action: string) => row.locator(`.hold-row-quick > button[data-action="${action}"]`).tap()

for (const [name, size] of [['a phone', { width: 390, height: 844 }], ['an iPad', { width: 820, height: 1180 }]] as const)
  test.skipIf(!behaviour)(`${name}: the rows with quick actions show them, 44pt and clear of the words, and the hold menu keeps them`, async () => {
    const phone = size.width < 768
    // `agents`: the Agents lists are given to the page as the hub's answer (the hub's own keeps the thread's queue and job).
    const open = async (hash = `#/c/${f.demo.kimaki.id}`, drawer = true, agents = false) => {
      const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
      if (agents) await p.route('**/client/overview*', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 1, waiting: 1, failed: 1 }], sessions } }))
      await f.go(p, hash)
      if (phone && drawer) await backToList(p)
      return p
    }
    // Agents: Waiting, Failed and what Today has from before today have Dismiss; a Running row has none; a scheduled message has Cancel Message.
    let p = await open(undefined, true, true)
    try {
      await p.locator('.user-panel > .agents-button').tap()
      const panel = p.locator('.agents-panel')
      const rows = panel.locator('.hold-row[data-hold]')
      for (const tab of [/^Waiting/, /^Failed/, /^Today/]) {
        await panel.getByRole('tab', { name: tab }).tap()
        await rows.first().waitFor()
        await expect.poll(() => quick(rows.first()), { message: String(tab) }).toEqual([button('dismiss', 'Dismiss', 26)])
      }
      await panel.getByRole('tab', { name: /^Running/ }).tap()
      await rows.first().waitFor()
      expect(await panel.locator('.hold-row-quick').count()).toBe(0)
      await panel.getByRole('tab', { name: /^Scheduled/ }).tap()
      const scheduled = panel.locator('.reminder-row.scheduled .hold-row[data-hold]').first()
      await scheduled.waitFor()
      await expect.poll(() => quick(scheduled)).toEqual([button('cancel', 'Cancel Message', 26)])
      // A cancelled message is gone for good: the button asks first, and put away it cancels nothing.
      await tapQuick(scheduled, 'cancel')
      await p.locator('.sheet-layer').getByText('Cancel this message?').waitFor()
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      expect(await panel.locator('.reminder-row.scheduled').count()).toBe(1)
      // The hold menu still has what the button does.
      await panel.getByRole('tab', { name: /^Waiting/ }).tap()
      await holdRow(rows.first())
      await p.locator('.sheet-layer .sheet-item').first().waitFor()
      expect(await menuItems(p)).toContain('Dismiss')
    } finally { await p.context().close() }
    // The Inbox: a Notifications row is Discord's own (none); a bookmark and a reminder have theirs.
    p = await open()
    try {
      await p.locator('.user-panel > .inbox-button').tap()
      const inbox = p.locator('.inbox-panel')
      await inbox.locator('.notif').first().waitFor()
      expect(await inbox.locator('.hold-row-quick').count()).toBe(0)
      const go = async (what: string) => {
        const direct = inbox.getByRole('button', { name: what, exact: true })
        if (await direct.count()) return direct.first().tap()
        await inbox.getByRole('button', { name: 'More' }).first().tap()
        await p.locator('.sheet-layer .sheet-item', { hasText: what }).tap()
      }
      await go('Bookmarks')
      const saved = inbox.locator('.hold-row[data-hold]').first()
      await saved.waitFor()
      await expect.poll(() => quick(saved)).toEqual([button('remind', 'Remind Me', 26), button('remove', 'Remove Bookmark', 26)])
      // Remove Bookmark is the filled bookmark, the glyph a bookmarked message's own menu has for it: it reads as
      // "this is kept, a tap lets it go", not as the outline that asks to keep one.
      expect(await saved.locator('.hold-row-quick > button[data-action="remove"] svg').evaluate((g) => getComputedStyle(g).fill !== 'none' || [...g.querySelectorAll('path')].some((d) => getComputedStyle(d).fill !== 'none'))).toBe(true)
      // A reminder of this window's own, to cancel.
      await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: f.demo.kimaki.id, at: Date.now() + 3_600_000, content: `Water the trays, ${name}` } })
      await f.hub.events.flush()
      await inbox.locator('.panel-back').first().tap()
      await go('Reminders')
      const reminder = inbox.locator('.hold-row[data-hold]', { hasText: `Water the trays, ${name}` })
      await reminder.waitFor()
      await expect.poll(() => quick(reminder)).toEqual([button('cancel', 'Cancel Reminder', 26)])
      // A cancelled reminder is gone for good: the button asks first; answered, the reminder goes.
      await tapQuick(reminder, 'cancel')
      await p.locator('.sheet-layer').getByText('Cancel this reminder?').waitFor()
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      expect(await reminder.count()).toBe(1)
      await tapQuick(reminder, 'cancel')
      await p.locator('.sheet-layer .sheet-answer', { hasText: 'Cancel Reminder' }).tap()
      await reminder.waitFor({ state: 'detached' })
      expect(await inbox.locator('.hold-row[data-hold]', { hasText: 'Renew the certificate' }).count()).toBe(1)
    } finally { await p.context().close() }
    // The wait panel: a job has Cancel Job; his own queued message has Edit and Delete, an agent's Delete alone.
    p = await open(`#/c/${thread}`, false)
    try {
      await p.locator('.strip-count').first().tap()
      const panel = p.locator('.wait-panel[data-open]')
      // The words of a job and of a queued message are 15px on a phone and 14px on an iPad, and their buttons follow them.
      const queued = phone ? 28 : 26
      await panel.locator('.queue-row').first().waitFor()
      await expect.poll(() => quick(panel.locator('.job-hold').first())).toEqual([button('cancel', 'Cancel Reviewing the archive', queued)])
      const own = panel.locator('.queue-row .hold-row[data-hold]').nth(0), agents = panel.locator('.queue-row .hold-row[data-hold]').nth(1)
      await own.getByText('Check the numbers for section one').waitFor()
      await expect.poll(() => quick(own)).toEqual([button('edit', 'Edit', queued), button('remove', 'Delete', queued)])
      await expect.poll(() => quick(agents)).toEqual([button('remove', 'Delete', queued)])
      // Two buttons on a phone's row still leave its words a line to be read in.
      expect(await own.locator('.queue-text').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBeGreaterThanOrEqual(120)
      // Delete asks first, as from the menu, and the menu has both.
      await tapQuick(own, 'remove')
      await p.locator('.sheet-layer').getByText('Delete from queue?').waitFor()
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      await holdRow(own)
      await p.locator('.sheet-layer .sheet-item').first().waitFor()
      expect(await menuItems(p)).toEqual(['Copy Text', 'Edit', 'Delete'])
      await p.keyboard.press('Escape')
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      // Edit opens the message it stands for.
      await tapQuick(own, 'edit')
      const editor = p.locator(`.composer[data-edit] textarea, #m-${mine} .edit-box textarea`)
      await editor.waitFor()
      expect(await editor.inputValue()).toBe('Check the numbers for section one before the review')
    } finally { await p.context().close() }
    // Discord's own kinds have none: the channels and threads of the list, the direct messages, a chat's messages, its members and its threads.
    p = await open()
    try {
      const none = async (rows: string) => {
        await p.locator(rows).first().waitFor()
        expect(await p.locator('.hold-row-quick').count(), rows).toBe(0)
      }
      await none('.sidebar .channel')
      await p.locator('.rail-item[aria-label="Direct Messages"]').first().tap()
      await none('.dm-list')
    } finally { await p.context().close() }
    p = await open(`#/c/${f.demo.kimaki.id}`, false)
    try {
      await p.locator('.chat-history .message').first().waitFor()
      expect(await p.locator('.hold-row-quick').count(), 'messages').toBe(0)
      await p.locator('.chat-header .chat-title').first().tap()
      const page = p.locator('.channel-panel')
      await page.locator('.member').first().waitFor()
      expect(await p.locator('.hold-row-quick').count(), 'members').toBe(0)
      await page.getByRole('tab', { name: 'Threads' }).tap()
      await page.getByText('Check the archive reports').first().waitFor()
      expect(await p.locator('.hold-row-quick').count(), 'threads').toBe(0)
    } finally { await p.context().close() }
    // A job alone in the panel is its last row, just over the count the panel closes by: Cancel keeps its whole reach.
    {
      const t = await f.demo.kimaki.threads.create({ name: `Only a job, ${name}` })
      const report = await t.send('Report')
      const r = await fetch(`${f.origin}/hub/jobs/${t.id}/only`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Counting the records', message_id: report.id, run_id: `only_${report.id}`, at: 1, value: 7, max: 16, cancellable: true }) })
      expect(r.status).toBe(200)
      p = await open(`#/c/${t.id}`, false)
      try {
        await p.locator('.chat-history .message').last().waitFor()
        await p.locator('.send-strip .strip-count').tap()
        const job = p.locator('.wait-panel[data-open] .job-hold').first()
        await job.waitFor()
        await expect.poll(() => quick(job)).toEqual([button('cancel', 'Cancel Counting the records', phone ? 28 : 26)])
        // Cancel Job is costly too (it acts on a machine): in the menu a hold opens, its item carries that mark, so a
        // keyboard that opens the menu never starts on it. The marks are of one action.
        await holdRow(job)
        const item = p.locator('.sheet-layer .sheet-item', { hasText: 'Cancel Job' })
        await item.waitFor()
        expect(await item.getAttribute('data-costly')).toBe('')
        await p.keyboard.press('Escape')
        await p.locator('.sheet-layer').waitFor({ state: 'detached' })
        // A cancelled job is gone for good: a tap on the quick button asks first and sends nothing; the answer sends
        // one request, and the row says so.
        const asked: unknown[] = []
        p.on('request', (q) => { if (q.method() === 'POST' && q.url().includes(`/threads/${t.id}/jobs/`)) asked.push(q.postDataJSON()) })
        await tapQuick(job, 'cancel')
        await p.locator('.sheet-layer').getByText('Cancel this job?').waitFor()
        expect(asked).toEqual([])
        const answer = p.locator('.sheet-layer .sheet-answer', { hasText: 'Cancel Job' })
        expect(await answer.getAttribute('data-costly')).toBe('')
        await answer.tap()
        await p.locator('.wait-panel[data-open] .waiting-jobs').locator('.job-cancel [data-on]').waitFor()
        expect(asked).toEqual([{ run_id: `only_${report.id}` }])
      } finally { await p.context().close() }
    }
    // A recent search: Remove takes that one away and leaves the other.
    p = await open(`#/c/${f.demo.kimaki.id}`, false)
    try {
      const key = await p.evaluate(async () => { const s = await (await fetch('/client/state')).json(); return `recent-searches:${s.bot.id}:${s.device.id}:${s.me.id}` })
      await p.evaluate(({ key }) => localStorage.setItem(key, JSON.stringify(['flamingo feathers', 'heron'])), { key })
      await searchServer(p)
      const recent = p.locator('.search-recent', { hasText: 'flamingo feathers' })
      await recent.waitFor()
      await expect.poll(() => quick(recent)).toEqual([button('remove', 'Remove flamingo feathers', 28)])
      await tapQuick(recent, 'remove')
      await recent.waitFor({ state: 'detached' })
      expect(await p.locator('.search-recent').count()).toBe(1)
    } finally { await p.context().close() }
    // A shared attachment: Remove takes that file out of what is sent.
    p = await open(`#/c/${f.demo.thread.id}`, false)
    try {
      await p.evaluate(async () => {
        const c = await caches.open('vocorum-share')
        for (const [i, bytes] of ['notes A', 'notes B'].entries()) await c.put(`/share/file/quick/${i}`, new Response(bytes, { headers: { 'x-name': `notes-${i + 1}.txt`, 'content-type': 'text/plain' } }))
        await c.put('/share/meta', Response.json({ id: 'quick', text: '', files: 2 }))
        location.hash = '#/share'
      })
      const files = p.locator('.modal.share .share-attachment')
      await files.first().waitFor()
      await expect.poll(() => quick(files.first())).toEqual([button('remove', 'Remove notes-1.txt', 26)])
      await tapQuick(files.first(), 'remove')
      await expect.poll(() => files.count()).toBe(1)
      await expect.poll(() => quick(files.first())).toEqual([button('remove', 'Remove notes-2.txt', 26)])
    } finally { await p.context().close() }
  }, 180_000)
