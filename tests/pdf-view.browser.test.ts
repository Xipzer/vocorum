// A PDF shown by the app itself (PdfPages.tsx, pdf.js bundled): a thread's PDF chosen by its name,
// and a document an agent published, open in the Workspace with their pages drawn, scrolled and
// stepped through; a page opens in the one picture viewer (zoom, the arrows, Escape); Download
// stays beside it; closing leaves him in the same thread. FOLD_SHOTS takes the stills, both themes,
// desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { AttachmentBuilder, type Message, type ThreadChannel } from 'discord.js'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

// A generic two-page PDF written by hand: a heading and a line on each page, in Helvetica, which
// the file names but does not carry (pdf.js draws it from the app's bundled standard fonts).
function report(count = 2) {
  const page = (n: number) => `BT /F1 30 Tf 72 700 Td (Page ${n} heading) Tj ET BT /F1 14 Tf 72 660 Td (This is the text of page ${n} of a generic two-page PDF.) Tj ET 0 0 0 RG 4 w 72 640 m 540 640 l S`
  const streams = Array.from({ length: count }, (_, i) => page(i + 1))
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    ...streams.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${3 + count + i} 0 R /Resources << /Font << /F1 ${3 + 2 * count} 0 R >> >> >>`),
    ...streams.map((s) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const at: number[] = []
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out)
}

let f: Fold
let work: ThreadChannel
let sent: Message
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Quarterly report' })
  await work.send('Working on the report.')
  sent = await work.send({ content: 'The report, two pages.', files: [new AttachmentBuilder(report(), { name: 'report.pdf' })] })
  await work.send('Done: the report is above.\n-# *kimaki ⋅ main ⋅ 1m 2s ⋅ 9% ⋅ claude-opus-5-5*')
  await f.hub.sessions.recompute(work.id)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
// Each page as drawn: loaded, and how many of its pixels are ink (a white page has none).
const pages = (p: Page) =>
  pop(p).locator('.pdf-page').evaluateAll((all) =>
    all.map((b) => {
      const img = b.querySelector('img')
      if (!img || !img.complete || !img.naturalWidth) return 0
      const c = document.createElement('canvas')
      c.width = 200; c.height = Math.round((200 * img.naturalHeight) / img.naturalWidth)
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0, c.width, c.height)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let ink = 0
      for (let i = 0; i < d.length; i += 4) if (d[i]! < 128) ink++
      return ink
    }),
  )

async function openByName(p: Page) {
  await f.go(p, `#/c/${work.id}`)
  const row = p.locator(`#m-${sent.id}`)
  await row.waitFor()
  // His choosing the file's name opens it in the Workspace; Download stays beside it.
  expect(await row.getByRole('link', { name: 'Download report.pdf' }).getAttribute('download')).toBe('report.pdf')
  await row.getByRole('button', { name: 'report.pdf', exact: true }).click()
  await pop(p).locator('.pdf-view').waitFor()
}

