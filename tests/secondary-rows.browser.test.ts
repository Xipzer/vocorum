import { snowflake } from '../src/config.ts'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { dragRow, holdRow } from './hold-in-view.ts'

let f: Fold, note: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const thread = await f.demo.website.threads.create({ name: 'Archive notes review' })
  await thread.send(`<@${f.owner}> Review the archive notes`)
  await thread.send(`<@${f.owner}> Check the drawing`)
  await f.hub.search.flush()
  note = (await f.demo.kimaki.send('Look at the final preview')).id
  const buttons = ['once', 'always', 'reject'].map((kind, i) => ({ type: 2, custom_id: `permission_${kind}:demo`, label: ['Accept', 'Always allow', 'Deny'][i], style: [3, 2, 4][i] }))
  await f.demo.kimaki.send({ content: '⚠️ **Permission Required**\n**From:** `archive-preview`\n**Type:** `read`\n**Pattern:** `preview/notes.txt`', components: [{ type: 1, components: buttons }] } as never)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

async function phone(theme: string, size = { width: 320, height: 568 }) {
  const p = await f.page(size, { theme, chatFont: '24' }, { touch: true, ios: true })
  if (engine === 'webkit') await pairedEvents(f, p)
  const message = { id: note, channel_id: f.demo.kimaki.id, pinned: true, content: 'Look at the final preview', author: { id: snowflake(), username: 'ArchiveReviewAssistant' }, timestamp: '2024-09-18T12:44:05.000Z', attachments: [], embeds: [] }
  const bookmark = { message, channel: { id: message.channel_id, name: 'design-review', type: 0 }, saved_at: new Date().toISOString() }
  await p.route('**/client/channels/*/pins', r => r.fulfill({ json: { messages: [message] } }))
  await p.route('**/client/bookmarks', r => r.fulfill({ json: { bookmarks: [bookmark] } }))
  const calls: string[] = []
  await p.route(/\/client\/(?:uploads|interactions|mentions\/dismiss|bookmarks\/.*|channels\/\d+\/pins\/\d+)$/, r => {
    calls.push(r.request().method())
    return r.fulfill({ status: 409, json: { error: 'Fixture refused the action' } })
  })
  await f.go(p, `#/c/${message.channel_id}`)
  // Chat size alone doesn't enlarge the panel controls.
  await p.addStyleTag({ content: `:is(.pin .result-head b,.pin .result-head .num,.cm-place,.cm-server,.cm-time,.reminder-text,.reminder-when,.reminder-where,.share-file span,.approval-head b,.approval-from,.approval-actions button,.approval-code code,.notif-line,.notif-ago) { font-size:24px !important; line-height:1.2 !important }` })
  return { p, calls }
}

async function hit(button: Locator) {
  // Measure where the control rests: a sheet still sliding in (slow under load) is not there yet.
  await button.evaluate(async el => {
    const moving = document.getAnimations().filter(a => {
      const target = a.effect instanceof KeyframeEffect ? a.effect.target : null
      return a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime as number) && target instanceof Element && target.contains(el)
    })
    await Promise.allSettled(moving.map(a => a.finished))
    el.scrollIntoView({ block: 'center' })
  })
  expect(await button.evaluate(el => {
    // Whole px: WebKit rounds a point on a half one, and reads its neighbour's first.
    const b = el.getBoundingClientRect(), x = b.x + b.width / 2, y = Math.floor(b.y + b.height / 2)
    return [0, -21, 21].every(d => el.contains(document.elementFromPoint(x + d, y)) && el.contains(document.elementFromPoint(x, y + d)))
  })).toBe(true)
}

async function fits(row: Locator, selector: string) {
  expect(await row.evaluate((el, s) => {
    const r = el.getBoundingClientRect(), labels = [...el.querySelectorAll<HTMLElement>(s)]
    return labels.length > 0 && labels.every(label => {
      const b = label.getBoundingClientRect()
      return b.width > 0 && b.left >= r.left - 1 && b.right <= Math.min(innerWidth, r.right) + 1 && label.scrollWidth <= label.clientWidth + 1
    })
  }, selector)).toBe(true)
}

