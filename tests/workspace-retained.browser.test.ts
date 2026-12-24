// Layers the Workspace keeps open over a file: a page's request to open a
// link, and enlarged pictures. Each belongs to what asked for it or showed it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Frame, Locator, Page } from 'playwright-core'
import { servesPage } from './made-page.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { KEEP_OUTSIDE } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
type Kind = 'page' | 'image'
type Counts = { opened: string[]; links: string[] }
const frames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
const date = new Date().toISOString()
const html = '<!doctype html><body style="height:4000px"><h1>Local</h1></body>'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const asked = 'https://example.com/asked'
const page = (vs: number[], first = 100, suffix = '') => ({
  id: 'page', kind: 'html', machine: 'kimaki', title: 'Report', v: vs.at(-1)!, seen_v: 99, updated_at: date,
  versions: vs.map(v => ({ v, at: date, size: html.length, content_type: 'text/html', filename: 'report.html',
    url: `/attachments/${first + v}/report.html${suffix}`, page_url: `/direct-frame/${first + v}${suffix}` })),
})
const pictures = (ids: number[], suffix = '') => ids.map((id, i) => {
  const filename = i ? `pic-${i + 1}.png` : 'pic.png'
  return { id: String(id), filename, size: png.length, content_type: 'image/png', width: 64, height: 64, url: `/attachments/${id}/${filename}${suffix}` }
})

async function fixture(kind: Kind, phone: boolean, version = 3) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Retained layers' })
  const carrier = await thread.send('Local fixture')
  const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' })
  const events = await pairedEvents(f, p)
  const errors: string[] = [], writes: string[] = []
  p.on('pageerror', e => {
    if (/sandboxed|allow-same-origin|access control checks/.test(e.message) && /bootstrap\.js|<anonymous>/.test(e.stack ?? '')) return
    errors.push(e.name)
  })
  p.on('download', () => errors.push('download'))
  p.on('popup', () => errors.push('popup'))
  const pop = p.locator('.workspace-pop')
  const list = `**/client/threads/${thread.id}/workspace`
  let report = page([1, 2, 3]), status = 200, files = pictures([501, 502, 503])
  let message: Record<string, unknown> = {}
  await p.route('**/direct-frame/**', servesPage(html))
  await p.route('**/attachments/**', r => r.request().url().includes('.png')
    ? r.fulfill({ contentType: 'image/png', body: png }) : r.fulfill({ contentType: 'text/html', body: html }))
  await p.route(list, r => r.fulfill({ status, json: { items: kind === 'page' ? [report] : [], thread_id: thread.id } }))
  await p.route(`**/client/channels/${thread.id}/messages?**`, async r => {
    if (new URL(r.request().url()).searchParams.has('before')) return r.fulfill({ json: { messages: [], hasMore: false } })
    const response = await r.fetch()
    const data = await response.json()
    for (const m of data.messages) if (m.id === carrier.id) {
      message = { ...m }
      if (kind === 'image') m.attachments = files
    }
    await r.fulfill({ json: { ...data, hasMore: false } })
  })
  await p.route('**/client/**', r => {
    if (r.request().method() === 'GET') return r.fallback()
    writes.push(new URL(r.request().url()).pathname.split('/').at(-1)!)
    return r.fulfill({ json: {} })
  })
  await p.addInitScript(KEEP_OUTSIDE)
  await p.addInitScript(() => {
    if (top !== window) return
    const c: Counts = (window as any).retained = { opened: (window as any).opened, links: [] }
    const stop = (e: MouseEvent) => {
      const a = (e.target as Element).closest('a')
      if (!a || e.defaultPrevented) return
      c.links.push(new URL(a.href).pathname)
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    document.addEventListener('click', stop, true)
    document.addEventListener('auxclick', stop, true)
  })
  const counts = () => p.evaluate(() => (window as any).retained as Counts)
  const event = (t: string, d: object) => events.send(JSON.stringify({ t, d }))
  const update = async (change: string) => {
    if (change === 'resize') {
      await p.setViewportSize(phone ? { width: 1210, height: 830 } : { width: 390, height: 844 })
      await expect.poll(() => p.evaluate(() => matchMedia('(max-width: 767px)').matches)).toBe(!phone)
    } else if (change === 'deny' || change === 'grant' || change === 'access') {
      status = change === 'deny' ? 403 : 200
      const wait = p.waitForResponse('**/client/state')
      await event('ACCESS_CHANGED', { guild_id: thread.guildId })
      await (await wait).finished()
      if (change === 'deny') await pop.locator('.wsp-empty').waitFor({ timeout: 3000 })
      await p.waitForTimeout(300)
    } else if (kind === 'image') {
      if (change === 'remove') files = pictures([501, 502])
      if (change === 'return') files = pictures([501, 502, 503])
      if (change === 'replace') files = pictures([501, 502, 601])
      if (change === 'advance') files = [...pictures([501, 502, 503]), ...pictures([501, 502, 503, 504]).slice(3)]
      if (change === 'renew') files = pictures([501, 502, 503], '?renewed=1')
      await event('MESSAGE_UPDATE', { ...message, attachments: files })
    } else {
      if (change === 'replace') report = page([1, 2, 3], 200)
      if (change === 'advance') report = page([1, 2, 3, 4])
      if (change === 'renew') report = page([1, 2, 3], 100, '?renewed=1')
      const wait = p.waitForResponse(list)
      await event('WORKSPACE_ITEM', { thread_id: thread.id, id: 'page', v: report.v })
      await (await wait).finished()
    }
    await frames(p)
  }
  const dispose = async () => {
    await p.context().route('**/*', r => r.abort())
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
  const close = async () => {
    try {
      expect.soft(errors).toEqual([])
      expect.soft(writes.filter(x => /actions|messages|answers/.test(x))).toEqual([])
    } finally { await dispose() }
  }
  const focus = () => p.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return 'body'
    if (el.closest('.lightbox')) return 'lightbox'
    if (el.closest('[role=dialog]')) return 'dialog'
    if (el.closest('.workspace-pop')) return 'workspace'
    return el.tagName.toLowerCase()
  })
  const route = kind === 'page' ? `page@${version}` : `pic.png@${version}`
  try {
    await f.go(p, `#/c/${thread.id}?w=${route}`)
    await pop.locator('.wsp-title').waitFor()
    if (kind === 'page') await p.frameLocator('.wsp-frame').locator('h1').waitFor({ timeout: 3000 })
    else await pop.locator('img.look-image').waitFor({ timeout: 3000 })
    await frames(p)
    return { p, pop, update, counts, close, focus }
  } catch (e) { await dispose(); throw e }
}
type Q = Awaited<ReturnType<typeof fixture>>

