// One viewer throughout, including across reconnects. All traffic ends here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { appKeyboard, behaviour, engine, iosApp, IOS_USER_AGENT, overlayOn, webDir } from './fold-kit.ts'
import { heardText } from './helpers.ts'

const check = test.skipIf(!behaviour)
const origin = 'http://127.0.0.1:9876'
const guild = { id: '320001', name: 'Fixture' }, device = { id: 'local', name: 'Fixture' }
const me = { id: '320002', username: 'Reader' }, bot = { id: '320004', username: 'Bot', bot: true }
const parent = { id: '320010', guild_id: guild.id, name: 'notes', type: 0, position: 0, permissions: '68608' }
const thread = { ...parent, name: 'progress', id: '320011', parent_id: parent.id, type: 11, owner_id: me.id, permissions: String((1n << 38n) | 68608n) }
const tid = thread.id
const sibling = { ...thread, id: '320012', name: 'other' }
const listing = `/client/threads/${tid}/jobs`
const job = (id: string, label: string, message_id: string, value: number) => ({
  id, label, detail: `${label} details`, machine: 'cedar', run_id: `${id}-attempt-0000000`, thread_id: tid, message_id,
  state: 'running', cancellable: true, started_at: 1797834000000, updated_at: 1797834000000 + value,
  ended_at: null, stale_after_s: 120, error: null, value, max: 10, unit: null,
})
const amber = job('copy', 'Amber', '320022', 5), lime = { ...job('pack', 'Lime', '320021', 3), state: 'stalled' }
const lilac = job('copy', 'Lilac', '320023', 1), obsolete = job('copy', 'Obsolete', '320022', 9)
const messages = ['320021', '320022', '320023'].map(id => ({ id, channel_id: tid, author: bot, type: 0, content: `Sample ${id}`,
  timestamp: '2026-11-02T10:00:00.000+00:00', edited_timestamp: null, attachments: [], embeds: [], mentions: [] }))

let browser: Browser
beforeAll(async () => {
  if (!behaviour) return
  const cache = path.join(os.homedir(), '.cache/ms-playwright')
  const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? fs.readdirSync(cache).sort().reverse()
    .map(d => path.join(cache, d, 'chrome-linux64/chrome')).find(f => fs.existsSync(f))
  browser = engine === 'webkit' ? await webkit.launch({ executablePath: path.join(cache, 'webkit-2248/pw_run.sh') }) as unknown as Browser
    : await chromium.launch({ executablePath })
})
afterEach(async () => { for (const c of browser?.contexts() ?? []) await c.close() })
afterAll(async () => { await browser?.close() })

