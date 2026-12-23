// View as (R170): the owner looks at what a guest sees, in a page of its own. The hub's half is a stand-in: it gives the
// pass, shows Sam's state to who carries it, and writes down everything it was asked and how.
import { AttachmentBuilder } from 'discord.js'
import type { BrowserContext, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, screenBars, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { memberDevice } from './helpers.ts'

const check = test.skipIf(!ready)
const READ = String((1n << 10n) | (1n << 16n))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
let f: Fold, sam: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  sam = { id: (await memberDevice(f.hub, 'Sam')).userId }
  await f.demo.thread.send({ content: 'The label, second cut.', files: [new AttachmentBuilder(PNG, { name: 'label.png' })] })
}, 120_000)
afterAll(async () => { await f?.stop() })

// A phone keeps these for itself: the clock, and the bar to go home by.
const CLOCK = { top: 59, bottom: 34 }
type Asked = { what: string; pass: string | null }
/** The stand-in, for every page of the window. `asked`: all that went to the hub from the page that looks. */
async function hubs(context: BrowserContext, say: { status: number; dead: string[]; me: string }) {
  const asked: Asked[] = []
  let passes = 0
  const looks = (url: string) => url.includes('/view-as/') || new URL(url).searchParams.has('view')
  await context.route((url) => /^\/(client|attachments)\//.test(url.pathname), async (r) => {
    const request = r.request(), url = new URL(request.url())
    if (!looks(request.frame().url())) return r.fallback()
    const what = `${request.method()} ${url.pathname.replace(sam.id, 'sam')}`, pass = request.headers()['x-vocorum-view'] ?? null
    asked.push({ what, pass })
    if (what === 'POST /client/people/sam/view') return say.status === 200 ? r.fulfill({ json: { pass: `pass-${++passes}`, view_ms: 600_000 } }) : r.fulfill({ status: say.status, json: {} })
    if (!pass) return r.fulfill({ status: 500, body: 'without a pass' })
    if (say.dead.includes(pass)) return r.fulfill({ status: 410, json: { message: 'This view is over' } })
    if (url.pathname !== '/client/state') return r.fallback()
    const headers = { ...request.headers() }
    delete headers['x-vocorum-state']; delete headers['if-none-match']
    const got = await r.fetch({ headers }).catch(() => null)
    if (!got) return // The page went while it asked.
    const s = await got.json(), guildId = f.hub.options.config.guildId
    const threads = s.threads.filter((t: any) => t.id === f.demo.thread.id).map((t: any) => ({ ...t, permissions: READ, agent_name: 'Workstation' }))
    await r.fulfill({ json: { ...s, me: say.me === sam.id ? { ...s.me, id: sam.id, username: 'sam', global_name: 'Sam' } : s.me, hub_owner: false, guest: true, channels: [], threads, machines: [], machine_bots: {}, features: ['guests-v1'], roles: {}, members: {},
      frames: [{ id: f.demo.kimaki.id, guild_id: guildId, type: 0, name: 'kimaki' }], guilds: s.guilds.map((g: any) => ({ ...g, permissions: '0' })) } })
  })
  return { asked }
}
/** Everything this device keeps: his keys, his kept copy, his stored files. Read from a page where nothing runs. */
async function kept(context: BrowserContext) {
  const p = await context.newPage()
  await p.goto(`${f.origin}/icon.svg`)
  const all = await p.evaluate(async () => {
    const done = <T>(r: IDBRequest<T>) => new Promise<T>((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error) })
    const bases: Record<string, unknown> = {}
    for (const { name } of await indexedDB.databases()) {
      const db = await done(indexedDB.open(name!))
      for (const store of db.objectStoreNames) {
        const at = db.transaction(store).objectStore(store)
        bases[`${name}/${store}`] = [await done(at.getAllKeys()), JSON.stringify(await done(at.getAll()))]
      }
      db.close()
    }
    return { local: { ...localStorage }, bases, caches: 'caches' in window ? await caches.keys() : [] }
  })
  await p.close()
  return all
}
async function look(size: Size, { status = 200, me = sam.id, ios = false, from = `#/c/${f.demo.thread.id}` } = {}) {
  const p = await f.page(size, process.env['FOLD_LIGHT'] ? { theme: 'light' } : {}, size === 'phone' ? { touch: true, ios } : {})
  const context = p.context(), say = { status, dead: [] as string[], me }, errors: string[] = []
  // What the device itself would show: the number on the icon and an alert.
  await context.addInitScript(() => {
    const told = (what: string) => sessionStorage.setItem('told', `${sessionStorage.getItem('told') ?? ''}${what};`)
    Object.defineProperty(Navigator.prototype, 'setAppBadge', { configurable: true, value: async (n: number) => told(`badge ${n}`) })
    Object.defineProperty(Navigator.prototype, 'clearAppBadge', { configurable: true, value: async () => told('badge gone') })
  })
  if (size === 'phone') await screenBars(p, CLOCK)
  const hub = await hubs(context, say)
  const line: string[] = []
  let shut = () => {}
  await p.routeWebSocket(/\/client\/events/, (client) => {
    if (client.url().endsWith('?view=1')) shut = () => void client.close({ code: 4003 })
    else if (p.url().includes('view')) line.push('his own line')
    const server = client.connectToServer()
    client.onMessage((m) => { line.push(String(m)); if (!String(m).startsWith('{"op":"view"')) server.send(m) })
  })
  await f.go(p, from)
  await p.waitForTimeout(1500)
  await p.goto(`${f.origin}/icon.svg`)
  line.length = 0
  await p.evaluate(() => sessionStorage.removeItem('told'))
  const before = await kept(context)
  // How the page's own script asks: it takes this in place of the real one.
  await context.addInitScript(() => {
    const real = window.fetch, how: string[] = ((window as any).asksHow = [])
    window.fetch = (input, init) => { if (input instanceof Request && /^\/(client|attachments)\//.test(new URL(input.url).pathname)) how.push(input.cache); return real(input, init) }
  })
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(`${f.origin}/${ios ? `?view=${sam.id}&` : `view-as/${sam.id}?`}at=${encodeURIComponent(from)}`)
  return { p, context, shut: () => shut(), say, line, errors, before, asked: hub.asked }
}
/** Its first one in sight can be pressed: nothing lies over its middle, and it is clear of the clock. */
const clear = (p: Page, part: string) => p.locator(part).filter({ visible: true }).first().evaluate((el, clock) => {
  const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  return !!at && (el.contains(at) || at.contains(el)) && !(at.closest('.view-bar') && !el.closest('.view-bar')) && r.top >= clock
}, p.viewportSize()!.width < 500 ? CLOCK.top : 0)
const bar = (p: Page) => p.locator('.view-bar')

for (const size of ['desktop', 'phone'] as const) check(`what Sam sees, under a bar that says so, and nothing of his own is touched (${size})`, async () => {
  const { p, context, line, errors, before, asked } = await look(size)
  await bar(p).getByText('What Sam sees').waitFor()
  await p.locator(size === 'phone' ? '.sidebar .channel' : '.chat-history').first().waitFor()
  if (size === 'phone') await p.locator('.sidebar .channel:not(.frame-row)').first().tap()
  await p.locator('.chat-history').getByText('The label, second cut.').waitFor()
  // The bar is above everything and covers nothing.
  const at = await p.evaluate(() => { const b = document.querySelector('.view-bar')!.getBoundingClientRect(), h = document.querySelector('.chat')!.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, foot: h.bottom, page: innerHeight, wide: document.documentElement.scrollWidth <= innerWidth } })
  expect([at.top, at.bottom]).toEqual([0, size === 'phone' ? CLOCK.top + 44 : 44])
  for (const part of ['.view-bar button', ...(size === 'phone' ? ['.chat .chat-header button'] : ['.rail button', '.side-main button', '.chat .chat-header button'])]) await expect.poll(() => clear(p, part), { message: part }).toBe(true)
  expect(at.foot).toBeLessThanOrEqual(at.page)
  expect(at.wide).toBe(true)
  // The picture came through the one door.
  const picture = p.locator('.chat-history img[alt*="label"], .chat-history .media img, .chat-history .attachment img').first()
  await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth > 0 && el.currentSrc.startsWith('blob:'))).toBe(true)
  // Nothing complains of the memory it was not given.
  expect(await p.locator('.snackbar').allInnerTexts()).toEqual([])
  await still(p, `view-${size}`)
  if (!behaviour) return p.context().close()
  await p.waitForTimeout(1500)
  // Every question carried the pass, and only reading was asked.
  expect(asked.filter((a) => a.what !== 'POST /client/people/sam/view' && a.pass !== 'pass-1')).toEqual([])
  expect(asked.filter((a) => !a.what.startsWith('GET '))).toEqual([{ what: 'POST /client/people/sam/view', pass: null }])
  // And none was answered from what this device keeps of his own pictures, nor left there.
  const how = await p.evaluate(() => (window as any).asksHow as string[])
  expect([how.length > 1, [...new Set(how)]]).toEqual([true, ['no-store']])
  // A press on one of the hub's addresses opens nothing with his own rights, with the wheel neither.
  await p.evaluate(() => { const a = Object.assign(document.createElement('a'), { href: '/client/state', target: '_blank', textContent: 'an address', id: 'an-address' }); a.style.cssText = 'position:fixed;top:300px;left:200px;z-index:99999'; document.body.append(a) })
  const pages = context.pages().length, saved: string[] = []
  p.on('download', (d) => void saved.push(d.suggestedFilename()))
  for (const button of ['left', 'middle'] as const) await p.locator('#an-address').click({ button })
  // Nor does a link that is made for one press and stands nowhere, as Save Image and Open Media Link make one.
  await p.evaluate(() => { for (const [name, value] of [['target', '_blank'], ['download', 'state.json']] as const) { const a = document.createElement('a'); a.href = '/client/state'; a.setAttribute(name, value); a.click() } })
  await p.waitForTimeout(300)
  expect([context.pages().length, saved]).toEqual([pages, []])
  // The live line: the pass is the first word, and then only what this window shows.
  expect(line[0]).toBe('{"op":"view","d":{"pass":"pass-1"}}')
  expect(line.slice(1).every((l) => l.startsWith('{"op":"focus"'))).toBe(true)
  expect(errors).toEqual([])
  await p.goto(`${f.origin}/icon.svg`)
  expect(await p.evaluate(() => sessionStorage.getItem('told'))).toBeNull()
  expect(await kept(context)).toEqual(before)
  await context.close()
}, 90_000)