async function frameOf(q: Q): Promise<Frame> {
  const handle = await q.pop.locator('.wsp-frame').elementHandle()
  return (await handle!.contentFrame())!
}
// The page asks, as a link in it would, with focus inside the page.
async function ask(q: Q) {
  const frame = await frameOf(q)
  await frame.locator('h1').click()
  await frame.evaluate(url => parent.postMessage({ jsonrpc: '2.0', id: 7, method: 'ui/open-link', params: { url } }, '*'), asked)
  const dialog = q.p.getByRole('dialog', { name: 'Open this link?' })
  await dialog.waitFor({ timeout: 3000 })
  await q.p.waitForTimeout(150)
  return dialog
}
async function hold(q: Q, button: Locator, phone: boolean) {
  if (phone) {
    // The finger lifts from the element it went down on, even if that went.
    const pointer = { bubbles: true, pointerType: 'touch', pointerId: 15, isPrimary: true }
    const el = (await button.elementHandle())!
    await el.dispatchEvent('pointerdown', pointer)
    return async () => {
      await el.dispatchEvent('pointerup', pointer)
      await el.dispatchEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    }
  }
  await button.hover()
  await q.p.mouse.down()
  return () => q.p.mouse.up()
}
const mark = (l: Locator) => l.evaluate(el => { (el as any).retainedMark = 1 })
const marked = (l: Locator) => l.evaluate(el => (el as any).retainedMark === 1).catch(() => false)

