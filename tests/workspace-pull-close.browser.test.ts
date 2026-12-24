// The phone Workspace closes by a pull as it does by its close button and by Back: the keyboard
// goes back to the chat it covered, and a link request still open is never answered for the page.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { servesPage } from './made-page.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const frames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
const date = new Date().toISOString()
const html = '<!doctype html><body style="height:4000px"><h1>Local</h1></body>'
const asked = 'https://example.com/asked'
const report = {
  id: 'page', kind: 'html', machine: 'kimaki', title: 'Report', v: 3, seen_v: 99, updated_at: date,
  versions: [1, 2, 3].map(v => ({ v, at: date, size: html.length, content_type: 'text/html', filename: 'report.html', url: `/attachments/${100 + v}/report.html`, page_url: `/direct-frame/${100 + v}` })),
}

async function fixture(app: boolean, desktop = false, first = false) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Pull close' })
  await thread.send('Local fixture')
  const p = await f.page(desktop ? 'desktop' : 'phone', { theme: desktop ? 'vocorum' : 'dark' }, { ios: app })
  await pairedEvents(f, p)
  const errors: string[] = [], writes: string[] = []
  p.on('pageerror', e => {
    if (/sandboxed|allow-same-origin|access control checks/.test(e.message) && /bootstrap\.js|<anonymous>/.test(e.stack ?? '')) return
    // The harness's own storage script, run again in the page's sandboxed frame as Back reloads it.
    if (e.name === 'SecurityError' && /localStorage/.test(e.message) && /<anonymous>/.test(e.stack ?? '')) return
    // The harness's scripts on the page before the app, once Back has left it.
    if (!p.url().startsWith(f.origin)) return
    errors.push(`${e.name}: ${e.message}`)
  })
  p.on('popup', () => errors.push('popup'))
  await p.route('**/direct-frame/**', servesPage(html))
  await p.route('**/attachments/**', r => r.fulfill({ contentType: 'text/html', body: html }))
  await p.route(`**/client/threads/${thread.id}/workspace`, r => r.fulfill({ json: { items: [report], thread_id: thread.id } }))
  await p.route('**/client/**', r => {
    if (r.request().method() === 'GET') return r.fallback()
    writes.push(new URL(r.request().url()).pathname.split('/').at(-1)!)
    return r.fulfill({ json: {} })
  })
  await p.addInitScript(() => {
    if (top !== window) return
    const opened: string[] = (window as any).opened = []
    window.open = (url?: string | URL) => { opened.push(String(url)); return null }
  })
  const pop = p.locator('.workspace-pop')
  const close = async () => {
    try {
      expect.soft(errors).toEqual([])
      expect.soft(writes.filter(x => /actions|messages|answers/.test(x))).toEqual([])
      expect.soft(await p.evaluate(() => (window as any).opened)).toEqual([])
    } finally {
      await p.context().route('**/*', r => r.abort().catch(() => {}))
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }
  const focus = () => p.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return 'body'
    if (el.closest('.chat-history')) return 'chat'
    if (el.closest('.workspace-pop')) return 'workspace'
    return el.tagName.toLowerCase()
  })
  // A finger on the sheet's head, pulled down and let go fast: below the lowest stop it closes.
  // The finger lands on whatever is on top at the head's place, as a real one does.
  const pull = () => pop.locator('.wsp-grab-area').evaluate(async (head, dy) => {
    const r = head.getBoundingClientRect(), x = r.left + r.width / 2, y0 = r.top + 10
    const el = document.elementFromPoint(x, y0)!
    const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
    const old = (() => { try { new Touch({ identifier: 1, target: el, clientX: 0, clientY: 0 }); return false } catch { return true } })()
    const touch = (y: number) => old ? doc.createTouch!(window, el, 1, x, y, x, y) : new Touch({ identifier: 1, target: el, clientX: x, clientY: y })
    const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
    const fire = (type: string, t: Touch[], c: Touch[]) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(t), targetTouches: list(t), changedTouches: list(c) }))
    const point = (type: string, y: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
    point('pointerdown', y0); fire('touchstart', [touch(y0)], [touch(y0)])
    let y = y0
    for (let i = 1; i <= 8; i++) {
      await new Promise(res => setTimeout(res, 16))
      y = y0 + (dy * i) / 8
      point('pointermove', y); fire('touchmove', [touch(y)], [touch(y)])
    }
    point('pointerup', y); fire('touchend', [], [touch(y)])
  }, 420)
  // The chat first, then a link to its page: Back has the chat to return to. `first`: the link
  // is the first entry, as a link from outside the app opens it.
  if (first) await f.go(p, `#/c/${thread.id}?w=page@1`)
  else {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-history').first().waitFor()
    await p.evaluate(id => { location.hash = `#/c/${id}?w=page@1` }, thread.id)
  }
  await p.frameLocator('.wsp-frame').locator('h1').waitFor({ timeout: 3000 })
  await frames(p)
  return { p, pop, close, focus, pull, shown: () => pop.locator('.look-versions .num').textContent() }
}
type Q = Awaited<ReturnType<typeof fixture>>
async function ask(q: Q) {
  // As a link in the page asks: he tapped in the page first.
  const frame = (await (await q.pop.locator('.wsp-frame').elementHandle())!.contentFrame())!
  await frame.locator('h1').click()
  await frame.evaluate(url => {
    (window as any).answers = []
    addEventListener('message', e => (window as any).answers.push(e.data))
    parent.postMessage({ jsonrpc: '2.0', id: 7, method: 'ui/open-link', params: { url } }, '*')
  }, asked)
  const dialog = q.p.getByRole('dialog', { name: 'Open this link?' })
  await dialog.waitFor({ timeout: 3000 })
  // He sees it before he acts: its Back entry is written within the frame it first shows (measured
  // below), and a Back in that same frame is one he pressed before it showed, for the Workspace.
  await frames(q.p)
  return dialog
}
// BACK_REPEAT=<n> runs each Back test n times, for the counts of a race.
const REPEAT = Number(process.env['BACK_REPEAT'] ?? 1)
const each = (name: string) => (REPEAT > 1 ? Array.from({ length: REPEAT }, (_, i) => `${name} #${i + 1}`) : [name])

