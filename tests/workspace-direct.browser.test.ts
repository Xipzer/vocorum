// Direct Workspace controls on a disposable hub. Stop links at document
// capture (the mobile export boundary), and count route requests at history.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { rewriteState } from './helpers.ts'
import { snowflake } from '../src/config.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })
type Kind = 'page' | 'site' | 'file' | 'board'
type Input = 'mouse' | 'touch' | 'Space' | 'middle'
const frames = (p: Page) => p.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
const site = 'http://127.0.0.1:49153'
const date = new Date().toISOString()
const html = '<!doctype html><body style="height:4000px"><h1>Local</h1></body>'
const markdown = '# Local\n\n' + 'A paragraph.\n\n'.repeat(85)
const prompt = '```board:actions\n' + JSON.stringify({ id: 'choice', prompt: 'Example', options: [{ id: 'one', label: 'Example 1', send: 'Local' }] }) + '\n```\n\n'
const page = (vs: number[], first = 100, suffix = '') => ({
  id: 'page', kind: 'html', machine: 'kimaki', title: 'Report', v: vs.at(-1)!, seen_v: 99, updated_at: date,
  versions: vs.map(v => ({ v, at: date, size: html.length, content_type: 'text/html', filename: 'report.html',
    url: `/attachments/${first + v}/report.html${suffix}`, page_url: `/direct-frame/${first + v}${suffix}` })),
})
const preview = (v = 1, url = site + '/test') => ({
  id: 'site', title: 'Preview', kind: 'site', machine: 'kimaki', v, versions: [], updated_at: date, seen_v: v,
  site: { status: 'running', port: 4600 + v, path: '/test', url },
})
const docs = (ids: number[], suffix = '') => ids.map((id,i) => {
  const filename = i ? `sample-${i+1}.md` : 'sample.md'
  return { id: String(id), filename, size: markdown.length, content_type: 'text/markdown', url: `/attachments/${id}/${filename}${suffix}` }
})
type Counts = { links: string[]; routes: string[]; active: boolean[]; outside: number; block: boolean }
async function fixture(kind: Kind, version: number, phone: boolean, more = false, ios = false, buried = false, legacy = false) {
  const thread = await f.demo.kimaki.threads.create({ name: 'Direct controls' })
  const carrier = await thread.send('Local fixture')
  const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, { ios: legacy ? [] : ios })
  const events = await pairedEvents(f, p)
  const next = snowflake()
  let viewer = false
  await rewriteState(p, s => {
    if (viewer) s.device.id = next
    return s
  })
  const errors: string[] = [], writes: string[] = []
  p.on('pageerror', e => {
    if (/sandboxed|allow-same-origin|access control checks/.test(e.message) && /bootstrap\.js|<anonymous>/.test(e.stack ?? '')) return
    errors.push(e.name)
  })
  p.on('download', () => errors.push('download'))
  p.on('popup', () => errors.push('popup'))
  const pop = p.locator('.workspace-pop')
  const control = (name: string) => pop.locator(`[aria-label="${name}"]`).first()
  const list = `**/client/threads/${thread.id}/workspace`
  const panels = `**/client/threads/${thread.id}/panels`
  const route = `${kind === 'file' ? 'sample.md' : kind}@${kind === 'board' ? 1 : version}`
  let report = page([1,2,3]), endpoint = preview(), status = 200, versions = [1,2,3]
  let earlier = 0
  let files = docs([501,502,503])
  let message: Record<string, unknown> = {}
  await p.route(`${f.origin}/`, async r => {
    const response = await r.fetch()
    const policy = response.headers()['content-security-policy']!.replace('frame-src ', `frame-src ${site} `)
    await r.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } })
  })
  await p.route('**/direct-frame/**', r => r.fulfill({ contentType: 'text/html', body: html }))
  await p.route(`${site}/**`, r => r.fulfill({ contentType: 'text/html', body: html }))
  await p.route('**/attachments/**', r => r.fulfill({ contentType: 'text/markdown', body: markdown }))
  await p.route(list, r => r.fulfill({ status, json: { items: [report, endpoint], thread_id: thread.id } }))
  await p.route(panels, r => r.fulfill({ json: { seen_version: 99, board: { thread_id: thread.id, machine: 'kimaki',
    message_id: carrier.id, versions: versions.map(v => ({ v, updated_at: date, title: `Reading ${v}`, markdown: prompt + markdown })) } } }))
  await p.route(`**/client/channels/${thread.id}/messages?**`, async r => {
    if (new URL(r.request().url()).searchParams.has('before')) {
      earlier++
      const messages = buried ? [{ ...message, id: String(BigInt(carrier.id) - 60n), attachments: files }] : []
      return r.fulfill({ json: { messages, hasMore: false } })
    }
    const response = await r.fetch()
    const data = await response.json()
    for (const m of data.messages) if (m.id === carrier.id) {
      message = { ...m }
      if (kind === 'file' && !buried) m.attachments = files
      if (kind === 'board') m.attachments = [{ id: '801', filename: 'board.panel.md', size: 256, content_type: 'text/markdown', url: '/attachments/801/board.panel.md' }]
    }
    // A short chat asks for more itself. Fill the viewport before counting
    // the explicit menu choice, so only that choice can ask for older rows.
    if (more && data.messages.length === 1) {
      const row = data.messages[0]
      data.messages.unshift(...Array.from({ length: 49 }, (_, i) => ({
        ...row, id: String(BigInt(row.id) - BigInt(49-i)), content: `Earlier paragraph ${i}\nSecond line\nLast line`,
      })))
    }
    await r.fulfill({ json: { ...data, hasMore: more } })
  })
  await p.route('**/client/**', r => {
    if (r.request().method() === 'GET') return r.fallback()
    writes.push(new URL(r.request().url()).pathname.split('/').at(-1)!)
    return r.fulfill({ json: {} })
  })
  await p.addInitScript(mobile => {
    if (top !== window) return
    const c: Counts = (window as any).direct = { links: [], routes: [], outside: 0, active: [], block: false }
    window.open = () => { c.outside++; return null }
    const stop = (e: MouseEvent) => {
      const a = (e.target as Element).closest('a')
      if (!a || e.defaultPrevented || (mobile && a.hasAttribute('download'))) return
      c.links.push(new URL(a.href).pathname + new URL(a.href).search)
      c.active.push(e.isTrusted && navigator.userActivation.isActive)
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    document.addEventListener('click', stop, true)
    document.addEventListener('auxclick', stop, true)
    for (const name of ['replaceState','pushState'] as const) {
      const write = history[name].bind(history)
      history[name] = (state, unused, url) => {
        if (c.block && url && String(url).includes('?w=')) { c.routes.push(String(url).split('?w=')[1]!); return }
        write(state, unused, url)
      }
    }
  }, ios)
  const counts = () => p.evaluate(() => (window as any).direct as Counts)
  const block = () => p.evaluate(() => { (window as any).direct.block = true })
  const shown = () => pop.locator('.look-versions .num').textContent()
  const update = async (change: string) => {
    if (change === 'grant') status = 200
    const event = (t: string, d: object) => events.send(JSON.stringify({ t,d }))
    if (change === 'viewer' || change === 'deny' || change === 'access') {
      viewer = change === 'viewer'
      status = change === 'deny' ? 403 : 200
      const wait = p.waitForResponse('**/client/state')
      await event('ACCESS_CHANGED', { guild_id: thread.guildId })
      await (await wait).finished()
      if (viewer) await pop.waitFor({ state: 'detached', timeout: 3000 })
      else if (status === 403) await pop.locator('.wsp-empty').waitFor({ timeout: 3000 })
    } else if (kind === 'board') {
      if (change === 'advance') versions.push(versions.at(-1)! + 1)
      if (change === 'prune') versions = [4,5,6]
      const wait = p.waitForResponse(panels)
      await event('PANEL_UPDATE', { slot: 'board', thread_id: thread.id, v: versions.at(-1) })
      await (await wait).finished()
    } else if (kind === 'file') {
      if (change === 'replace') files = docs([501,502,601])
      if (change === 'adjacent') files = docs([501,602,503])
      if (change === 'renew') files = docs([501,502,503], '?renewed=1')
      await event('MESSAGE_UPDATE', { ...message, attachments: files })
    } else {
      if (change === 'replace') report = page([1,2,3], 200)
      if (change === 'advance') report = page([1,2,3,4])
      if (change === 'gap') report = page([1,3])
      if (change === 'renew') report = page([1,2,3], 100, '?renewed=1')
      if (change === 'port') endpoint = preview(2)
      if (change === 'stopped') endpoint.site.status = 'stopped'
      if (change === 'republish') endpoint.v++
      if (change === 'restart') endpoint.updated_at = new Date(Date.parse(date) + 2000).toISOString()
      if (change === 'checked') Object.assign(endpoint.site, { checked_at: new Date().toISOString() })
      if (change === 'address') endpoint = preview(2, site + '/other')
      const wait = p.waitForResponse(list)
      await event('WORKSPACE_ITEM', { thread_id: thread.id, id: kind, v: kind === 'page' ? report.v : endpoint.v })
      await (await wait).finished()
    }
    await frames(p)
  }
  const dispose = async () => {
    // Changing viewer starts another history read. Let any active mock
    // finish reading its response before the context disposes that response.
    await p.context().route('**/*', r => r.abort())
    await p.unrouteAll({ behavior: 'wait' })
    await p.context().close()
  }
  const close = async () => {
    try {
      expect.soft(errors).toEqual([])
      expect.soft((await counts()).outside).toBe(0)
      expect.soft(writes.filter(x => /actions|messages|answers/.test(x))).toEqual([])
    } finally { await dispose() }
  }
  try {
    await f.go(p, `#/c/${thread.id}?w=${route}`)
    await pop.locator('.wsp-title').waitFor()
    if (legacy) await pop.locator('.wsp-download').waitFor({ timeout: 3000 })
    else if (kind === 'board') await pop.locator('.agent-board h2').waitFor({ timeout: 3000 })
    else if (kind === 'file') await pop.locator('.look-body h1').waitFor({ timeout: 3000 })
    else await p.frameLocator(kind === 'page' ? '.wsp-frame' : '.wss-frame').locator('h1').waitFor({ timeout: 3000 })
    await frames(p)
    return { p, pop, control, update, counts, block, shown, close, earlier: () => earlier, address: `#/c/${thread.id}?w=${route}` }
  } catch (e) { await dispose(); throw e }
}

