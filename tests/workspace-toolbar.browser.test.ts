// Workspace's live title menu. Only a disposable demo thread, synthetic lists
// and inert frames. Count the menu's attempted destinations before navigation.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { servesPage } from './made-page.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import type { Page } from 'playwright-core'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
const site = 'http://127.0.0.1:49152'
const date = new Date().toISOString()
const html = '<!doctype html><body style="height:4000px"><h1>Reader</h1></body>'
const reading = (v: number) => ({ name: v === 1 ? 'reading.md' : `reading-${v}.md`, attachment: Buffer.from(
  '## Details\n' + Array.from({ length: 65 }, (_, n) => `Paragraph ${n} in version ${v}.`).join('\n\n')) })
const link = (v = 1) => ({ id: 'site', kind: 'site', title: 'Preview', machine: 'kimaki', v, updated_at: date, versions: [], seen_v: v,
  site: { status: 'running', path: '/', port: 4100 + v, url: `${site}/preview-${v}` } })
const page = (id: string, title: string, v = 1, first = 100) => ({ id, title, v, kind: 'html', machine: 'kimaki', updated_at: date, seen_v: v,
  versions: Array.from({ length: v }, (_, i) => ({ v: i + 1, at: date, filename: `${id}.html`, size: html.length,
    content_type: 'text/html', url: `/attachments/${first+i}/${id}.html`, page_url: `/toolbar-frame/${id}/${first+i}` })) })
