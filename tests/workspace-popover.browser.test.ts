// The Workspace popover (phase 0 of the rebuild): a thread's Markdown, PDF, pictures and tables
// open one at a time in a popover over the chat, never a column. Panel at the chat's right edge
// (clear of the message box, resized by its left edge, the width kept per kind), Cover over the
// chat and Activity, Full screen with Escape stepping down; on a phone a bottom sheet at 40%, 90%
// and full. Only his click opens it; the address holds the item. FOLD_SHOTS takes the stills of
// the walk at 1440, 3840 and 390 instead (fold-kit.ts).

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { AttachmentBuilder, type Message, type ThreadChannel } from 'discord.js'
import type { CDPSession, Page } from 'playwright-core'
import { behaviour, engine, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
let work: ThreadChannel
const sent: Record<string, Message> = {}
const BIG = { width: 3840, height: 2160 }
const DESK = { width: 1440, height: 900 }

const report = [
  '# Release report',
  '',
  'All **three** jobs finished. The importer now matches the old output on every table.',
  '',
  '| Job | Time | Result |',
  '| --- | ---: | --- |',
  '| build | 4.1 min | passed |',
  '| tests | 9.8 min | passed |',
  '| deploy | 0.7 min | passed |',
  '',
  '## Next',
  '- watch the first nightly run',
  '- remove the old importer once a week has passed',
  ...Array.from({ length: 24 }, (_, i) => `- note ${i + 1}: checked table ${i + 1} against the old output`),
].join('\n')
const csv = ['table,rows,old rows,match', ...Array.from({ length: 30 }, (_, i) => `table_${String(i + 1).padStart(2, '0')},${1000 + i * 37},${1000 + i * 37},yes`)].join('\n')

// A one-page PDF with a line of text, written by hand.
function pdf(text: string) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>']
  const stream = `BT /F1 28 Tf 72 700 Td (${text}) Tj ET BT /F1 14 Tf 72 660 Td (Importer: every table matches the old output.) Tj ET`
  objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const at: number[] = []
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out)
}
const image = (name: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../docs/images', name))

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Port the importer' })
  for (let i = 1; i <= 8; i++) await work.send(`Ported table ${i} of the importer; its rows match the old output.`)
  sent.hero1 = await work.send({ content: 'The overview before.', files: [new AttachmentBuilder(image('overview.png'), { name: 'hero.png' })] })
  sent.pdf = await work.send({ content: 'Release notes.', files: [new AttachmentBuilder(pdf('Release notes'), { name: 'release-notes.pdf' })] })
  sent.csv = await work.send({ content: 'Row counts per table.', files: [new AttachmentBuilder(Buffer.from(csv), { name: 'row-counts.csv' })] })
  sent.hero2 = await work.send({ content: 'The overview after.', files: [new AttachmentBuilder(image('dms.png'), { name: 'hero-2.png' })] })
  sent.md = await work.send({ content: 'Report attached.', files: [new AttachmentBuilder(Buffer.from(report), { name: 'report.md' })] })
  await work.send('Done: the report, the notes, the counts and the overview are above.\n-# *kimaki ⋅ main ⋅ 4m 12s ⋅ 9% ⋅ claude-opus-5-5*')
  await f.hub.sessions.recompute(work.id)
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
const rect = (p: Page, sel: string) => p.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } })
const hashOf = (p: Page) => p.evaluate(() => location.hash)
async function openThread(p: Page) {
  await f.go(p, `#/c/${work.id}`)
  await p.locator('.app > .chat .composer textarea').waitFor()
  await p.locator('.message', { hasText: 'Done: the report' }).waitFor()
}
const menuItem = (p: Page, name: string) => p.locator('.sheet-item', { hasText: name }).first()