check('in the app: never its own live line, which has his rights; the page asks again instead', async () => {
  const { p, say, line, asked } = await look('phone', { ios: true })
  await bar(p).getByText('What Sam sees').waitFor()
  await p.locator('.sidebar .channel:not(.frame-row)').first().waitFor()
  const states = () => asked.filter((a) => a.what === 'GET /client/state').length, first = states()
  await expect.poll(states, { timeout: 30_000 }).toBeGreaterThan(first)
  // No line tells it that its pass ran out: the answer to a question does.
  say.dead.push('pass-1')
  await expect.poll(() => asked.some((a) => a.what === 'GET /client/state' && a.pass === 'pass-2'), { timeout: 30_000 }).toBe(true)
  expect(line).toEqual([])
  expect(asked.filter((a) => a.what !== 'POST /client/people/sam/view' && !a.pass)).toEqual([])
  await p.context().close()
}, 120_000)

check('Done brings him back to where he was, as himself', async () => {
  const { p, asked } = await look('desktop')
  await bar(p).getByText('What Sam sees').waitFor()
  await bar(p).getByRole('button', { name: 'Done' }).click()
  await p.waitForURL((url) => url.pathname === '/')
  await p.locator('.sidebar .channel').nth(1).waitFor()
  expect(new URL(p.url()).hash).toContain(f.demo.thread.id)
  expect(await bar(p).count()).toBe(0)
  const then = asked.length
  await p.waitForTimeout(500)
  expect(asked.length).toBe(then)
  await p.context().close()
}, 60_000)