const frames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
type Size = 'desktop' | 'phone'
type Kind = 'page' | 'site' | 'file'
async function fixture(size: Size, kind: Kind) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Toolbar checks' })
  await thread.send({ content: 'Reading', files: [reading(1)] })
  const p = await f.page(size)
  const events = await pairedEvents(f, p)
  const errors: string[] = []
  const calls: string[] = []
  p.on('pageerror', e => {
    // fold-kit seeds preferences in every document, including opaque frames.
    if (/sandboxed|allow-same-origin|access control checks/.test(e.message) && /bootstrap\.js|<anonymous>/.test(e.stack ?? '')) return
    errors.push(e.name)
  })
  let items = [page('page', 'Report'), link(), page('other', 'Notes', 1, 200)]
  let status = 200
  const list = `**/client/threads/${thread.id}/workspace`
  await p.route(`${f.origin}/`, async r => {
    const response = await r.fetch()
    const policy = response.headers()['content-security-policy']!.replace('frame-src ', `frame-src ${site} `)
    await r.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } })
  })
  await p.route(list, r => r.fulfill({ status, json: { items, thread_id: thread.id } }))
  await p.route('**/toolbar-frame/**', servesPage(html))
  await p.route('**/attachments/*/*.html*', r => r.fulfill({ contentType: 'text/html', body: html }))
  await p.route(`${site}/**`, r => r.fulfill({ contentType: 'text/html', body: html }))
  await p.route('**/client/threads/*/workspace/**', r => { calls.push(r.request().method()); return r.fulfill({ json: {} }) })
  await p.addInitScript(() => {
    if (window !== top) return
    const a = (window as any).attempts = { rows: [] as string[], outside: 0 }
    window.open = () => { a.outside++; return null }
    addEventListener('click', e => {
      if ((e.target as Element).closest('.workspace-pop a')) { e.preventDefault(); a.outside++ }
    }, true)
    const push = history.pushState.bind(history)
    history.pushState = (state, unused, url) => {
      if (url && String(url).includes('?w=')) { a.rows.push(String(url).split('?w=')[1]!); return }
      push(state, unused, url)
    }
  })
  const pop = p.locator('.workspace-pop'), title = pop.locator('.wsp-title')
  const menu = p.locator('.sheet-layer:not([data-leaving]) .wsl-sheet')
  const row = (label: string) => menu.locator('.sheet-item', { hasText: new RegExp(`^${label}`) })
  const choice = row('Notes')
  const book = kind === 'file' ? pop.locator('.look-body') : p.frameLocator(kind === 'site' ? '.wss-frame' : '.wsp-frame').locator('html')
  const place = (value?: number) => book.evaluate((el, y) => { if (y !== undefined) el.scrollTop = y; return el.scrollTop }, value)
  const state = () => p.evaluate(() => {
    const el = document.activeElement!
    return { ...((window as any).attempts as { rows: string[]; outside: number }), route: location.hash.split('?w=')[1],
      layers: history.state?.layers?.length ?? 0, menus: document.querySelectorAll('.sheet-layer:not([data-leaving])').length,
      focus: el.closest('.sheet') ? 'menu' : el.matches('.wsp-title') ? 'title' : el.closest('.workspace-pop') ? 'workspace' : el.tagName }
  })
  const open = async () => {
    await title.press('Enter')
    await choice.waitFor()
    await expect.poll(async () => (await state()).layers).toBe(1)
    expect(await menu.evaluate(el => el.closest('.sheet-layer')!.classList.contains('phone'))).toBe(size === 'phone')
  }
  const closed = async () => {
    await expect.poll(async () => { const s = await state(); return [s.menus, s.layers] }).toEqual([0, 0])
    await frames(p)
  }
  const update = async (change: string) => {
    status = change === 'deny' ? 403 : 200
    if (change === 'return') items.push(page('other', 'Notes', 1, 200))
    if (change === 'renew') {
      const notes = page('other', 'Notes', 1, 200)
      notes.versions[0]!.url += '?renewed=1'
      items[2] = notes
    }
    if (change === 'drop-current') items = items.filter(x => x.id !== 'page')
    if (change === 'third') items[0] = page('page', 'Report', 3)
    if (change === 'advance') items[0] = page('page', 'Report', 2)
    if (change === 'replace') items[2] = page('other', 'Notes', 1, 300)
    if (change === 'newer') items[2] = page('other', 'Notes', 2, 200)
    if (change === 'site') items[1] = link(2)
    if (change === 'remove') items = items.filter(x => x.id !== 'other')
    if (change === 'insert') items = [page('extra', 'Extra', 1, 400), ...items]
    const response = p.waitForResponse(list)
    await events.send(JSON.stringify(change === 'deny' ? { t: 'ACCESS_CHANGED', d: { guild_id: thread.guildId } } :
      { t: change === 'remove' ? 'WORKSPACE_ITEM_CLOSED' : 'WORKSPACE_ITEM', d: { thread_id: thread.id, id: change === 'advance' ? 'page' : 'other', v: 2 } }))
    expect((await response).status()).toBe(status)
    await (await response).finished()
    await frames(p)
  }
  const revise = async () => {
    await thread.send({ content: 'Reading again', files: [reading(2)] })
    await f.hub.events.flush()
    await p.locator('.chat-history', { hasText: 'Reading again' }).waitFor()
  }
  const close = async () => {
    try {
      expect(calls).toEqual([])
      expect.soft(errors).toEqual([])
      expect((await state()).outside).toBe(0)
    } finally { await p.context().close() }
  }
  try {
    await f.go(p, `#/c/${thread.id}?w=${kind === 'file' ? 'reading.md' : kind}@1`)
    await title.waitFor()
    if (kind === 'file') await pop.locator('.look-doc h2').waitFor()
    else await book.locator('h1').waitFor()
    await frames(p)
    return { p, pop, menu, title, row, choice, place, state, open, closed, update, revise, close }
  } catch (e) { await p.context().close(); throw e }
}