async function scene(phone?: 'browser' | 'app', history = messages) {
  const p = await browser.newPage({ serviceWorkers: 'block', ...(phone
    ? { viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: IOS_USER_AGENT.phone }
    : { viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce' as const }) })
  if (phone === 'app') await iosApp(p.context(), origin, 'phone')
  p.setDefaultTimeout(4500)
  const state = { me, device, guild, guilds: [guild], bot, users: [me, bot], hub_owner: true, channels: [parent],
    threads: [thread], read: {}, features: ['jobs', 'job-cancel'], favourites: [], machines: [], commands: [], roles: [], members: [] }
  const reply = { jobs: [amber, lime], status: 200, hold: false }
  const errors: string[] = [], posts: unknown[] = []
  let ws: WebSocketRoute, seq = 0, reads = 0, otherReads = 0
  const send = (t: string, d: unknown) => ws.send(JSON.stringify({ t, d, s: ++seq }))
  const frames = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  p.on('pageerror', e => errors.push(e.message))
  await p.addInitScript(() => {
    const read = Response.prototype.text
    Response.prototype.text = async function () {
      const text = await read.call(this)
      if (this.headers.has('x-held')) await new Promise<void>(resolve => {
        document.body.dataset.held = 'yes'
        window.addEventListener('release', () => resolve(), { once: true })
      })
      return text
    }
  })
  await p.routeWebSocket('**/*', socket => { ws = socket; seq = 0; send('HELLO', {}) })
  await p.route('**/*', r => {
    const u = new URL(r.request().url()), key = u.pathname
    if (u.origin !== origin) return r.abort()
    if (phone === 'app' && key === '/app/info') return r.fallback()
    if (!key.startsWith('/client/')) {
      const file = path.resolve(webDir, key === '/' ? 'index.html' : key.slice(1))
      return file.startsWith(webDir + path.sep) && fs.existsSync(file) ? r.fulfill({ path: file }) : r.fulfill({ status: 404 })
    }
    if (key.startsWith('/client/x/')) return r.fulfill({ status: 404, json: {} })
    if (key === '/client/auth/status') return r.fulfill({ json: { signedIn: true, device } })
    if (key === '/client/me') return r.fulfill({ json: { user: me, device } })
    if (key === '/client/state') return r.fulfill({ json: state })
    if (key === `/client/channels/${tid}`) return r.fulfill({ status: state.threads.length ? 200 : 403, json: state.threads.length ? thread : {} })
    if (key.startsWith('/client/threads/') && key.endsWith('/jobs')) {
      if (key === `/client/threads/${sibling.id}/jobs`) {
        otherReads++
        return r.fulfill({ json: { jobs: [{ ...lime, thread_id: sibling.id, message_id: '320025' }] } })
      }
      if (key !== listing) return r.fulfill({ json: { jobs: [] } })
      reads++
      return r.fulfill({ status: reply.status, headers: reply.hold ? { 'x-held': '1' } : {}, json: { jobs: reply.jobs } })
    }
    if (key.endsWith('/cancel')) {
      posts.push([key, r.request().postDataJSON()])
      return r.fulfill({ json: { job: { ...lime, cancel: { id: 'fixture', state: 'requested' } } } })
    }
    const other = key === `/client/channels/${sibling.id}/messages` ? [{ ...messages[0], id: '320025', channel_id: sibling.id }] : []
    return r.fulfill({ json: { messages: key === `/client/channels/${tid}/messages` ? history : other, hasMore: false,
      sessions: [], machines: [], requests: [], schedules: [], bookmarks: [], mentions: [], items: [], links: [], services: [] } })
  })
  const strip = p.locator('.strip-count'), panel = p.getByRole('dialog', { name: 'Running' })
  const row = (label: string) => panel.locator('.job-row').filter({ hasText: label })
  const refresh = async (type = 'GUILD_CREATE') => {
    const got = p.waitForResponse('**/client/state')
    send(type, type === 'GUILD_CREATE' ? guild : { guild_id: guild.id, channel_id: parent.id, permission_overwrites: [] })
    await (await got).finished()
    await frames()
  }
  const reconnect = async (hold = true) => {
    reply.hold = hold
    const got = p.waitForResponse(`**${listing}`, { timeout: 8000 })
    // The native bridge stays subscribed while the shell reconnects.
    if (phone === 'app') { send('CLOSED', {}); seq = -1; send('HELLO', {}) }
    else await ws.close()
    await (await got).finished()
    if (hold) await p.locator('body[data-held="yes"]').waitFor({ state: 'attached' })
    reply.hold = false
    await frames()
  }
  const release = async () => {
    await p.evaluate(() => window.dispatchEvent(new Event('release')))
    await frames()
    expect(errors).toEqual([])
  }
  const count = async (names: string[], expanded?: string, cancel = true) => {
    await frames()
    if (!names.length) {
      expect(await panel.count()).toBe(0)
      expect.soft(await p.locator('.job-card .job-label').allTextContents()).toEqual([])
      expect.soft(await strip.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))).toEqual([])
      expect(await p.locator('.strip-count,.wait-panel,.job-cancel,.job-jump,.job-detail').count()).toBe(0)
      return
    }
    expect((await p.locator('.job-card .job-label').allTextContents()).sort()).toEqual([...names].sort())
    const text = `${names.length} running`
    expect(await p.getByRole('button', { name: text, exact: true }).count()).toBe(1)
    expect(await heardText(strip)).toBe(text)
    if (expanded) expect(await strip.getAttribute('aria-expanded')).toBe('true')
    else if (await strip.getAttribute('aria-expanded') !== 'true') await strip.click()
    await panel.waitFor()
    // Nothing else is in the list: one part, whose heading says how many.
    expect(await panel.locator('.queue-total').allTextContents()).toEqual([String(names.length)])
    expect((await panel.locator('.job-label').allTextContents()).sort()).toEqual([...names].sort())
    expect(await panel.getByRole('button', { name: 'Jump to job in chat' }).count()).toBe(phone ? Number(!!expanded) : names.length)
    expect(await panel.getByRole('button', { name: /^Cancel / }).count()).toBe(cancel ? names.length : 0)
    for (const name of names) {
      expect(await row(name).locator('.job-jump').evaluate(el => document.getElementById(el.getAttribute('aria-describedby')!)?.textContent)).toBe(name)
      expect(await row(name).locator('.job-line').getAttribute('aria-expanded')).toBe(String(expanded === name))
      expect(await row(name).locator('.job-detail').allTextContents()).toEqual(name === expanded ? [`${name} details`] : [])
    }
  }
  const go = async (id: string) => {
    await p.evaluate(id => { location.hash = `#/c/${id}` }, id)
    await frames()
  }
  if (phone) state.threads.push(sibling)
  await p.goto(`${origin}/#/c/${tid}`)
  if (phone === 'app') await overlayOn(p)
  await strip.click()
  await row('Amber').locator('.job-line').click()
  await count(['Amber', 'Lime'], 'Amber')
  const old = await p.locator('.job-row:has-text("Amber") :is(.job-jump,.job-cancel button,[data-action="cancel"]),#m-320022 .job-cancel button').elementHandles()
  expect(old).toHaveLength(3)
  const retired = async () => {
    for (const handle of old) expect(await handle.evaluate(el => { (el as HTMLElement).click(); return el.isConnected })).toBe(false)
    await frames()
    expect(posts).toEqual([])
    expect(await p.locator('#m-320022.highlight').count()).toBe(0)
    expect(errors).toEqual([])
  }
  return { p, state, reply, send, refresh, reconnect, release, count, retired, strip, row, posts, go, frames, reads: () => reads, otherReads: () => otherReads }
}

check('job visibility: removal during a delayed reconnect preserves the stalled sibling and its actions', async () => {
  const s = await scene()
  s.reply.jobs = [obsolete, lime]
  await s.reconnect()
  await s.count(['Amber', 'Lime'], 'Amber')
  s.send('THREAD_JOB', { thread_id: tid, id: amber.id, deleted: true })
  await s.row('Amber').waitFor({ state: 'detached' })
  expect(await s.strip.getAttribute('aria-expanded')).toBe('true')
  await s.count(['Lime'])
  await s.release()
  await s.retired()
  await s.count(['Lime'])
  await s.row('Lime').locator('.job-line').hover()
  await s.row('Lime').locator('.job-cancel button').click()
  await expect.poll(() => s.posts).toEqual([[`${listing}/pack/cancel`, { run_id: lime.run_id }]])
  await s.row('Lime').locator('.job-line').hover()
  await s.row('Lime').locator('.job-jump').click()
  await s.p.locator('#m-320021.highlight').waitFor()
}, 15000)

for (const status of [200, 403]) check(`job visibility: losing Jobs and regranting it retires a delayed ${status}`, async () => {
  const s = await scene()
  s.reply.status = status
  s.reply.jobs = [obsolete, lime]
  await s.reconnect()
  s.state.features = ['job-cancel']
  await s.refresh()
  await s.count([])
  s.send('THREAD_JOB', { thread_id: tid, job: obsolete })
  await s.count([])
  s.reply.status = 200
  s.reply.jobs = [lilac]
  s.state.features.push('jobs')
  await s.refresh()
  await s.strip.waitFor()
  await s.count(['Lilac'])
  await s.retired()
  await s.release()
  await s.count(['Lilac'])
}, 15000)

for (const regrant of [false, true]) check(`job visibility: a recent chat loses Jobs before ${regrant ? 'regrant' : 'return'}`, async () => {
  const s = await scene()
  await s.go(parent.id)
  await s.strip.waitFor({ state: 'detached' })
  s.state.features = []
  await s.refresh()
  const reads = s.reads()
  s.reply.jobs = [lilac]
  if (regrant) {
    s.state.features = ['jobs', 'job-cancel']
    await s.refresh()
  }
  await s.go(tid)
  await s.p.locator('#m-320022').waitFor()
  await s.frames()
  if (regrant) {
    await s.strip.waitFor()
    expect.soft(s.reads()).toBe(reads + 1)
    await s.count(['Lilac'])
  } else {
    expect(s.reads()).toBe(reads)
    await s.count([])
  }
  await s.retired()
})

check('job visibility: a held reconnect list is retired if the chat leaves before feature loss', async () => {
  const s = await scene()
  s.reply.jobs = [obsolete, lime]
  await s.reconnect()
  await s.go(parent.id)
  await s.strip.waitFor({ state: 'detached' })
  s.state.features = []
  await s.refresh()
  s.state.features = ['jobs', 'job-cancel']
  s.reply.jobs = [lilac]
  await s.refresh()
  await s.go(tid)
  await s.strip.waitFor()
  await s.release()
  await s.retired()
  await s.count(['Lilac'])
}, 15000)

// Freeze only the real Back animation. The store still accepts each state
// and starts an overview read after applying it, before releasing the slide.
async function slide(s: Awaited<ReturnType<typeof scene>>, loss: 'jobs' | 'thread' | 'neither') {
  const { p, state } = s
  const before = [s.reads(), s.otherReads()]
  await p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack') && !document.querySelector('.sidebar.open'))
  await p.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.app > .chat .chat-header .menu')!.click()
    const slide = document.querySelector('.app > .chat')!.getAnimations()
    if (!slide.length || !document.documentElement.hasAttribute('data-stack')) throw new Error('Back did not start a slide')
    for (const animation of slide) animation.pause()
    window.addEventListener('finish-slide', () => slide.forEach(a => a.play()), { once: true })
  })
  const snapshot = async () => {
    const overview = p.waitForResponse('**/client/overview')
    await s.refresh()
    await (await overview).finished()
    expect(await p.locator('html[data-stack]').count()).toBe(1)
  }
  const { features, threads } = state
  const title = p.locator('.side-title')
  state.guild = { ...guild, name: 'First snapshot' }
  state.guilds = [state.guild]
  if (loss === 'jobs') state.features = []
  if (loss === 'thread') state.threads = [sibling]
  await snapshot()
  state.guild = { ...guild, name: 'Second snapshot' }
  state.guilds = [state.guild]
  state.features = features
  state.threads = threads
  await snapshot()
  expect(await title.textContent()).toContain(guild.name)
  expect([s.reads(), s.otherReads()]).toEqual(before)
  const first = await p.evaluate(() => new Promise<string[]>(done => {
    const frame = () => {
      if (document.documentElement.hasAttribute('data-stack')) return void requestAnimationFrame(frame)
      done(Array.from(document.querySelectorAll('.job-card .job-label'), el => el.textContent ?? ''))
    }
    window.dispatchEvent(new Event('finish-slide'))
    requestAnimationFrame(frame)
  }))
  if (loss !== 'neither') expect.soft(first).not.toContain('Amber')
  expect(await title.textContent()).toContain('Second snapshot')
  await s.frames()
}