test.skipIf(!behaviour)('a message\u2019s own bar stands left of the Panel, whole; with too little of the chat left it is not there', async () => {
  const p = await f.page(DESK)
  try {
    await openThread(p)
    const message = p.locator('.app > .chat .message', { hasText: 'Done: the report' }), bar = message.locator('.message-actions')
    const over = async () => {
      const r = (await message.boundingBox())!
      await p.mouse.move(r.x + 90, r.y + r.height - 12)
      await bar.waitFor({ state: 'attached' })
      return { bar: await rect(p, '.app > .chat .message-actions'), shown: await bar.evaluate((el) => getComputedStyle(el).visibility) }
    }
    const free = await over()
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop(p).waitFor()
    for (const held of [false, true]) {
      if (held) await p.keyboard.down('Shift')
      const at = await over(), panel = await rect(p, '.workspace-pop'), chat = await rect(p, '.app > .chat')
      expect(at.shown).toBe('visible')
      expect(at.bar.right).toBeLessThanOrEqual(panel.left)
      expect(at.bar.right).toBeGreaterThan(panel.left - 40)
      expect(at.bar.left).toBeGreaterThan(chat.left)
    }
    await p.keyboard.up('Shift')
    // Drawn over all but a strip.
    await p.locator('.wsp-resize').focus()
    await p.keyboard.press('End')
    for (let i = 0; i < 14; i++) await p.keyboard.press('ArrowRight')
    expect((await over()).shown).toBe('hidden')
    await p.keyboard.press('Home')
    expect((await over()).shown).toBe('visible')
    await p.keyboard.press('Escape')
    await pop(p).waitFor({ state: 'detached' })
    expect((await over()).bar.right).toBe(free.bar.right)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('desktop: opens only on his click, as a Panel over the chat clear of the message box, then Cover, Full screen and back', async () => {
  const p = await f.page(DESK)
  await openThread(p)
  await p.waitForTimeout(400)
  expect(await pop(p).count()).toBe(0)
  const chatBefore = await rect(p, '.app > .chat')
  await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
  await pop(p).waitFor()
  // The newest file is shown, and the address names it.
  await pop(p).locator('.look-doc h1', { hasText: 'Release report' }).waitFor()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=report.md@1`)
  // Nothing under it moved.
  expect(await rect(p, '.app > .chat')).toEqual(chatBefore)
  // Panel: 8px inside the chat's right edge and under its header (whose buttons stay in reach),
  // clamp(420, 45%, 960) wide, above the message box and its line.
  const chat = chatBefore
  const header = await rect(p, '.app > .chat .chat-header')
  const box = await rect(p, '.workspace-pop')
  expect(Math.round(chat.right - box.right)).toBe(8)
  expect(Math.round(box.top - header.bottom)).toBe(8)
  expect(Math.round(box.width)).toBe(Math.round(Math.min(960, Math.max(420, chat.width * 0.45))))
  const footer = await p.locator('.app > .chat .footer').evaluate((el) => Math.min(el.getBoundingClientRect().top, ...[...el.querySelectorAll(':scope > .status-line')].map((s) => s.getBoundingClientRect().top)))
  expect(box.bottom).toBeLessThanOrEqual(footer - 8 + 0.5)
  // The message box beside it still takes typing and a click.
  const draft = p.locator('.app > .chat .composer textarea')
  await draft.click()
  await draft.fill('Still typing beside the Workspace')
  expect(await draft.inputValue()).toBe('Still typing beside the Workspace')
  expect(await pop(p).count()).toBe(1)

  // The title is a menu of the thread's files, newest first, with who and when; picking one shows it.
  await pop(p).locator('.wsp-title').click()
  const labels = await p.locator('.sheet-item .sheet-item-text').allTextContents()
  expect(labels.join('|')).toMatch(/report\.md.*hero-2\.png.*row-counts\.csv.*release-notes\.pdf/)
  await menuItem(p, 'row-counts.csv').click()
  // The CSV's own table, by a heading only it has: the report shown until now has a table too, so
  // "a table" is there before the choice has been drawn, and the rows were then counted in between
  // (none, once in WebKit on a busy machine). The count is waited for, as the file is read after.
  await pop(p).getByRole('columnheader', { name: 'old rows' }).waitFor()
  await expect.poll(() => pop(p).locator('tbody tr').count()).toBe(30)
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=row-counts.csv@1`)
  // Back in the menu returns to the file before.
  await pop(p).locator('.wsp-title').click()
  await menuItem(p, 'Back').click()
  await pop(p).locator('.look-doc h1', { hasText: 'Release report' }).waitFor()

  // Pictures: the item holds both versions, the newest shown.
  await pop(p).locator('.wsp-title').click()
  await menuItem(p, 'hero-2.png').click()
  await pop(p).locator('img.look-image').waitFor()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=hero.png@2`)
  await pop(p).getByText('v2/2').waitFor()
  // With the version and compare tools in a 497px header, the name is still whole.
  expect(await pop(p).locator('.wsp-title .look-name').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)

  // A reload comes back to the same file and version.
  await pop(p).getByRole('button', { name: 'Older version' }).click()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=hero.png@1`)
  await p.reload()
  await pop(p).getByText('v1/2').waitFor()

  // Cover: over the whole chat. Double-click on the header goes back to Panel.
  await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
  await expect.poll(async () => (await rect(p, '.workspace-pop')).width).toBe(chat.width - 16)
  const cover = await rect(p, '.workspace-pop')
  expect([cover.left - chat.left, cover.top - header.bottom, chat.bottom - cover.bottom].map(Math.round)).toEqual([8, 8, 8])
  await pop(p).locator('.wsp-head').dispatchEvent('dblclick')
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).width)).toBe(Math.round(box.width))
  await pop(p).locator('.wsp-head').dispatchEvent('dblclick')
  await expect.poll(async () => (await rect(p, '.workspace-pop')).width).toBe(chat.width - 16)

  // Full screen: the window. Escape steps down to Cover, then Panel, then closes.
  await pop(p).getByRole('button', { name: 'Full screen' }).click()
  await expect.poll(() => rect(p, '.workspace-pop')).toEqual({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 })
  await p.keyboard.press('Escape')
  await expect.poll(async () => (await rect(p, '.workspace-pop')).width).toBe(chat.width - 16)
  await p.keyboard.press('Escape')
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).width)).toBe(Math.round(box.width))
  await p.keyboard.press('Escape')
  await pop(p).waitFor({ state: 'detached' })
  expect(await hashOf(p)).toBe(`#/c/${work.id}`)
  await p.context().close()
}, 90_000)

