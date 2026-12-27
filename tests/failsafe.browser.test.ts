// What cannot be drawn costs its own place only (Failsafe.tsx): one message, one document. The chat around it
// goes on. Any of these took the whole window: "Something went wrong", again at each opening of the chat.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold } from './fold-kit.ts'

// One empty page, written by hand.
const PDF = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\ntrailer\n<< /Size 4 /Root 1 0 R >>\n%%EOF\n'

let f: Fold
const threads: Record<string, string> = {}
const broken: Record<string, string> = {}
let pdf: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.hub.telemetry.set(true)
  const make = async (name: string) => { const t = await f.demo.kimaki.threads.create({ name }); threads[name] = t.id; return t }
  const marks = await make('Marks')
  for (const [name, text] of [['stars', '*'.repeat(7900)], ['bars', '_'.repeat(7900)], ['quotes', '> '.repeat(3900) + 'x'], ['diamonds', '⬥ '.repeat(3900) + 'x']] as const) {
    await marks.send(`before ${name}`)
    for (let at = 0; at < text.length; at += 8000) await fetch(`${f.hub.localUrl}/api/v10/channels/${marks.id}/messages`, { method: 'POST', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: text.slice(at, at + 8000) }) })
  }
  await marks.send('**bold *and italic ~~and struck __and under__~~*** after')
  const parts = await make('Parts')
  await parts.send('the one before')
  for (const size of ['phone', 'desktop']) broken[size] = (await parts.send('The words of the broken one, with ||a secret|| in them')).id
  broken['callout'] = (await parts.send({ flags: 32768, components: [{ type: 17, components: [{ type: 10, content: 'The words of the callout' }] }] } as never)).id
  const sent = await parts.send({ content: 'the one after', files: [{ name: 'report.pdf', attachment: Buffer.from(PDF) }] })
  pdf = sent.attachments.first()!.id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const whole = (p: Page) => p.getByText('Something went wrong')

for (const phone of [true, false]) {
  const size = phone ? 'phone' : 'desktop'
  test.skipIf(!ready)(`${size}: thousands of marks in a row are drawn, not nested without end`, async () => {
    const p = await f.page(size, {}, { ios: phone })
    try {
      await f.go(p, `#/c/${threads['Marks']}`)
      await p.getByText('after', { exact: false }).last().waitFor()
      expect(await whole(p).count()).toBe(0)
      const deepest = await p.locator('.message').evaluateAll((all) => Math.max(...all.map((m) => { let most = 0; const down = (e: Element, d: number) => { most = Math.max(most, d); for (const c of e.children) down(c, d + 1) }; down(m, 0); return most })))
      expect(deepest).toBeLessThan(80)
      // Ordinary nesting is as it was.
      expect(await p.locator('.message strong em s u').last().innerText()).toBe('and under')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${size}: a message that cannot be drawn shows its words, and is drawn again once it can be`, async () => {
    const p = await f.page(size, {}, { ios: phone })
    try {
      await p.route('**/client/channels/*/messages?*', async (r) => {
        const response = await r.fetch()
        const json = await response.json()
        for (const one of Array.isArray(json) ? json : json.messages) if ([broken[size], broken['callout']].includes(one.id)) one.embeds = [{ type: 'rich', title: 'x', fields: [null, null] }]
        await r.fulfill({ response, json })
      })
      await f.go(p, `#/c/${threads['Parts']}`)
      const row = p.locator(`#m-${broken[size]}`)
      await row.getByText('Some of this message could not be shown.').waitFor()
      expect(await row.innerText()).toContain('The words of the broken one, with Spoiler in them')
      expect(await row.innerText()).not.toContain('a secret')
      expect(await p.getByText('the one before').count()).toBeGreaterThan(0)
      expect(await p.locator('.message', { hasText: 'the one after' }).count()).toBeGreaterThan(0)
      expect(await whole(p).count()).toBe(0)
      await still(p, `failsafe-message-${size}`)
      expect(await p.locator(`#m-${broken['callout']}`).innerText()).toContain('The words of the callout')
      const t = await f.demo.kimaki.threads.fetch(threads['Parts']!)
      await (await t!.messages.fetch(broken[size]!)).edit('Mended words')
      await row.locator('.markdown').getByText('Mended words').waitFor()
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${size}: a document that cannot be drawn leaves the Workspace and the chat`, async () => {
    const p = await f.page(size, {}, { ios: phone })
    try {
      await f.go(p, `#/c/${threads['Parts']}`)
      await p.getByText('the one after').first().waitFor()
      await p.evaluate(() => {
        const Real = window.IntersectionObserver
        window.IntersectionObserver = class extends Real {
          constructor(run: IntersectionObserverCallback, how?: IntersectionObserverInit) {
            if (how?.root instanceof Element && how.root.closest('.workspace-pop')) throw new Error('Cannot be drawn')
            super(run, how)
          }
        }
      })
      await p.evaluate((id) => { window.dispatchEvent(new CustomEvent('vocorum:workspace-open', { detail: { attachment: id } })) }, pdf)
      const pop = p.locator('.workspace-pop')
      await pop.getByText('This could not be shown.').waitFor()
      expect(await whole(p).count()).toBe(0)
      expect(await pop.locator('.wsp-head').innerText()).toContain('report.pdf')
      await still(p, `failsafe-document-${size}`)
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!ready)('when the whole window fails, it says where under Details, and his own record keeps the same', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    const kept: Array<Record<string, unknown>> = []
    p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/client/telemetry')) kept.push(...(r.postDataJSON() as { events: Array<Record<string, unknown>> }).events) })
    await f.go(p, `#/c/${threads['Parts']}`)
    await p.getByText('the one after').first().waitFor()
    await p.waitForFunction(() => document.documentElement.dataset['recording'] === 'on')
    await p.evaluate(() => { window.ResizeObserver = class { constructor() { throw new RangeError('The words of Sam') } } as unknown as typeof ResizeObserver })
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, threads['Marks']!)
    await whole(p).waitFor()
    await still(p, 'failsafe-whole')
    const why = p.locator('.first-why')
    await why.locator('summary').click()
    const told = await why.locator('pre').innerText()
    expect(told).toMatch(/^RangeError\nthread\n[\w-]+\.js:\d+:\d+/)
    expect(told).not.toContain('Sam')
    await still(p, 'failsafe-whole-details')
    await expect.poll(() => kept.filter((e) => e['k'] === 'fault' && e['s'] === 'app').length).toBe(1)
    const one = kept.find((e) => e['k'] === 'fault')!
    expect(one).toMatchObject({ e: 'RangeError', v: 'thread' })
    expect(JSON.stringify(one)).not.toContain('Sam')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('what broke the app may break the telling of it too: the page with Reload still stands', async () => {
  const p = await f.page('phone', {}, { ios: true })
  try {
    await f.go(p, `#/c/${threads['Parts']}`)
    await p.getByText('the one after').first().waitFor()
    await p.waitForFunction(() => document.documentElement.dataset['recording'] === 'on')
    // The state itself is what cannot be read, for the app and for whoever asks which kind of page this is.
    await p.evaluate(() => { Array.prototype.find = () => { throw new TypeError('no list') } })
    await p.evaluate((id) => { location.hash = `#/c/${id}` }, threads['Marks']!)
    await whole(p).waitFor({ timeout: 10_000 })
    expect(await p.getByRole('button', { name: 'Reload' }).count()).toBe(1)
  } finally { await p.context().close() }
}, 60_000)
