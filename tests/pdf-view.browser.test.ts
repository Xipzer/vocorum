// A PDF shown by the app itself (PdfPages.tsx, pdf.js bundled): a thread's PDF chosen by its name,
// and a document an agent published, open in the Workspace with their pages drawn, scrolled and
// stepped through; a page opens in the one picture viewer (zoom, the arrows, Escape); Download
// stays beside it; closing leaves him in the same thread. FOLD_SHOTS takes the stills, both themes,
// desktop and phone.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { AttachmentBuilder, type Message, type ThreadChannel } from 'discord.js'
import { behaviour, ready, shots, stage, startFold, still, stills, type Fold } from './fold-kit.ts'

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

async function publishDoc(id: string, content: Buffer | Uint8Array, type = 'application/pdf') {
  const result = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, {
    method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': type, 'x-ws-kind': 'doc', 'x-ws-title': id }, body: new Uint8Array(content),
  })
  expect(result.status).toBe(200)
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!behaviour)(`read and return: Next then Escape before the enlarged page is measured, ${theme}`, async () => {
    const id = `quick-${theme}`
    await publishDoc(id, report(12))
    const p = await f.page('desktop', { theme })
    try {
      // A slide can be current before its first layout notification. Deliver
      // the opener's measurement but hold later ones until the viewer closes.
      await p.addInitScript(() => {
        let measured = false
        window.ResizeObserver = class extends ResizeObserver {
          constructor(run: ResizeObserverCallback) {
            super((entries, observer) => {
              if (entries.some(e => e.target.matches('.lightbox-stage'))) {
                if (measured) return
                measured = true
              }
              run(entries, observer)
            })
          }
        }
      })
      await f.go(p, `#/c/${work.id}?w=${id}`)
      const panel = pop(p), pager = panel.locator('.pdf-pager .num')
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Keep the diagram question')
      const seven = panel.locator('[data-page="7"]')
      await seven.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await seven.locator('img').waitFor()
      // Return the real enlarged bitmap after a different file has opened.
      await seven.evaluate(el => {
        const thumbnail = el.clientWidth * devicePixelRatio
        const encode = HTMLCanvasElement.prototype.toBlob
        HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
          if (this.width <= thumbnail + 1 || !document.querySelector('.lightbox')) return encode.call(this, done, type, quality)
          HTMLCanvasElement.prototype.toBlob = encode
          encode.call(this, blob => {
            if (!blob) throw new Error('No enlarged PDF bitmap')
            window.addEventListener('release-pdf-bitmap', () => done(blob), { once: true })
            el.setAttribute('data-bitmap-ready', '')
          }, type, quality)
        }
      })
      await seven.click()
      const viewer = p.locator('.lightbox')
      await panel.locator('[data-bitmap-ready]').waitFor()
      await viewer.getByRole('button', { name: 'Next', exact: true }).click()
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      await expect.poll(() => pager.evaluate(el => [el.textContent, document.activeElement?.getAttribute('data-page')])).toEqual(['8 / 12', '8'])
      await panel.locator('.wsp-title').click()
      await p.locator('.sheet-item', { hasText: 'report.pdf' }).click()
      await expect.poll(() => pager.innerText()).toBe('1 / 2')
      await p.evaluate(() => window.dispatchEvent(new Event('release-pdf-bitmap')))
      await expect.poll(async () => (await pages(p)).filter(ink => ink > 50).length).toBe(2)
      expect(await pager.innerText()).toBe('1 / 2')
      expect(await viewer.count()).toBe(0)
      await panel.locator('.wsp-title').click()
      await p.locator('.sheet-item', { hasText: 'Back' }).click()
      await expect.poll(() => pager.innerText()).toBe('8 / 12')
      expect(await draft.inputValue()).toBe('Keep the diagram question')
    } finally { await p.context().close() }
  }, 30_000)

  test.skipIf(!behaviour)(`read and return: keyboard steps in the viewer survive Escape and a trip to another file, ${theme}`, async () => {
    const id = `manual-${theme}`
    await publishDoc(id, report(12))
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${work.id}?w=${id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Question about the diagram')
      const panel = pop(p), pager = panel.locator('.pdf-pager .num')
      const seven = panel.locator('[data-page="7"]')
      await seven.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await seven.locator('img').waitFor()
      await seven.focus()
      await p.keyboard.press('Enter')
      const viewer = p.locator('.lightbox')
      await viewer.waitFor()
      await p.keyboard.press('ArrowRight')
      await expect.poll(() => viewer.getAttribute('aria-label')).toContain('page 8 of 12')
      // Wait for page eight to be drawn at the enlarged resolution, not its thumbnail.
      const enlarged = viewer.locator('.lightbox-stage img').first()
      await expect.poll(() => enlarged.evaluate((img: HTMLImageElement) => img.naturalWidth >= Math.floor(img.getBoundingClientRect().width) && img.naturalWidth > 1)).toBe(true)
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      await expect.poll(async () => [await pager.innerText(), await p.evaluate(() => document.activeElement?.getAttribute('data-page'))]).toEqual(['8 / 12', '8'])
      await panel.locator('.wsp-title').click()
      await p.locator('.sheet-item', { hasText: 'report.pdf' }).click()
      await expect.poll(() => pager.innerText()).toBe('1 / 2')
      await panel.locator('.wsp-title').click()
      await p.locator('.sheet-item', { hasText: 'Back' }).click()
      await panel.locator('[data-page="12"]').waitFor({ state: 'attached' })
      await panel.locator('.pdf-page img').first().waitFor()
      expect(await pager.innerText()).toBe('8 / 12')
      await p.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      expect(await draft.inputValue()).toBe('Question about the diagram')
    } finally { await p.context().close() }
  }, 30_000)

  test.skipIf(!behaviour)(`read and return: link renewal during enlargement keeps the same page and a fresh download, ${theme}`, async () => {
    const id = `renew-${theme}`
    await publishDoc(id, report(9))
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${work.id}?w=${id}`)
      const page = pop(p).locator('[data-page="5"]')
      await page.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await page.locator('img').waitFor()
      await page.click()
      const viewer = p.locator('.lightbox')
      await viewer.waitFor()
      await p.route(`**/client/threads/${work.id}/workspace`, async r => {
        const response = await r.fetch(), json = await response.json()
        const item = json.items.find((i: { id: string }) => i.id === id)
        item.versions[0].url += '&signed-again=1'
        await r.fulfill({ response, json })
      })
      f.hub.events.send('WORKSPACE_ITEM', { thread_id: work.id, id })
      await pop(p).locator('.wsp-head a[download][href*="signed-again"]').waitFor({ state: 'attached' })
      expect(await viewer.count()).toBe(1)
      expect(await viewer.getAttribute('aria-label')).toContain('page 5 of 9')
      expect(await viewer.getByRole('link', { name: 'Download' }).getAttribute('href')).toContain('signed-again=1')
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      expect(await pop(p).locator('.pdf-pager .num').innerText()).toBe('5 / 9')
    } finally { await p.context().close() }
  }, 30_000)

  test.skipIf(!behaviour)(`read and return: same-name image and PDF versions use their own viewers and download targets, ${theme}`, async () => {
    const p = await f.page('desktop', { theme }), id = `formats-${theme}`
    try {
      const png = (width: number) => p.screenshot({ clip: { x: 0, y: 0, width, height: 42 } })
      await publishDoc(id, await png(60), 'image/png')
      await publishDoc(id, report(5))
      await publishDoc(id, await png(110), 'image/png')
      await f.go(p, `#/c/${work.id}?w=${id}@3`)
      const panel = pop(p), download = panel.locator('.wsp-head a[download]')
      const image = panel.locator('img.look-image')
      await image.waitFor()
      expect(await panel.getByRole('button', { name: 'Compare with the previous version' }).count()).toBe(0)
      await image.click()
      const viewer = p.locator('.lightbox')
      await viewer.waitFor()
      await p.keyboard.press('ArrowLeft')
      const big = viewer.locator('.lightbox-stage img').first()
      await expect.poll(() => big.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(60)
      expect(await viewer.getByRole('link', { name: 'Download' }).getAttribute('download')).toBe(`${id}.png`)
      await p.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
      await panel.getByRole('button', { name: 'Older version' }).click()
      await expect.poll(() => download.getAttribute('download')).toBe(`${id}.pdf`)
      await expect.poll(() => panel.locator('.pdf-page').count()).toBe(5)
      expect(await image.count()).toBe(0)
      await panel.getByRole('button', { name: 'Older version' }).click()
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(60)
      expect(await download.getAttribute('download')).toBe(`${id}.png`)
    } finally { await p.context().close() }
  }, 30_000)
}

