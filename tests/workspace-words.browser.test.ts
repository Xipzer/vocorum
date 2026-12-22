// Words in the Workspace and its menus read as text in each of the five themes (4.5:1 on the ground
// under them): a diff's hunk line in a document and in the chat, and a sheet row's second line under
// the pointer.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const THEMES = ['vocorum', 'light', 'ash', 'dark', 'onyx']
const notes = '```diff\n@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n context\n```'
const html = '<!doctype html><body><h1>Local page</h1></body>'

let f: Fold
let docThread: string, chatThread: string, files: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Document words' })
  await t.send({ content: 'The change', files: [{ name: 'notes.md', attachment: Buffer.from(notes) }] })
  docThread = t.id
  const c = await f.demo.kimaki.threads.create({ name: 'Diff words' })
  await c.send('```diff\n@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n```')
  chatThread = c.id
  const w = await f.demo.kimaki.threads.create({ name: 'Menu words' })
  await w.send('Files fixture')
  files = w.id
  for (const [id, title] of [['page', 'Report'], ['other', 'Notes']] as const) {
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${files}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.bot.token}`, 'content-type': 'text/html', 'x-ws-kind': 'html', 'x-ws-title': title }, body: html })
    if (!r.ok) throw new Error(`${id} ${r.status}`)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// In the page: each element's words on the ground under it, composed down to an opaque layer.
const contrast = (els: Element[]) => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1
  const cx = cv.getContext('2d', { willReadFrequently: true })!
  const rgba = (c: string) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = 'rgba(0,0,0,0)'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255] }
  const over = (t: number[], u: number[]) => [0, 1, 2].map(i => t[i]! * t[3]! + u[i]! * (1 - t[3]!)).concat(1)
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
  return els.map(el => {
    const layers: number[][] = []
    for (let e: Element | null = el; e; e = e.parentElement) {
      const c = rgba(getComputedStyle(e).backgroundColor); if (c[3]! > 0) layers.push(c); if (c[3] === 1) break
    }
    let g = layers.at(-1)?.[3] === 1 ? layers.pop()! : [255, 255, 255, 1]
    for (const l of layers.reverse()) g = over(l, g)
    const fg = over(rgba(getComputedStyle(el).color), g)
    const x = lum(fg), y = lum(g)
    return { name: (el.textContent ?? '').trim().slice(0, 30), ratio: +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2) }
  })
}
const below = async (p: Page, selector: string) => {
  const rows = await p.locator(selector).evaluateAll(els => (window as any).contrast(els)) as { name: string; ratio: number }[]
  expect(rows.length, selector).toBeGreaterThan(0)
  return rows.filter(r => r.ratio < 4.5).map(r => `${r.name} ${r.ratio}`)
}
async function page(theme: string, size: 'desktop' | 'phone' = 'desktop', accent?: string) {
  const p = await f.page(size, { theme, ...(accent && { accentColour: accent }) })
  await p.route('**/client/**', r => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ json: {} })))
  await p.addInitScript(`window.contrast = ${contrast.toString()}`)
  await p.addInitScript(() => { if (top === window) window.open = () => null })
  const close = async () => { await p.context().route('**/*', r => r.abort().catch(() => {})); await p.unrouteAll({ behavior: 'wait' }); await p.context().close() }
  return { p, close }
}
const settle = (p: Page) => p.evaluate(async () => {
  await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished))
})

for (const theme of THEMES) {
  test.skipIf(!behaviour)(`words ${theme}: a diff's hunk line reads, in a document and in the chat`, async () => {
    const { p, close } = await page(theme)
    try {
      await f.go(p, `#/c/${docThread}?w=notes.md`)
      await p.locator('.workspace-pop .diff-hunk').first().waitFor({ timeout: 15_000 })
      await settle(p)
      expect(await below(p, '.workspace-pop .diff-hunk')).toEqual([])
      await f.go(p, `#/c/${chatThread}`)
      await p.locator('.chat-history .diff-hunk').first().waitFor({ timeout: 15_000 })
      await settle(p)
      expect(await below(p, '.chat-history .diff-hunk')).toEqual([])
    } finally { await close() }
  }, 40_000)

  test.skipIf(!behaviour)(`words ${theme}: a sheet row's second line reads under the pointer`, async () => {
    const { p, close } = await page(theme)
    try {
      await f.go(p, `#/c/${files}?w=page`)
      await p.locator('.workspace-pop .wsp-title').click({ timeout: 15_000 })
      const rows = p.locator('[role=menu] .sheet-item:has(.sheet-sub-label)')
      await rows.first().waitFor()
      expect(await below(p, '[role=menu] .sheet-sub-label')).toEqual([])
      for (const row of await rows.all()) {
        await row.hover()
        await settle(p)
        expect(await below(p, '[role=menu] .sheet-item:hover .sheet-sub-label')).toEqual([])
      }
    } finally { await close() }
  }, 40_000)
}