// The Windows app draws its own title bar over the window's top 32px: Full screen is the window
// under it (the bound every window layer reads, --window-top), its header and Exit in reach.
for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!ready)(`desktop app on Windows, ${theme}: Full screen starts under the title bar, its header and Exit in reach`, async () => {
    const p = await f.page(DESK, theme === 'dark' ? { theme: 'dark' } : {}, { windows: true })
    await openThread(p)
    const bar = await rect(p, '.titlebar')
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
    await pop(p).locator('.look-doc h1', { hasText: 'Release report' }).waitFor()
    await pop(p).getByRole('button', { name: 'Full screen' }).click()
    const exit = pop(p).getByRole('button', { name: 'Exit full screen' })
    await exit.waitFor()
    await p.waitForTimeout(300)
    if (stills) await still(p, `ws-app-full-${theme}`)
    const box = await rect(p, '.workspace-pop')
    expect(bar.bottom).toBe(32)
    expect(box.top).toBe(bar.bottom)
    expect(box.bottom).toBe(900)
    // Nothing of its header is under the title bar: a click on Exit reaches Exit.
    const head = await rect(p, '.workspace-pop .panel-head')
    expect(head.top).toBeGreaterThanOrEqual(bar.bottom)
    const hit = await exit.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) })
    expect(hit).toBe(true)
    await exit.click()
    await expect.poll(() => exit.count()).toBe(0)
    await p.context().close()
  }, 60_000)