for (const app of [false, true]) {
  const mode = app ? 'app' : 'browser'
  test.skipIf(!behaviour)(`pull close ${mode}: a pull closes as the close button does, focus to the chat`, async () => {
    const q = await fixture(app)
    try {
      await q.pop.focus()
      await q.pull()
      await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
      await frames(q.p)
      expect(await q.focus()).toBe('chat')
    } finally { await q.close() }
  }, 20_000)
  test.skipIf(!behaviour)(`pull close ${mode}: Escape, for comparison`, async () => {
    const q = await fixture(app)
    try {
      await q.pop.focus()
      await q.p.keyboard.press('Escape')
      await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
      await frames(q.p)
      expect(await q.focus()).toBe('chat')
    } finally { await q.close() }
  }, 20_000)
  // Back takes the top layer first: the request is answered no, the Workspace stays. The next
  // Back closes the Workspace, and the keyboard goes to the chat.
  for (const name of each(`pull close ${mode}: Back answers a link request no, then closes`)) test.skipIf(!behaviour)(name, async () => {
    const q = await fixture(app)
    try {
      const dialog = await ask(q)
      const frame = (await (await q.pop.locator('.wsp-frame').elementHandle())!.contentFrame())!
      await q.p.goBack()
      await expect.poll(() => dialog.count(), { timeout: 3000 }).toBe(0)
      await expect.poll(() => frame.evaluate(() => (window as any).answers.filter((a: any) => a.id !== undefined).map((a: any) => [a.id, a.error?.message ?? null]))).toEqual([[7, 'The link was not opened.']])
      expect(await q.pop.count()).toBe(1)
      expect(await q.focus()).toBe('workspace')
      await q.p.goBack()
      await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
      await frames(q.p)
      expect(await q.focus()).toBe('chat')
    } finally { await q.close() }
  }, 20_000)
  // A request open while the sheet is pulled away: the pull is under the dialog and cannot start.
  test.skipIf(!behaviour)(`pull close ${mode}: a pull under an open link request does nothing`, async () => {
    const q = await fixture(app)
    try {
      const dialog = await ask(q)
      await q.pull()
      await frames(q.p)
      expect(await q.pop.count()).toBe(1)
      expect(await dialog.count()).toBe(1)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => dialog.count()).toBe(0)
      expect(await q.focus()).not.toBe('body')
    } finally { await q.close() }
  }, 20_000)
}

// The desktop Workspace leaves by Back the same way: the keyboard goes to the chat it covered.
for (const name of each('pull close desktop: Back closes the Workspace, focus to the chat')) test.skipIf(!behaviour)(name, async () => {
  const q = await fixture(false, true)
  try {
    const dialog = await ask(q)
    await q.p.goBack()
    await expect.poll(() => dialog.count()).toBe(0)
    expect(await q.focus()).toBe('workspace')
    await q.p.goBack()
    await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
    await frames(q.p)
    expect(await q.focus()).toBe('chat')
  } finally { await q.close() }
}, 20_000)