// Hold only zero-delay callbacks scheduled when the sheet spends its Back
// entry. The actual menu click, history traversal and list updates run normally.
async function defer(p: Page) {
  await p.evaluate(() => {
    const wait = window.setTimeout
    const todo: (() => void)[] = []
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms !== 0 || typeof fn !== 'function') return wait(fn, ms, ...args)
      todo.push(() => fn(...args))
      return -1000 - todo.length
    }) as typeof window.setTimeout
    ;(window as any).resume = () => { window.setTimeout = wait }
    ;(window as any).deliver = () => { const n = todo.length; for (const fn of todo.splice(0)) fn(); return n }
  })
}
for (const size of ['desktop','phone'] as const) {
  for (const kind of ['page','site','file'] as const) {
    test.skipIf(!behaviour)(`toolbar ${size} ${kind}: refresh, insertion, resize and Escape keep the reader`, async () => {
      const q = await fixture(size, kind)
      try {
        expect(await q.place(236)).toBe(236)
        await q.open()
        await q.choice.focus()
        await q.update('same')
        expect(await q.choice.evaluate(el => document.activeElement === el)).toBe(true)
        expect(await q.place()).toBe(236)
        await q.update('insert')
        await q.row('Extra').waitFor()
        if (kind === 'file') await q.revise()
        await q.p.setViewportSize(size === 'phone' ? { width: 420, height: 790 } : { width: 1070, height: 750 })
        await frames(q.p)
        expect(await q.state()).toMatchObject({ menus: 1, layers: 1, focus: 'menu', rows: [] })
        expect(await q.place()).toBe(236)
        await q.p.keyboard.press('Escape')
        await q.closed()
        expect(await q.state()).toMatchObject({ focus: 'title', rows: [] })
        expect(await q.place()).toBe(236)
      } finally { await q.close() }
    }, 25_000)
  }
  for (const change of ['same','insert','remove','replace','newer','site','deny','reopen','file'] as const) {
    test.skipIf(!behaviour)(`toolbar ${size} deferred ${change}`, async () => {
      const q = await fixture(size, change === 'site' ? 'file' : 'page')
      try {
        await q.open()
        const target = change === 'site' ? q.row('Preview') : change === 'file' ? q.row('reading') : q.choice
        await target.waitFor()
        await defer(q.p)
        if (size === 'phone') await target.tap()
        else await target.click()
        await q.closed()
        await q.p.evaluate(() => (window as any).resume())
        expect((await q.state()).rows).toEqual([])
        if (change === 'reopen') await q.open()
        else if (change === 'file') { await q.revise(); await frames(q.p) }
        else await q.update(change)
        const count = await q.p.evaluate(() => (window as any).deliver())
        expect(count).toBeGreaterThan(0)
        await frames(q.p)
        const result = await q.state()
        expect(result.rows).toEqual(change === 'same' || change === 'insert' ? ['other@1'] : [])
        if (change === 'reopen') expect(result).toMatchObject({ menus: 1, layers: 1, focus: 'menu' })
      } finally { await q.close() }
    }, 25_000)
  }
  test.skipIf(!behaviour)(`toolbar ${size} advancing current page survives Escape`, async () => {
    const q = await fixture(size, 'page')
    try {
      await q.open()
      await q.update('advance')
      await expect.poll(() => q.row('Report').textContent()).toContain('v2')
      expect(await q.state()).toMatchObject({ layers: 1, menus: 1 })
      await q.p.keyboard.press('Escape')
      await q.closed()
      expect(await q.state()).toMatchObject({ route: 'page@2', rows: [], focus: 'title' })
    } finally { await q.close() }
  }, 25_000)
  test.skipIf(!behaviour)(`toolbar ${size} removal of focused row leaves menu usable`, async () => {
    const q = await fixture(size, 'site')
    try {
      await q.open()
      await q.choice.focus()
      await q.update('remove')
      await q.choice.waitFor({ state: 'detached' })
      expect(await q.state()).toMatchObject({ focus: 'menu', menus: 1, rows: [] })
      await q.p.keyboard.press('Escape')
      await q.closed()
      expect((await q.state()).focus).toBe('title')
    } finally { await q.close() }
  }, 25_000)
}