test.skipIf(!behaviour)('desktop: the left edge resizes the Panel, kept per kind; files open from the chat; Activity stays at 3840', async () => {
  const p = await f.page(BIG)
  await openThread(p)
  const chat = await rect(p, '.app > .chat')
  // "Open in Workspace" on the PDF in the chat.
  await p.locator(`#m-${sent.pdf!.id}`).getByRole('button', { name: 'Open in Workspace' }).click()
  await pop(p).locator('.wsp-body.look-pdf').waitFor()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=release-notes.pdf@1`)
  // The app draws the pages itself (PdfPages, pdf.js), so a hub from before PDFs were shown in place,
  // which sends the file as a download, shows it too, and the browser and the apps alike.
  const file = '**/attachments/*/release-notes.pdf*'
  const again = async () => { await pop(p).getByRole('button', { name: 'Close', exact: true }).click(); await p.locator(`#m-${sent.pdf!.id}`).getByRole('button', { name: 'Open in Workspace' }).click(); await pop(p).locator('.wsp-body.look-pdf').waitFor() }
  const drawn = () => pop(p).locator('.pdf-page img').evaluateAll((all) => all.filter((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).length)
  await expect.poll(drawn, { timeout: 15_000 }).toBe(1)
  await p.route(file, async (r) => { const got = await r.fetch(); await r.fulfill({ response: got, headers: { ...got.headers(), 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''release-notes.pdf" } }) })
  await again()
  await expect.poll(drawn, { timeout: 15_000 }).toBe(1)
  expect(await pop(p).getByText("Couldn't show this PDF.").count()).toBe(0)
  await p.unroute(file)
  const box = await rect(p, '.workspace-pop')
  expect(Math.round(box.width)).toBe(960)
  const edge = await rect(p, '.wsp-resize')
  await p.mouse.move(edge.left + 4, edge.top + 200)
  await p.mouse.down()
  await p.mouse.move(edge.left - 300, edge.top + 200, { steps: 6 })
  await p.mouse.up()
  await expect.poll(async () => Math.abs((await rect(p, '.workspace-pop')).width - 1260)).toBeLessThanOrEqual(1)
  expect(Math.round(chat.right - (await rect(p, '.workspace-pop')).right)).toBe(8)
  expect(Math.abs(Number(await p.evaluate(() => localStorage.getItem('ws-width:pdf'))) - 1260)).toBeLessThanOrEqual(1)
  // Another kind keeps its own width.
  await p.locator(`#m-${sent.csv!.id}`).getByRole('button', { name: 'Open in Workspace' }).click()
  await pop(p).getByRole('table').waitFor()
  expect(Math.round((await rect(p, '.workspace-pop')).width)).toBe(960)
  // A picture in the chat has it too.
  await p.locator(`#m-${sent.hero1!.id} .media-cell`).hover()
  await p.locator(`#m-${sent.hero1!.id}`).getByRole('button', { name: 'Open in Workspace' }).click()
  await expect.poll(() => hashOf(p)).toBe(`#/c/${work.id}?w=hero.png@1`)
  // Cover reaches over the chat and leaves it where it is.
  const chatNow = await rect(p, '.app > .chat')
  await pop(p).getByRole('button', { name: 'Cover the chat' }).click()
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).right)).toBe(Math.round(chatNow.right - 8))
  expect(await rect(p, '.app > .chat')).toEqual(chatNow)
  await p.context().close()
}, 90_000)

for (const theme of ['vocorum', 'dark']) for (const interruption of ['resize', 'blur', 'cover', 'cancel', 'capture'] as const) {
  test.skipIf(!behaviour)(`retained Workspace: ${interruption} retires the old desktop resize without moving the reader, ${theme}`, async () => {
    const p = await f.page(DESK, { theme, 'ws-width:markdown': '530' })
    try {
      await openThread(p)
      const draft = p.locator('.app > .chat .composer textarea').first()
      await draft.fill('Check that first line')
      await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
      await pop(p).locator('.look-doc h1').waitFor()
      const place = pop(p).locator('.look-body')
      await place.evaluate(el => { el.scrollTop = 90 })
      const top = () => place.evaluate(el => Math.round(el.scrollTop))
      expect(await top()).toBe(90)
      // His move is known once it was drawn: WebKit tells of it late when no finger made it.
      await expect.poll(() => p.evaluate(() => (localStorage.getItem('ws-places') ?? '').includes('"words":{'))).toBe(true)
      const edge = await rect(p, '.wsp-resize')
      const handle = pop(p).locator('.wsp-resize')
      await handle.evaluate(el => el.addEventListener('pointerdown', e => el.setAttribute('data-pointer', String((e as PointerEvent).pointerId)), { once: true }))
      const width = () => pop(p).locator('.wsp-resize').getAttribute('aria-valuenow')
      await p.mouse.move(edge.left + 4, edge.top + 200)
      await p.mouse.down()
      await p.mouse.move(edge.left - 60, edge.top + 200)
      expect(await pop(p).getAttribute('data-dragging')).toBe('')
      if (interruption === 'resize') await p.setViewportSize({ width: 1550, height: 880 })
      if (interruption === 'blur') await p.evaluate(() => window.dispatchEvent(new Event('blur')))
      if (interruption === 'cancel' || interruption === 'capture') {
        await handle.evaluate((el, event) => {
          const pointerId = Number(el.getAttribute('data-pointer'))
          if (event === 'cancel') el.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }))
          else el.releasePointerCapture(pointerId)
        }, interruption)
        await p.mouse.move(edge.left - 80, edge.top + 200)
      }
      if (interruption === 'cover') {
        await pop(p).getByLabel('Cover the chat').press('Enter')
        await pop(p).getByLabel('Panel size').press('Enter')
      }
      await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      expect.soft(await pop(p).getAttribute('data-dragging')).toBeNull()
      await p.mouse.move(edge.left - 150, edge.top + 200)
      await p.mouse.up()
      expect.soft(await width()).toBe('530')
      expect.soft(await p.evaluate(() => localStorage.getItem('ws-width:markdown'))).toBe('530')
      expect(await top()).toBe(90)
      expect(await draft.inputValue()).toBe('Check that first line')
      await pop(p).locator('.wsp-resize').press('ArrowLeft')
      expect(await width()).toBe('546')
    } finally { await p.context().close() }
  }, 25_000)
}

