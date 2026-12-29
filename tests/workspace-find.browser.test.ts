// Finding a word in a document and in a PDF of the Workspace, as in a file read by its lines (code-files.browser.test.ts); a
// link to a heading of the same document; and a film that has nothing to show yet.
import type { ThreadChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pdf } from './pdf-kit.ts'

const PAGES = 40
const report = `# Harbour\n\nGo to [what it costs](#what-it-costs) or [the other costs](#what-it-costs-1).\n\n${Array.from({ length: 60 }, (_, i) => `Boat ${i + 1} leaves **at half** past ${i % 12}.`).join('\n\n')}\n\n## What it costs?\n\nA boat\ncosts little. ||The boat is stolen.||\n\n${'More words.\n\n'.repeat(60)}## What it costs\n\nNothing.\n\n${'Last words.\n\n'.repeat(60)}`

let f: Fold, chat: ThreadChannel
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  chat = await f.demo.kimaki.threads.create({ name: 'Harbour' })
  for (const [id, type, body] of [['report', 'text/markdown', report], ['scan', 'application/pdf', pdf(PAGES)], ['walk', 'video/mp4', Buffer.alloc(4000, 1)]] as const) {
    const r = await fetch(`${f.hub.localUrl}/hub/workspace/${chat.id}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'x-ws-kind': 'doc', 'content-type': type, 'x-ws-title': id }, body: body as BodyInit })
    if (!r.ok) throw new Error(await r.text())
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const pop = (p: Page) => p.locator('.workspace-pop')
const says = (p: Page) => pop(p).locator('.code-find [role=status]').innerText()
const field = (p: Page) => pop(p).getByRole('searchbox', { name: 'Find in this file' })
const find = (p: Page) => pop(p).getByRole('button', { name: 'Find in this file' }).click()

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: a word is found in a document, and a link goes to its heading`, async () => {
  const p = await f.page(size), body = pop(p).locator('.look-body')
  const top = (what: string) => body.evaluate((el, what) => { const one = [...el.querySelectorAll('h2, p')].filter((x) => x.textContent === what).at(-1)!; return Math.round(one.getBoundingClientRect().top - el.getBoundingClientRect().top) }, what)
  try {
    await f.go(p, `#/c/${chat.id}?w=report`)
    await pop(p).locator('h1').waitFor()
    await find(p)
    // Over a bold and over a line's end, whatever the letters' size; not what a spoiler hides.
    await field(p).fill('at HALF past 11')
    await expect.poll(() => says(p)).toBe('1 of 5')
    const inSight = () => body.evaluate((el) => { const lit = [...(CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('code-found')!][0]!, r = lit.getBoundingClientRect(), b = el.getBoundingClientRect(); return `${lit.toString()} ${r.top > b.top && r.bottom < b.bottom}` })
    await expect.poll(inSight).toBe('at half past 11 true')
    await field(p).press('Shift+Enter')
    await expect.poll(() => says(p)).toBe('5 of 5')
    await expect.poll(inSight).toBe('at half past 11 true')
    await field(p).fill('a boat costs')
    await expect.poll(() => says(p)).toBe('1 of 1')
    await expect.poll(inSight).toBe('A boat\ncosts true')
    await field(p).fill('stolen')
    await expect.poll(() => says(p)).toBe('None')
    await field(p).press('Escape')
    await field(p).waitFor({ state: 'detached' })
    expect(await pop(p).count()).toBe(1)
    for (const [link, heading] of [['what it costs', 'What it costs?'], ['the other costs', 'What it costs']] as const) {
      await body.evaluate((el) => { el.scrollTop = 0 })
      await pop(p).getByRole('link', { name: link }).click()
      await expect.poll(() => top(heading)).toBeLessThan(40)
      expect(await top(heading)).toBeGreaterThanOrEqual(0)
    }
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a word is found in a PDF on whatever page it is, and "None" is said after the last', async () => {
  const p = await f.page('phone')
  try {
    await f.go(p, `#/c/${chat.id}?w=scan`)
    await pop(p).locator('.pdf-page img').first().waitFor()
    await find(p)
    await field(p).fill('page 37 OF')
    await expect.poll(() => says(p), { timeout: 15_000 }).toBe('1 of 1')
    const found = pop(p).locator('[data-page="37"] .pdf-found[data-now]')
    await expect.poll(() => found.evaluate((el) => { const r = el.getBoundingClientRect(), b = el.closest('.pdf-pages')!.getBoundingClientRect(); return r.top > b.top && r.bottom < b.bottom && r.width > 20 })).toBe(true)
    // The words lie at 660 of 792 points from the foot, after "This is the text of" in 14 points.
    const [left, up] = await found.evaluate((el) => [parseFloat(el.style.left), parseFloat(el.style.top)])
    expect(left).toBeGreaterThan(27)
    expect(left).toBeLessThan(34)
    expect(up).toBeGreaterThan(14)
    expect(up).toBeLessThan(17)
    await field(p).fill('heading')
    await expect.poll(() => says(p), { timeout: 15_000 }).toBe(`1 of ${PAGES}`)
    await field(p).press('Enter')
    await expect.poll(() => pop(p).locator('[data-page="2"] .pdf-found[data-now]').count()).toBe(1)
    await pop(p).locator('.code-find [role=status]').evaluate((el) => {
      const said: string[] = (window as unknown as { said: string[] }).said = []
      new MutationObserver(() => said.push(el.textContent!)).observe(el, { childList: true, characterData: true, subtree: true })
    })
    await field(p).fill('zebra')
    await expect.poll(() => says(p), { timeout: 15_000 }).toBe('None')
    const said = await p.evaluate(() => (window as unknown as { said: string[] }).said)
    expect(said.indexOf('None')).toBe(said.length - 1)
    expect(said[0]).toBe(`Page 1 of ${PAGES}`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a film with nothing to show yet has the V', async () => {
  const p = await f.page('phone')
  let free = () => {}
  const held = new Promise<void>((done) => { free = done })
  try {
    await p.route('**/attachments/**', async (r) => { await held; await r.continue().catch(() => {}) })
    await f.go(p, `#/c/${chat.id}?w=walk`)
    await pop(p).locator('.plain-video .loading-mark').waitFor()
    // A player's own ring would turn round it.
    expect(await pop(p).locator('.plain-video video').evaluate((v: HTMLVideoElement) => v.controls)).toBe(false)
    free()
    await pop(p).locator('.plain-video .loading-mark').waitFor({ state: 'detached' })
  } finally { free(); await p.context().close() }
}, 60_000)