test.skipIf(!behaviour)('Workspace return: code keeps its scroll between files and the PDF keeps its page across close', async () => {
  await publishDoc('listing', Buffer.from('const sample = 1\n'.repeat(180)), 'text/plain')
  await publishDoc('reading', report(12))
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${work.id}?w=listing`)
    const panel = pop(p), body = panel.locator('.look-body')
    const pick = async (name: string) => {
      await panel.locator('.wsp-title').click()
      await p.locator('.sheet-item', { hasText: name }).click()
    }
    const page = panel.locator('[data-page="7"]')
    const onSeven = async () => {
      await expect.poll(() => panel.locator('.pdf-pager .num').innerText()).toBe('7 / 12')
      await expect.poll(() => page.evaluate(el => {
        const box = el.parentElement!.getBoundingClientRect(), rect = el.getBoundingClientRect()
        const middle = box.top + box.height / 2
        return rect.top <= middle && middle <= rect.bottom && !!el.querySelector('img')?.naturalWidth
      })).toBe(true)
    }
    await body.locator('.look-code').waitFor()
    await body.evaluate(el => { el.scrollTop = 410 })
    await pick('reading')
    await page.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await onSeven()
    await panel.getByRole('button', { name: 'Close', exact: true }).click()
    await panel.waitFor({ state: 'detached' })
    await p.locator('.app > .chat .chat-header').getByRole('button', { name: /^Workspace/ }).click()
    await onSeven()
    // Closing clears document scrolls, so a pull from the top can move the sheet.
    await pick('listing')
    await body.locator('.look-code').waitFor()
    expect(await body.evaluate(el => el.scrollTop)).toBe(0)
    await body.evaluate(el => { el.scrollTop = 320 })
    await pick('reading')
    await panel.locator('.pdf-view').waitFor()
    await pick('listing')
    await body.locator('.look-code').waitFor()
    await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(320)
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!ready)('renewing document links retains the page of the same PDF version', async () => {
  const p = await f.page('desktop')
  try {
    const put = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/reader`, {
      method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/pdf', 'x-ws-kind': 'doc', 'x-ws-title': 'Reader' }, body: report(12),
    })
    expect(put.status).toBe(200)
    await f.go(p, `#/c/${work.id}?w=reader`)
    const pager = pop(p).locator('.pdf-pager .num')
    const page = pop(p).locator('[data-page="7"]')
    await page.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await expect.poll(() => pager.innerText()).toBe('7 / 12')
    await page.locator('img').waitFor()
    const url = `**/client/threads/${work.id}/workspace`
    await p.route(url, async r => {
      const response = await r.fetch()
      const body = await response.json()
      for (const item of body.items) if (item.id === 'reader') {
        item.title = 'Reader updated'
        item.versions[0].url += '&renewed=1'
      }
      await r.fulfill({ response, json: body })
    })
    f.hub.events.send('WORKSPACE_ITEM', { thread_id: work.id, id: 'reader' })
    await pop(p).getByText('Reader updated', { exact: true }).first().waitFor()
    await pop(p).locator('.pdf-page img').first().waitFor()
    expect(await pager.innerText()).toBe('7 / 12')
  } finally { await p.context().close() }
})