async function hold(p: Page, button: Locator, input: Input) {
  if (input === 'Space') {
    await button.focus()
    await p.keyboard.down('Space')
    return () => p.keyboard.up('Space')
  }
  if (input === 'touch') {
    const pointer = { bubbles: true, pointerType: 'touch', pointerId: 15, isPrimary: true }
    await button.dispatchEvent('pointerdown', pointer)
    return async () => {
      await button.dispatchEvent('pointerup', pointer)
      await button.dispatchEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    }
  }
  const which = { button: input === 'mouse' ? 'left' as const : 'middle' as const }
  await button.hover()
  await p.mouse.down(which)
  return () => p.mouse.up(which)
}
const external = 'Open in the browser'
const older = 'Older version', newer = 'Newer version'
const links = [
  ['page','Download','replace','/attachments/203/report.html'],
  ['page',external,'advance','/direct-frame/104'],
  ['page','Download','renew','/attachments/103/report.html?renewed=1'],
  ['page',external,'renew','/direct-frame/103?renewed=1'],
  ['site',external,'port','/test'], ['site',external,'address','/other'], ['site',external,'same','/test'],
  ['file','Download','replace','/attachments/601/sample-3.md'],
  ['file','Download','renew','/attachments/503/sample-3.md?renewed=1'],
] as const
for (const [kind,label,change,dest] of links) for (const input of ['mouse','touch'] as const) {
  test.skipIf(!behaviour)(`direct ${kind} ${label} ${input} ${change}`, async () => {
    const q = await fixture(kind, kind === 'site' ? 1 : 3, input === 'touch')
    try {
      const action = q.control(label)
      const lift = await hold(q.p, action, input)
      await q.update(change)
      await expect.poll(() => action.getAttribute('href'), { timeout: 2000 }).toContain(dest)
      if (change === 'port') expect(await q.pop.locator('.wss-origin').textContent()).toContain('4602')
      await q.block()
      await lift()
      await frames(q.p)
      const kept = change === 'renew' || change === 'same'
      expect((await q.counts()).links).toEqual(kept ? [dest] : [])
      if (input === 'touch') await action.tap()
      else await action.press('Enter')
      const c = await q.counts()
      expect(c.links).toEqual(kept ? [dest,dest] : [dest])
      expect(c.active.at(-1)).toBe(true)
      expect(c.routes).toEqual([])
    } finally { await q.close() }
  }, 20_000)
}
for (const [kind,label,change,version,step] of [
  ['page',older,'advance',3,3], ['page',older,'gap',3,1], ['page',newer,'gap',1,3],
  ['page',older,'renew',3,2], ['page',newer,'advance',1,2],
  ['file',older,'adjacent',3,2], ['file',newer,'adjacent',1,2], ['file',older,'same',3,2],
] as const) for (const input of ['mouse','Space','touch'] as const) {
  test.skipIf(!behaviour)(`direct ${kind} ${label} ${input} ${change}`, async () => {
    const q = await fixture(kind, version, input === 'touch')
    try {
      const action = q.control(label)
      const lift = await hold(q.p, action, input)
      await q.update(change)
      if (change === 'advance') await expect.poll(q.shown).toContain('/4')
      await q.block()
      await lift()
      await frames(q.p)
      const kept = change === 'renew' || change === 'same' || (change === 'advance' && version === 1)
      const dest = `${kind === 'page' ? 'page' : 'sample.md'}@${step}`
      expect((await q.counts()).routes).toEqual(kept ? [dest] : [])
      if (!kept) {
        await action.click()
        await expect.poll(async () => (await q.counts()).routes, { timeout: 2000 }).toEqual([dest])
      }
      expect((await q.counts()).links).toEqual([])
    } finally { await q.close() }
  }, 20_000)
}
for (const [label,change,keep,next] of [
  ['Show','advance','v3','v5'], ['Older board version','prune','v6','v5'],
  ['Older board version','advance','v3','v2'], ['Newer board version','advance','v2','v3'],
] as const) for (const input of ['mouse','Space','touch'] as const) {
  test.skipIf(!behaviour)(`direct board ${label} ${input} ${change}`, async () => {
    const q = await fixture('board', 1, input === 'touch')
    try {
      if (label === 'Newer board version') await q.control('Older board version').click()
      if (label === 'Show') await q.update('advance')
      const action = label === 'Show' ? q.pop.locator('.board-newer') : q.control(label)
      const lift = await hold(q.p, action, input)
      await q.update(change)
      if (label === 'Show') expect(await action.textContent()).toContain('v5')
      await q.block()
      expect(await q.shown()).toBe(keep)
      await lift()
      await frames(q.p)
      const changed = label === 'Show' || change === 'prune'
      expect(await q.shown()).toBe(changed ? keep : next)
      if (changed) { await action.click(); expect(await q.shown()).toBe(next) }
      expect((await q.counts()).routes).toEqual([])
    } finally { await q.close() }
  }, 20_000)
}