for (const change of ['same','replace','resize','remove','deny'] as const) {
  test.skipIf(!behaviour)(`toolbar phone held press across ${change}`, async () => {
    const q = await fixture('phone', 'page')
    try {
      await q.open()
      const pointer = { bubbles: true, pointerType: 'touch', pointerId: 8, isPrimary: true }
      await q.choice.dispatchEvent('pointerdown', pointer)
      if (change === 'resize') await q.p.setViewportSize({ width: 412, height: 790 })
      else await q.update(change)
      await frames(q.p)
      const end = change === 'deny' ? q.pop : change === 'remove' ? q.row('Preview') : q.choice
      await end.dispatchEvent('pointerup', pointer)
      await end.dispatchEvent('click', { detail: 1, bubbles: true, cancelable: true })
      await frames(q.p)
      if (change === 'same') {
        await expect.poll(async () => (await q.state()).rows, { timeout: 2000 }).toEqual(['other@1'])
        await q.closed()
      } else if (change === 'deny') {
        await q.closed()
        expect((await q.state()).rows).toEqual([])
      } else {
        expect(await q.state()).toMatchObject({ menus: 1, layers: 1, rows: [] })
        await q.row('Preview').tap()
        await expect.poll(async () => (await q.state()).rows).toEqual(['site@1'])
      }
    } finally { await q.close() }
  }, 25_000)
}

test.skipIf(!behaviour)('toolbar phone resize during animated dismissal does not reopen the menu', async () => {
  const q = await fixture('phone', 'file')
  try {
    await q.p.emulateMedia({ reducedMotion: 'no-preference' })
    await q.open()
    await q.p.evaluate(() => {
      const el = document.querySelector('.sheet-layer')!
      const observer = new MutationObserver(() => {
        if (!el.hasAttribute('data-leaving')) return
        observer.disconnect()
        el.getAnimations({ subtree: true }).forEach(a => a.pause())
      })
      observer.observe(el, { attributes: true })
    })
    await q.p.keyboard.press('Escape')
    await q.p.locator('.sheet-layer[data-leaving]').waitFor({ state: 'attached' })
    await q.update('same')
    await q.p.setViewportSize({ width: 430, height: 820 })
    await q.p.evaluate(() => document.querySelectorAll('.sheet-layer[data-leaving]').forEach(el => el.getAnimations({ subtree: true }).forEach(a => a.finish())))
    await q.closed()
    expect(await q.state()).toMatchObject({ focus: 'title', rows: [] })
    await q.open()
    await q.p.keyboard.press('Escape')
    await q.closed()
  } finally { await q.close() }
}, 25_000)

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`toolbar ${size} crosses breakpoint and returns to the same menu`, async () => {
    const q = await fixture(size, 'site')
    try {
      await q.place(198)
      await q.open()
      await q.choice.focus()
      for (const phone of [size !== 'phone', size === 'phone']) {
        await q.p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1210, height: 830 })
        await expect.poll(() => q.menu.evaluate(el => el.closest('.sheet-layer')!.classList.contains('phone'))).toBe(phone)
        await frames(q.p)
        expect(await q.choice.evaluate(el => document.activeElement === el)).toBe(true)
        expect(await q.state()).toMatchObject({ menus: 1, layers: 1, rows: [] })
        expect(await q.place()).toBe(198)
      }
      await q.p.keyboard.press('Escape')
      await q.closed()
      expect((await q.state()).focus).toBe('title')
    } finally { await q.close() }
  }, 25_000)
}