// A finger on the sheet's handle, through the browser's own touch input. Each event carries its
// own time (a move every ms / steps), however slowly this machine delivers them: the sheet reads
// a flick from the events' times, as on a phone.
async function touchDrag(cdp: CDPSession, x: number, from: number, to: number, ms: number, steps = ms < 100 ? 3 : 8) {
  const t0 = Date.now() / 1000
  const at = (i: number) => t0 + (i * ms) / steps / 1000
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }], timestamp: at(0) })
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + ((to - from) * i) / steps }], timestamp: at(i) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: at(steps) + 0.004 })
}

// Chromium only: the finger is the browser's own touch input with each event's time given
// (Input.dispatchTouchEvent over a CDP session, which WebKit does not have), as workspace-pull's is.
test.skipIf(!behaviour || engine !== 'chromium')('phone: a bottom sheet at 40%, 90% and full, following the finger', async () => {
  const p = await f.page('phone')
  await openThread(p)
  await p.locator(`#m-${sent.md!.id} button.text-file-name`).click()
  await pop(p).locator('.look-doc h1', { hasText: 'Release report' }).waitFor()
  const H = 844
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).height)).toBe(Math.round(H * 0.4))
  expect(Math.round((await rect(p, '.workspace-pop')).bottom)).toBe(H)
  expect((await rect(p, '.workspace-pop')).width).toBe(390)
  const cdp = await p.context().newCDPSession(p)
  const head = async () => (await rect(p, '.wsp-grab-area')).top + 10
  // A slow pull settles at the nearest height; a flick goes to the next.
  await touchDrag(cdp, 120, await head(), H * 0.08, 600)
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).height)).toBe(Math.round(H * 0.9))
  await touchDrag(cdp, 120, await head(), (await head()) - 60, 60)
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).height)).toBe(H)
  await touchDrag(cdp, 120, await head(), (await head()) + 60, 60)
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).height)).toBe(Math.round(H * 0.9))
  await touchDrag(cdp, 120, await head(), (await head()) + 60, 60)
  await expect.poll(async () => Math.round((await rect(p, '.workspace-pop')).height)).toBe(Math.round(H * 0.4))
  // Flicked down from peek, it closes.
  await touchDrag(cdp, 120, await head(), (await head()) + 60, 60)
  await pop(p).waitFor({ state: 'detached' })
  await p.context().close()
}, 90_000)