for (const change of ['same','renew','deny','viewer','replace','advance'] as const) {
  test.skipIf(!behaviour)(`direct focused link across ${change}`, async () => {
    const q = await fixture('page',3,false)
    try {
      const action = q.control(external)
      await action.focus()
      const scroll = q.p.frameLocator('.wsp-frame').locator('html')
      await scroll.evaluate(el => { el.scrollTop = 194 })
      await q.update(change)
      await q.block()
      if (change === 'same' || change === 'renew') {
        expect(await action.evaluate(el => el === document.activeElement)).toBe(true)
        expect(await scroll.evaluate(el => el.scrollTop)).toBe(194)
        await q.p.keyboard.press('Enter')
        expect((await q.counts()).links).toEqual(['/direct-frame/103' + (change === 'renew' ? '?renewed=1' : '')])
      } else if (change === 'replace' || change === 'advance') {
        const dest = change === 'advance' ? '/direct-frame/104' : '/direct-frame/203'
        await expect.poll(() => action.getAttribute('href')).toContain(dest)
        await q.p.keyboard.press('Enter')
        expect((await q.counts()).links).toEqual([])
        expect(await q.pop.evaluate(el => el.contains(document.activeElement))).toBe(true)
        await action.press('Enter')
        expect((await q.counts()).links).toEqual([dest])
      } else {
        expect(await action.count()).toBe(0)
        expect((await q.counts()).links).toEqual([])
      }
    } finally { await q.close() }
  }, 20_000)
}
for (const input of ['mouse','Space','touch'] as const) {
  test.skipIf(!behaviour)(`direct page Open the newest ${input} advance`, async () => {
    const q = await fixture('page',1,input === 'touch')
    try {
      const action = q.pop.getByRole('button', { name: 'Open the newest' })
      const lift = await hold(q.p,action,input)
      await q.update('advance')
      await expect.poll(q.shown).toBe('v1/4')
      await q.block()
      await lift()
      await frames(q.p)
      expect((await q.counts()).routes).toEqual([])
      await action.click()
      await expect.poll(async () => (await q.counts()).routes,{ timeout: 2000 }).toEqual(['page@4'])
    } finally { await q.close() }
  }, 20_000)
}
for (const change of ['deny','viewer','access'] as const) {
  test.skipIf(!behaviour)(`direct finger held through ${change}`, async () => {
    const q = await fixture('page',3,true)
    try {
      const action = q.control('Download')
      const lift = await hold(q.p, action,'touch')
      await q.update(change)
      if (change === 'viewer') {
        await q.p.evaluate(hash => { location.hash = hash }, q.address)
      } else if (change === 'deny') await q.update('grant')
      await action.waitFor({ timeout: 3000 })
      await q.block()
      await lift()
      const kept = change === 'access'
      expect((await q.counts()).links).toHaveLength(kept ? 1 : 0)
      await action.tap()
      expect((await q.counts()).links).toEqual(Array(kept ? 2 : 1).fill('/attachments/103/report.html'))
    } finally { await q.close() }
  }, 20_000)
}
test.skipIf(!behaviour)('direct refused page without a menu does not scan chat history', async () => {
  const q = await fixture('page',3,false,true)
  try {
    await q.update('deny')
    await q.p.waitForTimeout(300)
    expect(q.earlier()).toBe(0)
    expect(await q.pop.locator('.wsp-empty').textContent()).not.toContain('Looking for')
  } finally { await q.close() }
},20_000)
test.skipIf(!behaviour)('direct explicit file in older messages is still found', async () => {
  const q = await fixture('file',3,false,true,false,true)
  try {
    expect(q.earlier()).toBe(1)
    expect(await q.control('Download').getAttribute('href')).toContain('/503/')
  } finally { await q.close() }
},20_000)
for (const change of ['same','replace','deny','viewer','back'] as const) {
  test.skipIf(!behaviour)(`direct earlier files across ${change}`, async () => {
    const q = await fixture('page',3,false,true)
    try {
      await q.pop.locator('.wsp-title').press('Enter')
      const find = q.p.locator('.sheet-item', { hasText: 'Find earlier files' })
      await find.waitFor({ timeout: 2500 })
      expect(q.earlier()).toBe(0)
      const lift = await hold(q.p,find,'Space')
      if (change === 'back') {
        await q.p.evaluate(() => history.back())
        await find.waitFor({ state: 'detached', timeout: 2000 })
      } else await q.update(change)
      await q.block()
      await lift()
      await frames(q.p)
      if (change === 'same' || change === 'replace') {
        await expect.poll(q.earlier,{ timeout: 2000 }).toBe(1)
      } else {
        await q.p.waitForTimeout(300)
        expect(q.earlier()).toBe(0)
      }
      expect((await q.counts()).routes).toEqual([])
      if (change !== 'viewer') {
        expect(await q.pop.count()).toBe(1)
        expect(await q.p.evaluate(() => history.state?.layers?.length ?? 0)).toBe(0)
      }
    } finally { await q.close() }
  }, 20_000)
}
for (const kind of ['page','file','board'] as const) {
  test.skipIf(!behaviour)(`direct ${kind} deliberate keyboard sequence follows the same arrow`, async () => {
    const q = await fixture(kind,3,false)
    try {
      const button = q.control(kind === 'board' ? 'Older board version' : older)
      await button.focus()
      await q.block()
      await q.p.keyboard.down('Enter')
      const apply = async (v: number) => {
        if (kind === 'board') return
        const url = `${kind === 'file' ? 'sample.md' : kind}@${v}`
        await expect.poll(async () => (await q.counts()).routes.at(-1), { timeout: 2000 }).toBe(url)
        // Only the synthetic address changes. Nothing is opened.
        await q.p.evaluate(value => {
          const c = (window as any).direct as Counts
          c.block = false
          history.replaceState(history.state, '', location.hash.split('?')[0] + '?w=' + value)
          c.block = true
          dispatchEvent(new Event('hashchange'))
        },url)
      }
      await apply(2)
      await expect.poll(q.shown, { timeout: 2000 }).toMatch(/^v2/)
      expect(await button.evaluate(el => el === document.activeElement)).toBe(true)
      if (kind !== 'board') await q.p.keyboard.down('Enter')
      else { await q.p.keyboard.up('Enter'); await q.p.keyboard.down('Enter') }
      await q.p.keyboard.up('Enter')
      await apply(1)
      await expect.poll(q.shown, { timeout: 2000 }).toMatch(/^v1/)
      expect(await button.isDisabled()).toBe(true)
    } finally { await q.close() }
  }, 20_000)
}
test.skipIf(!behaviour)('direct file scroll and download focus during link renewal', async () => {
  const q = await fixture('file',3,false)
  try {
    const download = q.control('Download')
    await download.focus()
    const body = q.pop.locator('.look-body')
    await body.evaluate(el => { el.scrollTop = 280 })
    await frames(q.p)
    expect(await body.evaluate(el => el.scrollTop)).toBe(280)
    await q.update('renew')
    await q.pop.locator('.look-body h1').waitFor()
    await frames(q.p)
    expect(await body.evaluate(el => el.scrollTop)).toBe(280)
    expect(await download.evaluate(el => el === document.activeElement)).toBe(true)
  } finally { await q.close() }
},20_000)