for (const phone of [false, true]) {
  const size = phone ? 'phone' : 'desktop'
  // A link request belongs to the page instance that asked. A version or a
  // replacement under the same item is another page, which did not ask.
  for (const change of ['advance', 'replace'] as const) for (const input of ['after', 'held'] as const) {
    test.skipIf(!behaviour)(`retained ${size} link request retires on ${change} (${input})`, async () => {
      const q = await fixture('page', phone)
      try {
        const dialog = await ask(q)
        const open = dialog.getByRole('button', { name: 'Open link' })
        const lift = input === 'held' ? await hold(q, open, phone) : null
        await q.update(change)
        if (change === 'advance') await expect.poll(() => q.pop.locator('.look-versions .num').textContent()).toBe('v4/4')
        await frames(q.p)
        await lift?.()
        if (!lift && await open.isVisible()) await open.click({ timeout: 1000 }).catch(() => {})
        await frames(q.p)
        expect((await q.counts()).opened).toEqual([])
        await expect.poll(() => dialog.count(), { timeout: 2000 }).toBe(0)
        expect(await q.focus()).not.toBe('body')
      } finally { await q.close() }
    }, 20_000)
  }
  // The page that asked is still the one shown: its request stands.
  for (const change of ['renew', 'resize', 'access', 'pinned'] as const) {
    test.skipIf(!behaviour)(`retained ${size} link request kept through ${change}`, async () => {
      const q = await fixture('page', phone, change === 'pinned' ? 2 : 3)
      try {
        const dialog = await ask(q)
        const open = dialog.getByRole('button', { name: 'Open link' })
        await mark(open)
        await q.update(change === 'pinned' ? 'advance' : change)
        if (change === 'pinned') await expect.poll(() => q.pop.locator('.look-versions .num').textContent()).toBe('v2/4')
        expect(await marked(open)).toBe(true)
        expect((await q.counts()).opened).toEqual([])
        await open.click()
        await frames(q.p)
        expect((await q.counts()).opened).toEqual([asked])
        await expect.poll(() => dialog.count()).toBe(0)
      } finally { await q.close() }
    }, 20_000)
  }
  test.skipIf(!behaviour)(`retained ${size} link request does not come back after access returns`, async () => {
    const q = await fixture('page', phone)
    try {
      const dialog = await ask(q)
      await q.update('deny')
      await expect.poll(() => dialog.count()).toBe(0)
      await q.update('grant')
      await q.p.frameLocator('.wsp-frame').locator('h1').waitFor({ timeout: 3000 })
      await frames(q.p)
      expect(await dialog.count()).toBe(0)
      expect((await q.counts()).opened).toEqual([])
    } finally { await q.close() }
  }, 20_000)

  // Enlarged pictures show the versions he enlarged. One taken away ends
  // the view; its return is not a request to show it again.
  const enlarge = async (q: Q) => {
    if (phone) await q.pop.locator('img.look-image').tap()
    else await q.pop.locator('img.look-image').click()
    const box = q.p.locator('.lightbox')
    await box.waitFor({ timeout: 3000 })
    await frames(q.p)
    return box
  }
  for (const change of ['return', 'replace'] as const) {
    test.skipIf(!behaviour)(`retained ${size} enlarged picture ends on ${change === 'return' ? 'removal and return' : 'replacement'}`, async () => {
      const q = await fixture('image', phone)
      try {
        const box = await enlarge(q)
        await q.update(change === 'return' ? 'remove' : 'replace')
        await expect.poll(() => box.count()).toBe(0)
        if (change === 'return') {
          await q.update('return')
          await q.pop.locator('img.look-image').waitFor()
          await frames(q.p)
          await q.p.waitForTimeout(200)
        }
        expect(await box.count()).toBe(0)
        expect(await q.focus()).not.toBe('body')
        expect((await q.counts()).links).toEqual([])
      } finally { await q.close() }
    }, 20_000)
  }
  for (const change of ['renew', 'advance', 'resize', 'access'] as const) {
    test.skipIf(!behaviour)(`retained ${size} enlarged picture kept through ${change}`, async () => {
      const q = await fixture('image', phone)
      try {
        const box = await enlarge(q)
        await mark(box)
        expect(await q.focus()).toBe('lightbox')
        await q.update(change)
        if (change === 'advance') await expect.poll(() => q.pop.locator('.look-versions .num').textContent()).toBe('v4/4')
        await frames(q.p)
        expect(await marked(box)).toBe(true)
        expect(await q.focus()).toBe('lightbox')
        expect(await box.locator('.lightbox-meta, .lightbox-count').textContent()).toContain('3 of 3')
        await q.p.keyboard.press('Escape')
        await expect.poll(() => box.count()).toBe(0)
        expect(await q.pop.count()).toBe(1)
        expect(await q.focus()).not.toBe('body')
      } finally { await q.close() }
    }, 20_000)
  }
}

test.skipIf(!behaviour)('retained desktop enlarged picture: Escape, close and reopen', async () => {
  const q = await fixture('image', false)
  try {
    await q.pop.locator('img.look-image').click()
    const box = q.p.locator('.lightbox')
    await box.waitFor()
    await q.p.keyboard.press('Escape')
    await expect.poll(() => box.count()).toBe(0)
    expect(await q.pop.count()).toBe(1)
    expect(await q.focus()).toBe('workspace')
    await q.p.keyboard.press('Escape')
    await expect.poll(() => q.pop.count()).toBe(0)
    const opener = q.p.locator('.chat-header button.fold[aria-label^="Workspace"]')
    // Opened by its address, not the button: focus goes to the chat it covered.
    expect(await q.p.evaluate(() => document.activeElement?.closest('.chat-history')?.className ?? document.activeElement?.outerHTML.slice(0, 120))).toContain('chat-history')
    await opener.click()
    await q.pop.locator('img.look-image').waitFor()
    await frames(q.p)
    expect(await box.count()).toBe(0)
    // A key enlarges it too, and Escape gives the picture back its focus.
    const picture = q.pop.getByRole('button', { name: /^pic/ }).and(q.pop.locator('img'))
    await picture.focus()
    await q.p.keyboard.press('Enter')
    await box.waitFor()
    await q.p.keyboard.press('Escape')
    await expect.poll(() => box.count()).toBe(0)
    expect(await picture.evaluate(el => el === document.activeElement)).toBe(true)
  } finally { await q.close() }
}, 20_000)