test.skipIf(!ready)('a slow image version cannot display or open the previous picture under the new label', async () => {
  const p = await f.page('desktop')
  const gate = Promise.withResolvers<void>()
  try {
    for (const width of [60, 90]) {
      const body = new Uint8Array(await p.screenshot({ clip: { x: 0, y: 0, width, height: 40 } }))
      const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/figure`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'image/png', 'x-ws-kind': 'doc', 'x-ws-title': 'Figure' }, body })
      expect(r.status).toBe(200)
    }
    await f.go(p, `#/c/${work.id}?w=figure@1`)
    const picture = pop(p).locator('img.look-image')
    const width = () => picture.evaluate(el => (el as HTMLImageElement).naturalWidth)
    await expect.poll(width).toBe(60)
    const started = Promise.withResolvers<void>()
    await p.route('**/*', async r => {
      if (r.request().resourceType() === 'image' && r.request().url().includes('figure')) { started.resolve(); await gate.promise }
      await r.continue()
    })
    await pop(p).getByRole('button', { name: 'Newer version' }).click()
    await started.promise
    expect.soft(await width()).toBe(0)
    gate.resolve()
    await expect.poll(width).toBe(90)
  } finally { gate.resolve(); await p.context().close() }
})

for (const size of ['desktop','phone','tablet'] as const) for (const theme of ['vocorum','dark']) {
  test.skipIf(!ready)(`version changes retain each reading position and draft, ${size} ${theme}`, async () => {
    const item = `guide-${size}-${theme}`
    for (const count of [12, 3]) {
      const result = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${item}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/pdf', 'x-ws-kind': 'doc', 'x-ws-title': 'Guide' }, body: report(count) })
      expect(result.status).toBe(200)
    }
    const p = await f.page(size === 'tablet' ? { width: 834, height: 1194 } : size, { theme }, { touch: size !== 'desktop', ios: size !== 'desktop' })
    try {
      await f.go(p, `#/c/${work.id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Review page seven later')
      await p.evaluate(hash => { location.hash = hash }, `#/c/${work.id}?w=${item}@1`)
      const pager = pop(p).locator('.pdf-pager .num')
      const page = pop(p).locator('[data-page="7"]')
      await page.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await expect.poll(() => pager.innerText()).toBe('7 / 12')
      await page.locator('img').waitFor()
      await pop(p).getByRole('button', { name: 'Newer version' }).click()
      await expect.poll(() => pager.innerText()).toBe('1 / 3')
      await pop(p).getByRole('button', { name: 'Older version' }).click()
      await page.waitFor({ state: 'attached' })
      await pop(p).locator('.pdf-page img').first().waitFor()
      if (stage) await p.screenshot({ path: `${shots}/${stage}-guide-${size}-${theme}.png`, animations: 'disabled' })
      expect.soft(await pager.innerText()).toBe('7 / 12')
      if (size === 'phone') await p.keyboard.press('Escape')
      else await pop(p).getByRole('button', { name: 'Close', exact: true }).click()
      await pop(p).waitFor({ state: 'detached' })
      expect(await draft.inputValue()).toBe('Review page seven later')
    } finally { await p.context().close() }
  })
}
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

// A scanned page: one picture in JPEG 2000 (JPXDecode, as scanners and archives write them), a 16 px
// square of red drawn over most of the page. pdf.js decodes it with OpenJPEG, which is WebAssembly.
const RED_JP2 = 'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAEAAAABAAAwcHAAAAAAAPY29scgEAAAAAABAAAACtanAyY/9P/1EALwAAAAAAEAAAABAAAAAAAAAAAAAAABAAAAAQAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAQEBAAB/1wAEEBASEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAKQAB/5PPtAgDM8+0CAifz7QIBy+AgICAgICAgICAgID/2Q=='
function scanned() {
  const jp2 = Buffer.from(RED_JP2, 'base64'), draw = 'q 468 0 0 600 72 96 cm /Im1 Do Q'
  const parts: (string | Buffer)[] = ['%PDF-1.5\n'], at: number[] = []
  let length = parts[0]!.length
  const add = (...chunk: (string | Buffer)[]) => { at.push(length); for (const c of chunk) { parts.push(c); length += c.length } }
  add('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  add('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n')
  add('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>\nendobj\n')
  add(`4 0 obj\n<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`)
  add(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode /Length ${jp2.length} >>\nstream\n`, jp2, '\nendstream\nendobj\n')
  const xref = length
  parts.push(`xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return Buffer.concat(parts.map((c) => (typeof c === 'string' ? Buffer.from(c, 'latin1') : c)))
}

test.skipIf(!behaviour)('a scanned PDF: a JPEG 2000 picture on its page is drawn, not left blank', async () => {
  await publishDoc('scan', scanned())
  const p = await f.page()
  try {
    await f.go(p, `#/c/${work.id}?w=scan`)
    const page = pop(p).locator('.pdf-page img')
    await page.waitFor()
    // Compare the red pixels with the image rectangle in the PDF. WebKit could
    // decode the scan but draw it smaller and lower on the page. Allow edge rounding.
    const mismatch = () => page.evaluate((img: HTMLImageElement) => {
      if (!img.complete || !img.naturalWidth) return 1
      const c = document.createElement('canvas')
      c.width = 100; c.height = Math.round((100 * img.naturalHeight) / img.naturalWidth)
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0, c.width, c.height)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let wrong = 0
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const i = 4 * (y * c.width + x)
        const red = d[i]! > 150 && d[i + 1]! < 90
        const dx = Math.min(x + 0.5, c.width - x - 0.5) / c.width
        const dy = Math.min(y + 0.5, c.height - y - 0.5) / c.height
        if (red !== (dx >= 72 / 612 && dy >= 96 / 792)) wrong++
      }
      return wrong / (c.width * c.height)
    })
    await expect.poll(mismatch, { timeout: 15_000 }).toBeLessThan(0.03)
  } finally { await p.context().close() }
}, 60_000)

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