// The mobile fallback starts reading at document capture. Hold that read
// and intercept Web Share before any real share surface can be presented.
for (const change of ['replace','renew','same','access'] as const) {
  test.skipIf(!behaviour)(`direct pending mobile download ${change}`, async () => {
    const q = await fixture('file',3,true,false,true)
    try {
      const handle = await q.p.evaluateHandle(() => {
        const trace = { shares: 0, requests: 0, release: () => {} }
        const wait = new Promise<void>(done => { trace.release = done })
        const fetch = window.fetch
        window.fetch = async (...args) => {
          if (String(args[0]) !== '/attachments/503/sample-3.md' || trace.requests) return fetch(...args)
          trace.requests++
          await wait
          return new Response('Local original')
        }
        Object.defineProperty(navigator, 'canShare', { value: () => true })
        Object.defineProperty(navigator, 'share', { value: async () => { trace.shares++ } })
        document.addEventListener('click', event => {
          if ((event.target as Element)?.closest('a[download]')) event.preventDefault()
        }, true)
        return trace
      })
      const download = q.control('Download')
      await download.tap()
      await expect.poll(() => handle.evaluate(t => t.requests), { timeout: 2000 }).toBe(1)
      await q.update(change)
      const dest = change === 'replace' ? '/601/' : change === 'renew' ? '?renewed=1' : '/503/'
      await expect.poll(() => download.getAttribute('href'), { timeout: 2000 }).toContain(dest)
      await handle.evaluate(t => t.release())
      await frames(q.p)
      const offer = q.p.getByRole('button', { name: 'Open Share Sheet' })
      if (change === 'replace') {
        expect(await offer.count()).toBe(0)
        expect(await handle.evaluate(t => t.shares)).toBe(0)
      } else {
        if (await offer.count()) await offer.tap()
        await expect.poll(() => handle.evaluate(t => t.shares), { timeout: 2000 }).toBe(1)
      }
    } finally { await q.close() }
  },20_000)
}