for (const phone of ['browser', 'app'] as const) {
  for (const loss of ['jobs', 'thread', 'neither'] as const) check(`job slide: ${phone}, same identifiers, ${loss === 'neither' ? 'unchanged access' : `loss of ${loss}`}`, async () => {
    const s = await scene(phone)
    const reads = s.reads()
    s.reply.jobs = [{ ...lilac, message_id: amber.message_id }]
    await slide(s, loss)
    await s.p.locator('#m-320022 .job-card').waitFor({ state: 'attached' })
    const labels = await s.p.locator('.job-card .job-label').allTextContents()
    expect.soft(s.reads() - reads).toBe(Number(loss !== 'neither'))
    expect(labels.sort()).toEqual(loss === 'neither' ? ['Amber', 'Lime'] : ['Lilac'])
    if (loss !== 'neither') await s.retired()
  }, 15000)

  for (const loss of ['jobs', 'thread'] as const) check(`job slide: ${phone}, delayed list across loss of ${loss}`, async () => {
    const s = await scene(phone)
    s.reply.jobs = [obsolete, lime]
    await s.reconnect()
    const reads = s.reads()
    s.reply.jobs = [{ ...lilac, message_id: amber.message_id }]
    await slide(s, loss)
    await s.p.locator('#m-320022 .job-card').waitFor({ state: 'attached' })
    expect.soft(s.reads() - reads).toBe(1)
    await s.release()
    expect(await s.p.locator('.job-card .job-label').allTextContents()).toEqual(['Lilac'])
    expect(await s.strip.getAttribute('aria-label')).toBe('1 running')
    await s.retired()
  }, 15000)

  check(`job slide: ${phone}, a recent thread is withdrawn and its mounted sibling stays`, async () => {
    const s = await scene(phone)
    await s.p.locator('.chat-header .menu').click()
    await s.p.waitForFunction(() => !document.documentElement.hasAttribute('data-stack') && !!document.querySelector('.sidebar.open'))
    await s.go(sibling.id)
    const other = s.p.locator('#m-320025 .job-card')
    await other.waitFor()
    const card = await other.elementHandle()
    const before = s.otherReads(), reads = s.reads()
    s.reply.jobs = [{ ...lilac, message_id: amber.message_id }]
    await slide(s, 'thread')
    expect(await card.evaluate(node => node.isConnected)).toBe(true)
    expect(await other.locator('.job-label').textContent()).toBe('Lime')
    expect(s.otherReads()).toBe(before)
    expect(s.reads()).toBe(reads)
    await s.go(tid)
    await s.p.locator('#m-320022 .job-card').waitFor({ state: 'attached' })
    expect.soft(s.reads() - reads).toBe(1)
    expect(await s.p.locator('.job-card .job-label').allTextContents()).toEqual(['Lilac'])
    await s.retired()
  }, 15000)
}