// Back, as decided (preferences section 10, safe Back): a version step is in place, not an entry, so
// stepping and holding the arrow never fill the history; one Back leaves the Workspace for the chat.
for (const desktop of [false, true]) {
  const size = desktop ? 'desktop' : 'phone'
  test.skipIf(!behaviour)(`back ${size}: version steps are in place and one Back returns to the chat`, async () => {
    const q = await fixture(false, desktop)
    try {
      const before = await q.p.evaluate(() => history.length)
      await q.pop.getByRole('button', { name: 'Newer version' }).click()
      await q.pop.getByRole('button', { name: 'Newer version' }).click()
      await expect.poll(q.shown).toBe('v3/3')
      expect(await q.p.evaluate(() => history.length)).toBe(before)
      await q.pop.focus()
      await q.p.goBack()
      await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
      await q.p.waitForTimeout(300)
      expect(await q.pop.count()).toBe(0)
      expect(await q.p.evaluate(() => location.hash)).not.toContain('?w=')
      expect(await q.focus()).toBe('chat')
      await q.p.goForward()
      await q.pop.locator('.wsp-title').waitFor()
      await expect.poll(q.shown).toBe('v3/3')
    } finally { await q.close() }
  }, 20_000)
  // A link from outside opened the app on the Workspace: that entry is the first, and Back leaves
  // the app as a browser's Back from any first page does. Nothing is invented behind it.
  test.skipIf(!behaviour)(`back ${size}: Back from a first entry leaves the app`, async () => {
    const q = await fixture(false, desktop, true)
    try {
      await q.p.goBack()
      await expect.poll(() => q.p.url()).not.toContain('#/c/')
      await q.p.goForward()
      await q.pop.locator('.wsp-title').waitFor()
    } finally { await q.close() }
  }, 20_000)
}
// The desktop keeps a thread's Workspace open as he left it (his choice, kept per thread): an
// address without ?w= for that thread opens it at its newest item, and Back to the entry before
// he opened it closes it.
test.skipIf(!behaviour)('back desktop: a kept-open Workspace stays for a bare address and Back before Open closes it', async () => {
  const q = await fixture(false, true)
  try {
    await q.p.goBack()
    await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
    const button = q.p.locator('.chat-header button.fold[aria-label^="Workspace"]')
    await button.click()
    await q.pop.locator('.wsp-title').waitFor()
    const thread = await q.p.evaluate(() => location.hash.split('?')[0]!)
    await q.p.evaluate(h => { location.hash = h }, thread)
    await q.p.waitForTimeout(400)
    expect(await q.pop.count()).toBe(1)
    await q.p.goBack()
    await q.p.goBack()
    await expect.poll(() => q.pop.count(), { timeout: 3000 }).toBe(0)
  } finally { await q.close() }
}, 20_000)

// A layer's Back entry follows its first paint by at most a frame (useBackEntry writes it once the
// steps of layers.ts have landed): no Back a person can press after seeing the request reaches the
// Workspace's entry instead.
for (const size of ['desktop', 'phone'] as const) for (const name of each(`back ${size}: the link request has its Back entry within the frame it first shows`)) test.skipIf(!behaviour)(name, async () => {
  const q = await fixture(false, size === 'desktop')
  try {
    await q.p.evaluate(() => {
      const w = window as any
      w.shown = 0
      const base = (history.state?.layers ?? []).length
      const tick = () => {
        const d = document.querySelector('[role=dialog]')
        const entry = (history.state?.layers ?? []).length > base
        if (d && d.getClientRects().length && !entry) w.shown++
        if (!entry || !d) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const frame = (await (await q.pop.locator('.wsp-frame').elementHandle())!.contentFrame())!
    await frame.locator('h1').click()
    await frame.evaluate(url => parent.postMessage({ jsonrpc: '2.0', id: 7, method: 'ui/open-link', params: { url } }, '*'), asked)
    await q.p.getByRole('dialog', { name: 'Open this link?' }).waitFor({ timeout: 3000 })
    await expect.poll(() => q.p.evaluate(() => (history.state?.layers ?? []).length)).toBeGreaterThan(0)
    expect(await q.p.evaluate(() => (window as any).shown)).toBeLessThanOrEqual(1)
  } finally { await q.close() }
}, 20_000)