for (const change of ['same','port','address'] as const) {
  test.skipIf(!behaviour || engine !== 'chromium')(`direct native touch on site across ${change}`, async () => {
    const q = await fixture('site',1,true)
    try {
      const action = q.control(external)
      const box = (await action.boundingBox())!
      const cdp = await q.p.context().newCDPSession(q.p)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width/2, y: box.y + box.height/2 }] })
      await q.update(change)
      await q.block()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await frames(q.p)
      expect((await q.counts()).links).toEqual(change === 'same' ? ['/test'] : [])
      await action.tap()
      expect((await q.counts()).links.at(-1)).toBe(change === 'address' ? '/other' : '/test')
    } finally { await q.close() }
  }, 20_000)
}
for (const input of ['mouse','Space','touch'] as const) {
  test.skipIf(!behaviour)(`direct historical Board newest ${input} after publication`, async () => {
    const q = await fixture('board',1,input === 'touch')
    try {
      await q.control('Older board version').click()
      await expect.poll(q.shown).toBe('v2')
      const action = q.pop.locator('.bb-older button')
      await action.waitFor({ timeout: 2500 })
      const lift = await hold(q.p, action, input)
      await q.update('advance')
      await q.block()
      await lift()
      await frames(q.p)
      expect(await q.shown()).toBe('v2')
      await action.click()
      await expect.poll(q.shown, { timeout: 2000 }).toBe('v4')
      expect((await q.counts()).routes).toEqual([])
    } finally { await q.close() }
  },20_000)
}

