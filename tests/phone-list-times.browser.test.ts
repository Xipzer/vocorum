// On a phone the time of every row of ours stands straight after the words before it, on their line, never
// alone at the row's far end. Agents, Dashboard and Queue rows are measured in
// row-times; here is every other list. Notifications and Messages are Discord's own: the time ends the line.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const said = await f.demo.website.send(`<@${f.owner}> the harbour survey is ready for review.`)
  const second = await f.demo.kimaki.send('The archive import finished without a fault.')
  const t = await f.demo.kimaki.threads.create({ name: 'Check the archive reports' })
  await t.send('The first report is in.')
  // One with a line of text, and the one above without.
  const starter = await f.demo.kimaki.send('Read the harbour notes before the meeting.')
  await (await starter.startThread({ name: 'Harbour notes' })).send('Read.')
  await f.hub.search.flush()
  const owner = await pairedDevice(f.hub, 'phone-times')
  const ok = async (path: string, init: Parameters<typeof owner.json>[1]) => owner.json(path, init)
  await ok(`/client/bookmarks/${f.demo.website.id}/${said.id}`, { method: 'PUT' })
  const soon = Date.now() + 7_200_000
  await ok('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: f.demo.kimaki.id, message_id: second.id, at: soon } })
  await ok('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: f.demo.kimaki.id, content: 'Start the nightly import, please.', at: soon } })
}, 180_000)
afterAll(async () => { if (f) await f.stop() })

/** Every time in a row: how far after the words (or mark) before it on its line; 0 when it starts the line. */
const times = (rows: Locator) => rows.evaluateAll((all) => all.flatMap((row) => {
  const at = /^(now|\d+\s?(s|m|h|d|w|mo|y)( ago)?|just now|(today|tomorrow|yesterday)?,?( at)? ?\d{1,2}:\d{2}|yesterday|\d{1,2} \w{3}( \d{4})?|\w{3} \d{1,2}:\d{2})$/i
  const words: Array<{ text: string; box: DOMRect }> = []
  const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent!.trim()) continue
    const r = document.createRange(); r.selectNodeContents(n)
    for (const box of r.getClientRects()) if (box.width > 1 && box.height > 1) words.push({ text: n.textContent!.trim(), box })
  }
  for (const s of row.querySelectorAll('svg, .avatar')) { const box = s.getBoundingClientRect(); if (box.width > 1) words.push({ text: '', box }) }
  return words.filter((w) => at.test(w.text)).map((w) => {
    const mid = w.box.top + w.box.height / 2
    const before = words.filter((o) => o !== w && mid > o.box.top && mid < o.box.bottom && o.box.right <= w.box.left + 1)
    return { time: w.text, after: before.length ? Math.round(w.box.left - Math.max(...before.map((o) => o.box.right))) : 0 }
  })
}))
const settled = (p: Page) => p.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished))).then(() => p.waitForTimeout(300))

const inbox = async (p: Page) => {
  await p.getByRole('button', { name: 'Channels' }).first().tap()
  await p.locator('.user-panel .inbox-button').tap()
}
const lists: Array<[string, (p: Page) => Promise<Locator>]> = [
  ['Bookmarks', async (p) => { await inbox(p); await p.getByRole('button', { name: 'Bookmarks' }).tap(); return p.locator('.reminder-row') }],
  ['Reminders', async (p) => { await inbox(p); await p.getByRole('button', { name: 'Reminders' }).tap(); return p.locator('.reminder-row') }],
  ['Scheduled', async (p) => { await p.getByRole('button', { name: 'Channels' }).first().tap(); await p.locator('.user-panel > .agents-button').tap(); await p.getByRole('tab', { name: /^Scheduled/ }).tap(); return p.locator('.reminder-row') }],
  ['Threads', async (p) => {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator(`.sidebar [data-nav="${f.demo.kimaki.id}"]`).first().dispatchEvent('contextmenu')
    const threads = p.locator('.sheet-layer').getByRole('menuitem', { name: 'Threads', exact: true })
    // Drawn up first: the sheet opens part way.
    await threads.focus()
    await p.waitForTimeout(700)
    await threads.tap()
    return p.locator('.threads-panel .panel-thread')
  }],
  ['Search', async (p) => { await p.getByRole('button', { name: /^Search/ }).first().tap(); await p.locator('.search-page-field input').fill('archive import'); await p.getByRole('tab', { name: /^Messages/ }).tap(); return p.locator('.result') }],
]
for (const [name, open] of lists)
  test.skipIf(!ready)(`${name} on a phone: the time stands straight after the words before it`, async () => {
    const p = await f.page('phone', { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const rows = await open(p)
      await rows.first().waitFor()
      await settled(p)
      if (stills) await still(p, `phone-times-${name.toLowerCase()}`)
      const found = await times(rows)
      expect(found.length).toBeGreaterThan(0)
      expect(found.filter((t) => t.after > 12)).toEqual([])
      if (name === 'Threads') expect(await rows.evaluateAll((all) => all.map((row) => {
        const box = (at: string) => row.querySelector(at)?.getBoundingClientRect()
        const title = box('.link-title b')!, when = box('.result-where')!, words = row.querySelector('.ov-line'), run = document.createRange()
        // Its words, not its box: that has room for marks over the letters.
        if (words) run.selectNodeContents(words)
        const line = words && run.getBoundingClientRect()
        return { under: Math.round(when.top - title.bottom) <= 4 && when.top >= title.bottom - 1, left: Math.round(when.left - title.left), text: line ? line.top >= when.bottom - 1 : null }
      }))).toEqual(expect.arrayContaining([{ under: true, left: 0, text: null }, { under: true, left: 0, text: true }]))
    } finally { await p.context().close() }
  }, 60_000)