for (const input of ['mouse','Space'] as const) for (const change of ['same','replace','newer'] as const) {
  test.skipIf(!behaviour)(`toolbar desktop held ${input} across ${change}`, async () => {
    const q = await fixture('desktop', 'page')
    try {
      await q.open()
      await q.choice.focus()
      if (input === 'Space') await q.p.keyboard.down('Space')
      else { await q.choice.hover(); await q.p.mouse.down() }
      await q.update(change)
      if (input === 'Space') await q.p.keyboard.up('Space')
      else await q.p.mouse.up()
      await frames(q.p)
      if (change === 'same') {
        await q.closed()
        expect((await q.state()).rows).toEqual(['other@1'])
      } else {
        expect(await q.state()).toMatchObject({ menus: 1, layers: 1, rows: [] })
        await q.choice.click()
        await q.closed()
        expect((await q.state()).rows).toEqual([change === 'replace' ? 'other@1' : 'other@2'])
      }
    } finally { await q.close() }
  }, 25_000)
}
for (const change of ['same','insert','replace','remove','deny'] as const) {
  test.skipIf(!behaviour)(`toolbar phone choice during animated exit and ${change}`, async () => {
    const q = await fixture('phone', 'file')
    try {
      await q.p.emulateMedia({ reducedMotion: 'no-preference' })
      await q.open()
      await q.p.evaluate(() => {
        const el = document.querySelector('.sheet-layer')!
        const observer = new MutationObserver(() => {
          if (!el.hasAttribute('data-leaving')) return
          observer.disconnect()
          el.getAnimations({ subtree: true }).forEach(a => a.pause())
        })
        observer.observe(el, { attributes: true })
      })
      await q.choice.tap()
      await q.p.locator('.sheet-layer[data-leaving]').waitFor({ state: 'attached' })
      await q.update(change)
      expect((await q.state()).rows).toEqual([])
      await q.p.evaluate(() => document.querySelectorAll('.sheet-layer[data-leaving]').forEach(el => el.getAnimations({ subtree: true }).forEach(a => a.finish())))
      await q.closed()
      expect((await q.state()).rows).toEqual(change === 'same' || change === 'insert' ? ['other@1'] : [])
    } finally { await q.close() }
  }, 25_000)
}

for (const size of ['desktop', 'phone'] as const) {
  for (const change of ['return','regrant','renew'] as const) {
    test.skipIf(!behaviour)(`toolbar ${size} pending action across ${change}`, async () => {
      const q = await fixture(size, 'file')
      try {
        await q.open()
        await defer(q.p)
        await q.choice.click()
        await q.closed()
        await q.p.evaluate(() => (window as any).resume())
        if (change !== 'renew') await q.update(change === 'return' ? 'remove' : 'deny')
        await q.update(change)
        expect(await q.p.evaluate(() => (window as any).deliver())).toBeGreaterThan(0)
        await frames(q.p)
        expect((await q.state()).rows).toEqual(change === 'renew' ? ['other@1'] : [])
        await q.open()
        await q.p.keyboard.press('Escape')
        await q.closed()
      } finally { await q.close() }
    }, 25_000)
  }
  test.skipIf(!behaviour)(`toolbar ${size} selected item gone keeps remaining choices and exits once`, async () => {
    const q = await fixture(size, 'page')
    try {
      await q.open()
      await q.row('Report').focus()
      await q.update('drop-current')
      await q.pop.locator('.wsp-empty').waitFor()
      await q.row('Report').waitFor({ state: 'detached' })
      expect(await q.state()).toMatchObject({ focus: 'menu', layers: 1, menus: 1, rows: [] })
      await q.p.keyboard.press('ArrowDown')
      expect(await q.p.locator('.wsl-sheet .sheet-item').first().evaluate(el => el === document.activeElement)).toBe(true)
      expect(await q.row('Preview').count()).toBe(1)
      await q.p.keyboard.press('Escape')
      await q.closed()
      expect(['title','workspace']).toContain((await q.state()).focus)
    } finally { await q.close() }
  }, 25_000)
  test.skipIf(!behaviour)(`toolbar ${size} intentional older page stays put through publication and Back`, async () => {
    const q = await fixture(size, 'page')
    try {
      await q.update('advance')
      await expect.poll(async () => (await q.state()).route).toBe('page@2')
      await q.pop.getByRole('button', { name: 'Older version' }).click()
      await expect.poll(async () => (await q.state()).route).toBe('page@1')
      await q.open()
      await q.update('third')
      await expect.poll(() => q.row('Report').textContent()).toContain('v3')
      await q.p.evaluate(() => history.back())
      await q.closed()
      expect(await q.state()).toMatchObject({ route: 'page@1', rows: [] })
    } finally { await q.close() }
  }, 25_000)
}