for (const change of ['access','deny','viewer'] as const) for (const input of ['mouse','Space'] as const) {
  test.skipIf(!behaviour)(`direct ${input} held through ${change}`, async () => {
    const q = await fixture('page',3,false)
    try {
      const action = q.control(input === 'mouse' ? external : older)
      const lift = await hold(q.p,action,input)
      await q.update(change)
      if (change === 'viewer') await q.p.evaluate(hash => { location.hash = hash }, q.address)
      if (change === 'deny') await q.update('grant')
      await action.waitFor({ timeout: 3000 })
      await q.block()
      await lift()
      await frames(q.p)
      const c = await q.counts()
      expect(c.routes).toEqual(change === 'access' && input === 'Space' ? ['page@2'] : [])
      expect(c.links).toEqual(change === 'access' && input === 'mouse' ? ['/direct-frame/103'] : [])
    } finally { await q.close() }
  },20_000)
}
// Controls with a live address which doesn't tell us whether the agent
// republished. Only a changed listing can distinguish those two cases.
for (const change of ['same','republish','stopped','port','restart','checked'] as const) {
  test.skipIf(!behaviour)(`direct site focused link across ${change}`, async () => {
    const q = await fixture('site',1,false)
    try {
      const action = q.control(external)
      await action.focus()
      await q.update(change)
      await q.block()
      expect(await action.getAttribute('href')).toBe(site + '/test')
      if (change === 'stopped') expect(await q.pop.locator('.wsp-empty').textContent()).toContain('stopped')
      await q.p.keyboard.press('Enter')
      expect((await q.counts()).links).toEqual(['same','checked'].includes(change) ? ['/test'] : [])
      expect(await q.pop.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await action.press('Enter')
      const c = await q.counts()
      expect(c.links).toEqual(change === 'same' || change === 'checked' ? ['/test','/test'] : ['/test'])
      expect(c.active.every(Boolean)).toBe(true)
    } finally { await q.close() }
  },20_000)
}
for (const change of ['same','port'] as const) {
  test.skipIf(!behaviour || engine !== 'chromium')(`direct site middle button across ${change}`, async () => {
    const q = await fixture('site',1,false)
    try {
      const lift = await hold(q.p,q.control(external),'middle')
      await q.update(change)
      await q.block()
      await lift()
      await frames(q.p)
      expect((await q.counts()).links).toEqual(change === 'same' ? ['/test'] : [])
    } finally { await q.close() }
  },20_000)
}
for (const change of ['deny','viewer','access','renew'] as const) {
  test.skipIf(!behaviour)(`direct deferred earlier files after ${change}`, async () => {
    const q = await fixture('page',3,false,true)
    try {
      await q.pop.locator('.wsp-title').press('Enter')
      const find = q.p.locator('.sheet-item', { hasText: 'Find earlier files' })
      await find.waitFor({ timeout: 2500 })
      // Hold the choice until after the menu has spent its Back.
      const pending = await q.p.evaluateHandle(() => {
        const wait = window.setTimeout
        const todo: (() => void)[] = []
        window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
          if (ms !== 0 || typeof fn !== 'function') return wait(fn,ms,...args)
          todo.push(() => fn(...args))
          return -1000 - todo.length
        }) as typeof window.setTimeout
        return { resume: () => { window.setTimeout = wait }, deliver: () => {
          const n = todo.length
          for (const fn of todo.splice(0)) fn()
          return n
        } }
      })
      await find.click()
      await find.waitFor({ state: 'detached', timeout: 2500 })
      await pending.evaluate(t => t.resume())
      expect(q.earlier()).toBe(0)
      await q.update(change)
      await q.block()
      expect(await pending.evaluate(t => t.deliver())).toBeGreaterThan(0)
      if (change === 'renew') await expect.poll(q.earlier, { timeout: 2000 }).toBe(1)
      else {
        await q.p.waitForTimeout(300)
        expect(q.earlier()).toBe(0)
      }
      expect((await q.counts()).routes).toEqual([])
    } finally { await q.close() }
  },20_000)
}

for (const kind of ['site','page'] as const) {
  test.skipIf(!behaviour)(`direct legacy app fallback ${kind} across replacement`, async () => {
    const q = await fixture(kind,kind === 'site' ? 1 : 3,true,false,false,false,true)
    try {
      const action = q.pop.locator('.wsp-download')
      const lift = await hold(q.p,action,'touch')
      await q.update(kind === 'site' ? 'port' : 'replace')
      await q.block()
      await lift()
      expect((await q.counts()).links).toEqual([])
      await action.tap()
      expect((await q.counts()).links).toEqual([kind === 'site' ? '/test' : '/attachments/203/report.html'])
      expect((await q.counts()).active).toEqual([true])
    } finally { await q.close() }
  },20_000)
}
