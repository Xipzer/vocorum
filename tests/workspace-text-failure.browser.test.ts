// A document in the Workspace waits for a line that is gone, and comes by itself. Only what the hub refuses is a failure:
// it says so, offers Retry, and is read again by itself when he comes back to the app.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold } from './fold-kit.ts'

// One empty page, written by hand.
const PDF = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\ntrailer\n<< /Size 4 /Root 1 0 R >>\n%%EOF\n'

let f: Fold
let thread: string
const files: Record<string, string> = {}
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Notes' })
  thread = t.id
  for (const [name, body] of [['notes.md', '# Notes\n\nThe words of the document.\n'], ['table.csv', 'Name,Count\nThe words of the document.,1\n'], ['report.pdf', PDF]] as const) {
    const sent = await t.send({ files: [{ name, attachment: Buffer.from(body) }] })
    files[name] = sent.attachments.first()!.id
  }
  await t.send('words')
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const phone of [true, false]) for (const name of ['notes.md', 'table.csv', 'report.pdf']) {
  test.skipIf(!ready)(`${phone ? 'phone as the app' : 'desktop'}: ${name} waits for the line; refused, it says so, and coming back reads it`, async () => {
    const pdf = name.endsWith('.pdf')
    const p: Page = await f.page(phone ? 'phone' : 'desktop', {}, { ios: phone })
    try {
      let answer: 'down' | 'gone' | 'up' = 'down'
      await p.route('**/attachments/**', (r) => (answer === 'up' ? r.fallback() : answer === 'gone' ? r.fulfill({ status: 404, body: 'Not found' }) : r.abort()))
      await f.go(p, `#/c/${thread}`)
      await p.locator('.message', { hasText: 'words' }).first().waitFor()
      await p.evaluate((id) => { window.dispatchEvent(new CustomEvent('vocorum:workspace-open', { detail: { attachment: id } })) }, files[name]!)
      const body = p.locator('.workspace-pop .wsp-body')
      await body.locator('.wsp-coming', { hasText: 'Waiting for connection' }).waitFor()
      expect(await body.getByRole('alert').count()).toBe(0)
      await still(p, `text-waits-${phone ? 'phone' : 'desktop'}-${name}`)
      answer = 'gone'
      await body.getByRole('button', { name: 'Retry' }).waitFor()
      await body.getByRole('button', { name: 'Retry' }).click()
      await body.getByText(pdf ? "Couldn't show this PDF." : 'This file is unavailable.').waitFor()
      // Back at the front of the app: read again without a press.
      answer = 'up'
      const there = pdf ? body.locator('.pdf-pages img').first() : body.getByText('The words of the document.')
      // The try he pressed for may still be on its way to its no.
      await expect.poll(async () => {
        await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
        return there.isVisible()
      }, { interval: 500 }).toBe(true)
      expect(await body.getByRole('button', { name: 'Retry' }).count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)
}