check('a pass that ran out is asked for anew, once; refused, the view says that it has ended and asks nothing more', async () => {
  const { p, say, asked, shut } = await look('desktop')
  await p.locator('.chat-history').getByText('The label, second cut.').waitFor()
  const passes = () => asked.filter((a) => a.what.startsWith('POST')).length
  say.dead.push('pass-1')
  shut()
  await expect.poll(() => asked.some((a) => a.what === 'GET /client/state' && a.pass === 'pass-2'), { timeout: 10_000 }).toBe(true)
  expect(passes()).toBe(2)
  expect(await bar(p).innerText()).toContain('What Sam sees')
  // Sam is let go: the hub gives none any more.
  say.dead.push('pass-2')
  say.status = 404
  shut()
  await bar(p).getByText('This view has ended').waitFor()
  await p.waitForTimeout(300)
  const then = asked.length
  await p.waitForTimeout(3000)
  expect(asked.length).toBe(then)
  await bar(p).getByRole('button', { name: 'Done' }).waitFor()
  await p.context().close()
}, 60_000)

check('a hub that answers with his own view is never shown under Sam’s name', async () => {
  const { p } = await look('desktop', { me: 'his own' })
  await bar(p).getByText('This view has ended').waitFor()
  expect(await p.locator('.sidebar .channel').count()).toBe(0)
  expect(await p.getByText('The label, second cut.').count()).toBe(0)
  await p.context().close()
}, 60_000)