// On touch the row draws none of its actions: a drag across moves nothing and opens nothing, a hold
// opens them in the menu, and the row's hidden Actions button opens the same menu from the keyboard.
const face = (row: Locator) => row.locator('xpath=descendant-or-self::*[@data-hold]').first()
const menu = (p: Page) => p.locator('.sheet[role=menu]')
async function disclose(p: Page, row: Locator, name: string, labels: string) {
  const toggle = row.getByRole('button', { name: /^Actions for / }), action = menu(p).getByRole('menuitem', { name, exact: true })
  await fits(row, labels)
  expect(await row.getByRole('button', { name, exact: true }).count()).toBe(0)
  await hit(face(row))
  await dragRow(face(row), -110)
  await p.waitForTimeout(250)
  expect(await toggle.getAttribute('aria-expanded')).toBe('false')
  expect(await menu(p).count()).toBe(0)
  await holdRow(face(row))
  await menu(p).waitFor()
  expect(await toggle.getAttribute('aria-expanded')).toBe('true')
  await fits(row, labels)
  await hit(action)
  await p.keyboard.press('Alt+ArrowLeft')
  await expect.poll(() => menu(p).count()).toBe(0)
  expect(await toggle.getAttribute('aria-expanded')).toBe('false')
  await toggle.focus()
  await p.keyboard.press('Enter')
  await menu(p).waitFor()
  // The sheet may start on its only item or before it.
  if (!await action.evaluate(el => el === document.activeElement)) await p.keyboard.press('ArrowDown')
  expect(await action.evaluate(el => el === document.activeElement)).toBe(true)
  await hit(action)
  await p.keyboard.press('Escape')
  await expect.poll(() => menu(p).count()).toBe(0)
  expect(await toggle.evaluate(el => el === document.activeElement)).toBe(true)
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`Pinned author, date and Jump stay reachable beside Unpin disclosure, ${theme}`, async () => {
    const { p, calls } = await phone(theme)
    try {
      await p.locator('.chat-header .chat-title').tap()
      await p.getByRole('tab', { name: 'Pins' }).tap()
      const row = p.locator('.pin:not(.outlines *) .result-head'), jump = row.getByRole('button', { name: 'Jump to message' })
      await disclose(p, row, 'Unpin', 'b,.num')
      await hit(jump)
      await jump.tap()
      await p.locator(`#m-${note}.highlight`).waitFor()
      expect(calls).toEqual([])
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!behaviour)(`Inbox: saved controls and a compact group keep their labels, ${theme}`, async () => {
    const { p, calls } = await phone(theme)
    try {
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel > .inbox-button').tap()
      const panel = p.locator('.inbox-panel')
      // A phone's Inbox is Discord's Notifications page: bookmarks are a page its head opens, and
      // it has no Mentions page to group: its notification row keeps its labels, and its hold's actions take a finger.
      await panel.locator('.panel-head').getByRole('button', { name: 'Bookmarks', exact: true }).tap()
      const saved = panel.locator('.reminder-row')
      await fits(saved, 'time,.reminder-where')
      await holdRow(face(saved))
      for (const name of ['Remind Me', 'Remove Bookmark']) await hit(menu(p).getByRole('menuitem', { name, exact: true }))
      await p.keyboard.press('Escape')
      await panel.locator('.panel-back').first().tap()
      const row = panel.locator('.notif', { hasText: 'Review the archive notes' })
      await fits(row, '.notif-line,.notif-ago')
      expect(await row.locator('button:not(.hold-row-a11y)').count()).toBe(0)
      const open = row.locator('.notif-open'), b = (await open.boundingBox())!
      if (engine === 'chromium') {
        const c = await p.context().newCDPSession(p)
        await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + 20 }] })
        await p.waitForTimeout(700)
        await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await c.detach()
      } else await open.dispatchEvent('contextmenu')
      for (const name of ['Remove Notification', /^Mark (As Read|Unread)$/]) await hit(p.locator('.sheet-layer .sheet-item', { hasText: name }))
      await p.keyboard.press('Escape')
      await fits(row, '.notif-line,.notif-ago')
      expect(calls).toEqual([])
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!behaviour)(`Share to: only the deliberately removed file leaves the draft, ${theme}`, async () => {
    const { p, calls } = await phone(theme)
    const names = ['Archive notes.txt', 'Archive notes revision with unread figures and corrections.txt']
    try {
      await p.evaluate(async files => {
        const cache = await caches.open('vocorum-share')
        await cache.put('/share/meta', Response.json({ files: files.length, text: 'Keep this caption' }))
        for (const [i, name] of files.entries()) await cache.put(`/share/file/${i}`, new Response('Notes', { headers: { 'content-type': 'text/plain', 'x-name': encodeURIComponent(name) } }))
        location.hash = '#/share'
      }, names)
      const list = p.getByRole('list', { name: 'Attachments' }), rows = list.getByRole('listitem')
      await fits(rows.last(), 'span[title]')
      await disclose(p, rows.first(), 'Remove Attachment', 'span[title]')
      expect(await rows.count()).toBe(2)
      await holdRow(face(rows.first()))
      await menu(p).getByRole('menuitem', { name: 'Remove Attachment', exact: true }).tap()
      // A menu's choice runs once the Back that closes the menu has landed (Sheet.tsx), a moment later.
      await expect.poll(() => rows.allTextContents()).toEqual([names[1]])
      expect(await p.locator('.share-message textarea').inputValue()).toBe('Keep this caption')
      expect(calls).toEqual([])
    } finally { await p.context().close() }
  }, 40_000)

  test.skipIf(!behaviour)(`Permission prompt keeps all decisions directly reachable, ${theme}`, async () => {
    const { p, calls } = await phone(theme)
    try {
      const card = p.locator('.approval.open')
      await fits(card, '.approval-head b,.approval-from,code')
      for (const name of ['Accept', 'Always allow', 'Deny', 'Copy']) await hit(card.getByRole('button', { name, exact: true }))
      expect(calls).toEqual([])
    } finally { await p.context().close() }
  }, 40_000)
}