for (const lost of [false, true]) check(`job visibility: a recent thread ${lost ? 'disappears and returns' : 'stays listed during another change'}`, async () => {
  const s = await scene()
  await s.go(parent.id)
  await s.strip.waitFor({ state: 'detached' })
  const reads = s.reads()
  s.state.threads = lost ? [] : [thread, { ...thread, id: '320012' }]
  await s.refresh()
  s.state.threads = [thread]
  s.reply.jobs = [lilac]
  await s.refresh()
  await s.go(tid)
  await s.strip.waitFor()
  expect.soft(s.reads()).toBe(reads + Number(lost))
  await s.count(lost ? ['Lilac'] : ['Amber', 'Lime'])
  await s.retired()
})

check('job visibility: reconnect repairs a missed removal while another job stays expanded', async () => {
  const s = await scene()
  await s.row('Lime').locator('.job-line').click()
  s.reply.jobs = [lime]
  await s.reconnect(false)
  await s.count(['Lime'], 'Lime')
  await s.retired()
}, 15000)

check('job visibility: a transient outage retains detail until a successful retry', async () => {
  const s = await scene()
  s.reply.status = 503
  await s.reconnect(false)
  s.reply.status = 200
  s.reply.jobs = [lime]
  await s.count(['Amber', 'Lime'], 'Amber')
  await s.row('Amber').waitFor({ state: 'detached' })
  await s.count(['Lime'])
  await s.retired()
}, 15000)