test.skipIf(!behaviour)('a PDF in a thread: its name opens it in the Workspace, both pages drawn; it pages, zooms in the picture viewer, downloads, and closes back to the thread', async () => {
  const p = await f.page()
  await openByName(p)
  // Both pages drawn, each with its text on it.
  await expect.poll(() => pages(p), { timeout: 15_000 }).toEqual([expect.any(Number), expect.any(Number)])
  await expect.poll(async () => (await pages(p)).every((ink) => ink > 50), { timeout: 15_000 }).toBe(true)
  // The paper is white (the --paper token the canvas is filled from), the ink a small part of it.
  expect((await pages(p)).every((ink) => ink < 5000)).toBe(true)
  // The pager: on page 1 of 2; Next goes to page 2.
  const pager = pop(p).getByRole('group', { name: 'Pages' })
  await expect.poll(() => pager.locator('.num').textContent()).toBe('1 / 2')
  await pager.getByRole('button', { name: 'Next page' }).click()
  await expect.poll(() => pager.locator('.num').textContent()).toBe('2 / 2')
  // A page opens in the app's one picture viewer, which steps through the pages.
  await pop(p).getByRole('button', { name: 'Page 2 of 2: enlarge' }).click()
  const viewer = p.locator('.lightbox')
  await viewer.waitFor()
  expect(await viewer.getAttribute('aria-label')).toBe('report.pdf, page 2 of 2')
  await p.keyboard.press('ArrowLeft')
  await expect.poll(() => viewer.getAttribute('aria-label')).toBe('report.pdf, page 1 of 2')
  // The viewer's Download saves the PDF, not a picture of the page.
  expect(await viewer.getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('report.pdf')
  expect(await viewer.getByRole('link', { name: 'Download' }).getAttribute('href')).toMatch(/\/attachments\/.*report\.pdf/)
  // It zooms into the page as it does into a picture (a click doubles it), drawn sharp enough to.
  const big = viewer.locator('.lightbox-stage img').first()
  const pixels = () => big.evaluate(img => (img as HTMLImageElement).naturalWidth)
  const before = await viewer.locator('.lightbox-stage').evaluate(el => Math.min(el.clientWidth, el.clientHeight * 612 / 792))
  await expect.poll(async () => Math.abs(await pixels() - before)).toBeLessThan(3)
  await big.click()
  await expect.poll(async () => (await big.boundingBox())?.width ?? 0).toBeGreaterThan(before * 1.5)
  await expect.poll(pixels).toBeGreaterThan(before * 1.9)
  await big.click()
  await expect.poll(async () => Math.round((await big.boundingBox())?.width ?? 0)).toBe(Math.round(before))
  await p.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  // Download stays, as a secondary action in the Workspace's tools.
  expect(await pop(p).getByRole('link', { name: 'Download' }).getAttribute('download')).toBe('report.pdf')
  // Closing the Workspace leaves him in the same thread.
  await pop(p).getByRole('button', { name: 'Close', exact: true }).click()
  await pop(p).waitFor({ state: 'detached' })
  expect(await p.evaluate(() => location.hash)).toBe(`#/c/${work.id}`)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a PDF an agent published as a Workspace document draws its pages too', async () => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/handbook`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/pdf', 'x-ws-kind': 'doc', 'x-ws-title': 'Handbook' }, body: report(12) })
  expect(r.status).toBe(200)
  const p = await f.page()
  await f.go(p, `#/c/${work.id}?w=handbook@1`)
  await pop(p).locator('.pdf-view').waitFor()
  const boxes = pop(p).locator('.pdf-page')
  expect(await boxes.count()).toBe(12)
  const height = () => pop(p).locator('.pdf-pages').evaluate(el => el.scrollHeight)
  const reserved = await height()
  for (const i of [0, 5, 11, 0]) {
    await boxes.nth(i).scrollIntoViewIfNeeded()
    await expect.poll(async () => (await pages(p))[i]).toBeGreaterThan(50)
    await expect.poll(() => boxes.locator('img').count()).toBeLessThanOrEqual(5)
    expect(await height()).toBe(reserved)
  }
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('phone: the name opens the PDF in the Workspace sheet; a tap on a page opens the viewer', async () => {
  const p = await f.page('phone', {}, { ios: true })
  await openByName(p)
  await expect.poll(async () => (await pages(p)).filter((ink) => ink > 50).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
  await pop(p).getByRole('button', { name: 'Page 1 of 2: enlarge' }).tap()
  await p.locator('.lightbox').waitFor()
  await p.context().close()
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: a PDF in the Workspace, ${size}, ${theme}`, async () => {
      // Both desktop and phone run as the app.
      const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, size === 'desktop' ? { windows: true } : { ios: true })
      await f.go(p, `#/c/${work.id}`)
      const row = p.locator(`#m-${sent.id}`)
      await row.waitFor()
      await still(p, `pdf-chat-${size}-${theme}`)
      const open = row.getByRole('button', { name: 'Open in Workspace' })
      if (await open.count()) await open.click()
      await pop(p).locator('.look-pdf, .look-nopdf, .wsp-body').first().waitFor()
      await p.waitForTimeout(2500)
      await still(p, `pdf-workspace-${size}-${theme}`)
      const page = pop(p).locator('.pdf-page').first()
      if (await page.count()) {
        await page.click()
        await p.locator('.lightbox').waitFor()
        await p.waitForTimeout(1200)
        await still(p, `pdf-viewer-${size}-${theme}`)
      }
      await p.context().close()
    }, 90_000)
