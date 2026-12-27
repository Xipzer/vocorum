// The pages agents publish, read on a phone: a table wider than the screen slides in its own place and never takes the page
// with it, and a page is shown once its letters are there, so that its lines do not break anew before his eyes.
import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Frame, Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { briefingPage, checkBriefing, type Briefing } from '../src/briefing.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { waitFor } from './helpers.ts'

const PHONE = { width: 440, height: 956 }
let f: Fold, work: ThreadChannel

const cells = (n: number, tag = 'td') => Array.from({ length: n }, (_, i) => `<${tag}>${tag === 'th' ? 'Column' : 'Value'} number ${i}</${tag}>`).join('').replaceAll(' ', '&nbsp;')
const table = (id: string, columns: number) => `<table id="${id}" class="vk-table"><thead><tr>${cells(columns, 'th')}</tr></thead><tbody>${`<tr>${cells(columns)}</tr>`.repeat(3)}</tbody></table>`
const page = (kit: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tables</title>
<link rel="stylesheet" href="/kit/${kit}/kit.css"><script type="module" src="/kit/${kit}/kit.js"></script></head><body class="vk"><main class="vk-page vk-stack">
<h1>Numbers of the week</h1><p>${'Every line of these words is as long as the page is wide. '.repeat(6)}</p>
${table('bare', 7)}<div class="vk-card">${table('carded', 7)}</div><div class="vk-table-wrap">${table('wrapped', 7)}</div>${table('fits', 2)}</main></body></html>`

const put = async (id: string, body: string) => {
  const r = await fetch(`${f.hub.localUrl}/hub/workspace/${work.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': id }, body })
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`)
}
const inside = async (p: Page) => (await (await p.waitForSelector('.wsp-frame')).contentFrame()) as Frame
const onPhone = async (id: string, before?: (p: Page) => Promise<void>) => {
  const p = await f.page(PHONE, {}, { ios: true, touch: true, scale: 1 })
  await before?.(p)
  await f.go(p, `#/c/${work.id}?w=${id}`)
  return p
}

beforeAll(async () => {
  if (!ready || !behaviour) return
  f = await startFold()
  work = await f.demo.kimaki.threads.create({ name: 'Numbers' })
  await work.send('Here they are.')
  await waitFor(() => f.hub.sessions.summaryOf(work.id)?.machine)
  for (const kit of ['v1', 'v2', 'v3']) await put(`tables-${kit}`, page(kit))
  const { default: sharp } = await import('sharp')
  // Noise, so that it is large enough to be asked for by itself.
  const shot = async (width: number, height: number) => ({ src: `data:image/png;base64,${(await sharp(crypto.randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png().toBuffer()).toString('base64')}` })
  const spec = { title: 'Three screens', sections: [{ title: 'Screens', items: [{ id: 'one', title: 'This one?', choices: [{ label: 'Yes' }], pairs: [[await shot(300, 650), await shot(300, 650)]], pictures: [await shot(400, 240)] }, { id: 'two', title: 'And this?', choices: [{ label: 'Yes' }] }] }] }
  for (const kit of ['v2', 'v3']) await put(`shots-${kit}`, briefingPage((checkBriefing(spec) as { briefing: Briefing }).briefing, 'Three screens').replaceAll('/kit/v3/', `/kit/${kit}/`))
}, 120_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour).each(['v1', 'v2', 'v3'])('a table wider than the phone slides in its own place, kit %s', async (kit) => {
  const p = await onPhone(`tables-${kit}`)
  try {
    const frame = await inside(p)
    await frame.locator('#fits').waitFor()
    const wide = () => frame.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    await expect.poll(wide, { timeout: 5000 }).toBeLessThanOrEqual(0)
    const slides = await frame.evaluate(() => ['bare', 'carded', 'wrapped', 'fits'].map((id) => {
      const el = document.getElementById(id)!
      el.scrollLeft = 60
      return { id, slides: el.scrollLeft === 60, display: getComputedStyle(el).display }
    }))
    expect(slides).toEqual([
      { id: 'bare', slides: true, display: 'block' },
      { id: 'carded', slides: true, display: 'block' },
      // The kit's own wrap holds it already, and one that fits stays a table.
      { id: 'wrapped', slides: false, display: 'table' },
      { id: 'fits', slides: false, display: 'table' },
    ])
    // Words that change make it anew, and leave it where he had slid it.
    await frame.evaluate(() => document.querySelector('h1')!.after(Object.assign(document.createElement('p'), { textContent: 'One more line.' })))
    await p.waitForTimeout(200)
    expect(await frame.evaluate(() => document.getElementById('bare')!.scrollLeft)).toBe(60)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('a page is shown in its own letters: no line of it breaks anew before his eyes', async () => {
  let given = 0
  const { workspace } = f.hub, serve = workspace.serve.bind(workspace)
  workspace.serve = async (req, res, pathname) => {
    if (pathname.endsWith('.woff2')) {
      await new Promise((done) => setTimeout(done, 400))
      given = Date.now()
    }
    return serve(req, res, pathname)
  }
  const p = await onPhone('tables-v3', async (page) => {
    await page.addInitScript(() => {
      if (window !== top) return
      const w = window as unknown as { came?: boolean; shown?: number }
      new MutationObserver(() => {
        if (document.querySelector('.wsp-body .page-outline')) w.came = true
        else if (w.came) w.shown ??= Date.now()
      }).observe(document, { childList: true, subtree: true })
    })
  })
  try {
    const shown = () => p.evaluate(() => (window as unknown as { shown?: number }).shown ?? 0)
    await expect.poll(shown, { timeout: 8000 }).toBeGreaterThan(0)
    await expect.poll(() => given, { timeout: 5000 }).toBeGreaterThan(0)
    expect(await shown() - given, 'ms from its letters to the page').toBeGreaterThanOrEqual(0)
  } finally {
    workspace.serve = serve
    await p.context().close()
  }
})

test.skipIf(!behaviour)('letters that do not come are not waited for', async () => {
  const p = await onPhone('tables-v3', async (page) => { await page.route('**/kit/**/*.woff2', () => {}) })
  try {
    await (await inside(p)).locator('h1').waitFor()
    await expect.poll(() => p.locator('.wsp-body .page-outline').count(), { timeout: 3000 }).toBe(0)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour).each(['v2', 'v3'])('pictures that are still coming have their place already, kit %s', async (kit) => {
  let come = () => {}
  const wait = new Promise<void>((is) => { come = is })
  const p = await onPhone(`shots-${kit}`, async (page) => { await page.route(/shots-v\d\.html\/\d+\?/, async (r) => { await wait; await r.continue() }) })
  try {
    const frame = await inside(p)
    await frame.locator('.vk-brief-shot').nth(2).waitFor({ state: 'attached' })
    await frame.evaluate(() => document.fonts.ready)
    const places = () => frame.evaluate(() => [...document.querySelectorAll('.vk-brief-shot img, .vk-card-title')].map((e) => { const { left, top, width, height } = e.getBoundingClientRect(); return [left, top + scrollY, width, height].map(Math.round) }))
    const before = await places()
    come()
    await frame.evaluate(() => { for (const i of document.images) i.loading = 'eager' })
    await expect.poll(() => frame.evaluate(() => [...document.images].filter((i) => i.naturalWidth).length), { timeout: 5000 }).toBe(3)
    await p.waitForTimeout(200)
    expect(before).toEqual(await places())
    // As large as they were drawn before the page knew their size.
    const [[, , w, h] = [], , [, , wide, low] = []] = (await places()).filter((r) => r[2] !== 0).slice(1)
    expect(h! / w!).toBeCloseTo(650 / 300, 1)
    expect(low! / wide!).toBeCloseTo(240 / 400, 1)
  } finally { await p.context().close() }
})