check('job visibility: losing only Cancel keeps the count, detail and Jump', async () => {
  const s = await scene()
  s.state.features = ['jobs']
  await s.refresh()
  await s.count(['Amber', 'Lime'], 'Amber', false)
  expect(await s.p.locator('.job-cancel button').count()).toBe(0)
  await s.row('Amber').locator('.job-jump').click()
  await s.p.locator('#m-320022.highlight').waitFor()
  expect(s.posts).toEqual([])
})

for (const status of [401, 403, 404]) check(`job visibility: a current ${status} clears the panel until regrant`, async () => {
  const s = await scene()
  s.reply.status = status
  await s.reconnect(false)
  await s.count([])
  s.send('THREAD_JOB', { thread_id: tid, job: obsolete })
  await s.count([])
  s.reply.status = 200
  s.reply.jobs = [lilac]
  await s.refresh('ACCESS_CHANGED')
  await s.strip.waitFor()
  await s.retired()
  await s.count(['Lilac'])
}, 15000)

check('job visibility: a checked thread withdrawal and regrant cannot revive the pre-check list', async () => {
  const s = await scene()
  s.reply.jobs = [obsolete, lime]
  await s.reconnect()
  s.state.threads = []
  await s.refresh('CHANNEL_PERMISSIONS_UPDATE')
  await s.count([])
  s.state.threads = [thread]
  s.reply.jobs = [lilac]
  await s.refresh('ACCESS_CHANGED')
  await s.go(tid)
  await s.strip.waitFor()
  await s.count(['Lilac'])
  await s.release()
  await s.retired()
  await s.count(['Lilac'])
}, 15000)