// --- stills of the walk (FOLD_SHOTS).

async function openNew(p: Page, name?: string) {
  if (!(await pop(p).count())) await p.locator('.app > .chat .chat-header').getByRole('button', { name: 'Workspace', exact: true }).click()
  await pop(p).waitFor()
  if (name) {
    await pop(p).locator('.wsp-title').click()
    await menuItem(p, name).click()
    await p.waitForTimeout(300)
  }
}
const settle = async (p: Page) => { await p.waitForTimeout(700) }

for (const [label, size] of [['1440', DESK], ['3840', BIG]] as const) {
  test.skipIf(!stills)(`stills ${label}: Panel, Cover, Full screen, resized, the menu, md, pdf, image, csv, typing beside it`, async () => {
    const p = await f.page(size)
    await openThread(p)
    await still(p, `ws-${label}-closed`)
    await openNew(p); await settle(p); await still(p, `ws-${label}-panel`)
    for (const [n, file] of [['md', 'report.md'], ['pdf', 'release-notes.pdf'], ['image', 'hero-2.png'], ['csv', 'row-counts.csv']] as const) { await openNew(p, file); await settle(p); await still(p, `ws-${label}-${n}`) }
    await pop(p).locator('.wsp-title').click(); await settle(p); await still(p, `ws-${label}-menu`)
    await p.keyboard.press('Escape')
    await p.locator('.app > .chat .composer textarea').fill('Still typing beside the Workspace')
    await still(p, `ws-${label}-composer`)
    const edge = await rect(p, '.wsp-resize')
    await p.mouse.move(edge.left + 4, edge.top + 200); await p.mouse.down(); await p.mouse.move(edge.left - 240, edge.top + 200, { steps: 6 })
    await still(p, `ws-${label}-resizing`, undefined, { pointer: { x: edge.left - 240, y: edge.top + 200 } })
    await p.mouse.up()
    await pop(p).getByRole('button', { name: 'Cover the chat' }).click(); await settle(p); await still(p, `ws-${label}-cover`)
    await pop(p).getByRole('button', { name: 'Full screen' }).click(); await settle(p); await still(p, `ws-${label}-full`)
    await p.context().close()
  }, 120_000)
}

test.skipIf(!stills)('stills 390: the phone sheet at peek, tall and full', async () => {
  const p = await f.page('phone')
  await openThread(p)
  await still(p, 'ws-390-closed')
  await p.locator(`#m-${sent.md!.id}`).getByRole('button', { name: 'Open in Workspace' }).click()
  await pop(p).waitFor(); await settle(p); await still(p, 'ws-390-peek')
  const cdp = await p.context().newCDPSession(p)
  const head = async () => (await rect(p, '.wsp-grab-area')).top + 10
  await touchDrag(cdp, 120, await head(), 844 * 0.08, 600); await settle(p); await still(p, 'ws-390-tall')
  await touchDrag(cdp, 120, await head(), (await head()) - 60, 60); await settle(p); await still(p, 'ws-390-full')
  await touchDrag(cdp, 120, await head(), (await head()) + 60, 60); await settle(p)
  for (const [n, file] of [['md', 'report.md'], ['pdf', 'release-notes.pdf'], ['image', 'hero-2.png'], ['csv', 'row-counts.csv']] as const) { await openNew(p, file); await settle(p); await still(p, `ws-390-${n}`) }
  await pop(p).locator('.wsp-title').click(); await settle(p); await still(p, 'ws-390-menu')
  await p.context().close()
}, 120_000)