const centreHit = (el: Element) => {
  const b = el.getBoundingClientRect()
  return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
}
for (const phone of [undefined, 'browser', 'app'] as const) {
  check(`live regrant status leaves the strip usable: ${phone ?? 'desktop'}`, async () => {
    const s = await scene(phone)
    s.state.threads = []
    await s.refresh('CHANNEL_PERMISSIONS_UPDATE')
    await s.count([])
    s.state.threads = [thread]
    s.reply.jobs = [lilac]
    await s.refresh('ACCESS_CHANGED')
    await s.go(tid)
    await s.strip.waitFor()
    const status = s.p.locator('.snackbar[role=alert]')
    await status.waitFor()
    expect(await status.getByRole('button').allInnerTexts()).toEqual([''])
    expect(await status.evaluate(centreHit)).toBe(true)
    expect(await s.strip.evaluate(centreHit)).toBe(true)
    const bar = (await status.boundingBox())!, strip = (await s.strip.boundingBox())!
    expect(bar.y).toBeGreaterThan(0)
    expect(bar.y + bar.height).toBeLessThanOrEqual(strip.y - (phone ? 10 : 0))
    if (phone) await s.strip.tap()
    else await s.strip.click()
    await s.p.getByRole('dialog', { name: 'Running' }).waitFor()
    await s.frames()
    expect(await status.isVisible()).toBe(true)
    if (phone) await expect.poll(() => s.p.locator('.chat-foot').evaluate(el => el.style.getPropertyValue('--notice-room'))).toBe('')
    await s.release()
    expect(s.posts).toEqual([])
  }, 15_000)

  check(`ordinary notice has room between the chat with its Jump and the box, and gives it back: ${phone ?? 'desktop'}`, async () => {
    const fork = { ...messages[0]!, id: '320024', author: { ...me, bot: false }, content: 'Example' }
    const older = Array.from({ length: 64 }, (_, i) => ({ ...messages[0]!, id: String(319900 + i), content: `Older ${i}` }))
    const s = await scene(phone, [...older, ...messages, fork]), p = s.p
    await p.keyboard.press('Escape')
    await p.locator('.wait-lift').waitFor({ state: 'detached' })
    if (phone) await p.setViewportSize({ width: 320, height: 568 })
    const list = p.locator('.chat-history'), footer = p.locator('.footer')
    const jump = p.locator('.jump-dock.bottom button:visible')
    const notice = footer.locator('.snackbar[role=status]', { hasText: 'Fork started' })
    const open = notice.getByRole('button', { name: 'Open' })
    const position = () => list.evaluate(el => [el.scrollTop, el.clientHeight, el.scrollHeight])
    const room = () => footer.evaluate(el => el.parentElement!.style.getPropertyValue('--notice-room'))
    const atEnd = () => list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
    await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    await jump.waitFor({ state: 'hidden' })
    await s.frames()
    const initial = await position()
    const started = Date.now()
    s.send('MESSAGE_UPDATE', { ...fork, fork_thread: sibling.id })
    await open.waitFor()
    const checkNotice = async () => {
      await s.frames()
      // It glides in: where it comes to rest is what counts.
      await notice.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
      const n = (await notice.boundingBox())!, strip = (await s.strip.boundingBox())!
      expect(n.y).toBeGreaterThan(0)
      expect(n.y + n.height).toBeLessThanOrEqual(strip.y - (phone ? 10 : 0))
      expect(await open.evaluate(centreHit)).toBe(true)
      expect(await s.strip.evaluate(centreHit)).toBe(true)
      expect(await room()).not.toBe('')
      return n.y
    }
    const rest = await checkNotice()
    // The chat ends above it, the newest message still in view.
    const foot = async () => { const b = (await list.boundingBox())!; return b.y + b.height }
    expect(await atEnd()).toBeLessThanOrEqual(1)
    // It glides up with what comes (foot-grows.ts): where it comes to rest is what counts.
    await expect.poll(foot).toBeLessThanOrEqual(rest)
    await list.evaluate(el => { el.scrollTop = 80 })
    await jump.waitFor()
    expect(await checkNotice()).toBeCloseTo(rest, 0)
    expect(await jump.evaluate(centreHit)).toBe(true)
    const button = (await jump.last().boundingBox())!
    expect(button.y + button.height).toBeLessThanOrEqual(rest)
    expect((await position())[0]).toBe(80)
    await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    await jump.waitFor({ state: 'hidden' })
    expect(await checkNotice()).toBeCloseTo(rest, 0)
    if (phone === 'app') {
      const top = async () => (await footer.boundingBox())!.y
      const down = await top()
      await p.locator('.composer textarea').first().focus()
      await appKeyboard(p, 200)
      await expect.poll(top).toBeCloseTo(down - 200, 0)
      expect(await checkNotice()).toBeCloseTo(rest - 200, 0)
      await appKeyboard(p, 0)
      await expect.poll(top).toBeCloseTo(down, 0)
      expect(await checkNotice()).toBeCloseTo(rest, 0)
    }
    expect(await atEnd()).toBeLessThanOrEqual(1)
    // It offers Open: long enough to read and to press.
    await notice.waitFor({ state: 'detached', timeout: 10_000 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(7900)
    await s.frames()
    // Its room goes with it, once it has faded, and the chat glides back into it.
    await expect.poll(room).toBe('')
    await expect.poll(position).toEqual(initial)
    expect(s.posts).toEqual([])
    await s.release()
  }, 30_000)
}
