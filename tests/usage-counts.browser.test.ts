// Usage counting in the built app, headless Chromium, as the hub owner.
//
// The counts come from class names and fixed words in the app, which change. A renamed one
// would count nothing, and nothing reads as "he never uses it". So every surface on the
// allow-list that this hub can produce is performed in the page, one row of the table below
// each, and must add at least one to its own counts: a broken selector fails here.
//
// First: nothing is counted or kept until the owner switches it on, on the Usage page.
// Then: the Usage page is reached from Machines even without plan reports and shows what was done;
// neither a post nor the file holds a channel id, a name or a word of what was seeded or
// typed; the page a fresh load opens on is counted though the hub has not yet said counting
// is on; off stops every window; and a member who is not the owner counts nothing and asks
// the hub nothing.
// Needs `pnpm build:web` and a Playwright Chromium (PLAYWRIGHT_CHROMIUM overrides).
//
//   pnpm vitest run tests/usage-counts.browser.test.ts

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { LOGIN, listedThread, startTestHub, waitFor } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'
import { SqliteDb } from '../src/sqlite.ts'
import { ALLOWED, allowed, DEVICES, VIEWPORTS } from '../src/usage/allow.ts'
import type { Usage } from '../src/usage/server.ts'

const openMachines = (p: Page) => p.getByRole('button', { name: /^Machines\b/ }).click()
const machineUsage = async (p: Page) => {
  await openMachines(p)
  const machines = p.locator('.machines-panel')
  await machines.getByRole('tab', { name: 'Usage' }).click()
  await machines.getByText('No account usage reported').waitFor()
  return machines.getByRole('button', { name: 'Usage page' })
}
const mentions = async (p: Page) => {
  await p.getByRole('button', { name: /^Inbox/ }).first().click()
  await p.getByRole('tab', { name: 'Mentions' }).click()
  await p.getByRole('tab', { name: 'Mentions', selected: true }).waitFor()
}

const webDir = process.env['VOCORUM_TEST_WEB_DIR'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1])).map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((bin) => fs.existsSync(bin)) : undefined)
const ready = fs.existsSync(path.join(webDir, 'index.html')) && executablePath

const TYPED = 'Counting must never keep these words'

type Step = { what: string; counts: string[]; wait?: number; run: () => Promise<unknown> }

test.skipIf(!ready)('every surface is performed and counted, with no id, name or text; a member counts nothing', async () => {
  const t = await startTestHub()
  await t.hub.stop()
  // As a hub ships: no list of extensions is given.
  const hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  const demo = await startDemoBot(hub)
  const lounge = await demo.kimaki.guild.channels.create({ name: 'Lounge', type: 2 })
  const origin = `http://localhost:${hub.port}`
  // A microphone that needs no asking, for the voice note.
  const browser = await chromium.launch({ executablePath, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  const authenticator = async (context: BrowserContext, page: Page) => {
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  }
  const usageCalls = (page: Page, into: string[]) => page.on('request', (r) => void (new URL(r.url()).pathname.startsWith('/client/x/usage/') && into.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() ?? ''}`)))
  const isPost = (call: string) => call.startsWith('POST /client/x/usage/counts')
  const hide = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event('pagehide')))
  const file = (hub.extensions.find((e) => e.id === 'usage') as Usage).store.file
  const read = async () => {
    if (!fs.existsSync(file)) return []
    const db = new SqliteDb(file)
    try {
      return (await db.execute('SELECT * FROM usage_days ORDER BY day, device, viewport, surface, action')).rows as Array<Record<string, string | number>>
    } finally {
      db.close()
    }
  }
  // surface/action -> how many, over every device and width.
  const counted = async () => {
    const sums = new Map<string, number>()
    for (const r of await read()) sums.set(`${r['surface']}/${r['action']}`, (sums.get(`${r['surface']}/${r['action']}`) ?? 0) + Number(r['n']))
    return sums
  }
  try {
    const context = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', permissions: ['microphone'] })
    // The page's own clock, so half a minute on a page need not be waited for.
    await context.clock.install()
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const posts: string[] = []
    usageCalls(page, posts)
    // Give Machines a service count and the embedded list a real row.
    await page.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: [{ unit: 'web-api.service', kind: 'service', description: 'web-api', status: 'running', sub: 'running', pid: 41, since: new Date().toISOString(), restarts: 0, enabled: true, transient: false, version: null, next: null, threads: [], timer: null, runs: null }] } }))
    await authenticator(context, page)
    await page.goto(origin)
    await page.getByLabel('Pairing code').fill(await hub.store.createPairing('desk'))
    await page.getByText('Pair this device').click()
    await listedThread(page, 'Fix footer on short turns', { channel: 'kimaki' })

    // What the steps reach for. Where it can, a step finds things by role and name rather than by
    // the class names the watcher itself reads, so a rename shows up as a count of nothing.
    const row = (name: string) => page.locator('.sidebar .channel', { hasText: name }).first()
    const title = (name: string) => page.locator('.app > .chat .chat-title', { hasText: name })
    const message = (text: string) => page.locator('.messages .message', { hasText: text }).last()
    const head = (name: string | RegExp) => page.locator('.app > .chat > .chat-header').getByRole('button', { name })
    const item = (name: string | RegExp) => page.getByRole('menuitem', { name })
    const panels = page.getByRole('complementary')
    const workspace = page.getByRole('complementary', { name: 'Workspace' })
    // Once read and idle the thread is behind #kimaki's "N older" row (public 5fba2bb3: only working,
    // waiting or unread threads are listed under a channel): listedThread unfolds it when it is not listed.
    const toThread = async () => { await listedThread(page, 'Fix footer on short turns', { channel: 'kimaki' }); await row('Fix footer on short turns').click(); await message('Found it').waitFor() }
    const halfAMinute = () => page.clock.runFor(30_500)
    // Sent means the hub's copy: until it arrives the row is this device's own ("sending"), and
    // what follows his turn has not happened yet.
    const say = async (text: string) => { await page.locator('.app > .chat .composer textarea').fill(text); await page.keyboard.press('Enter'); await page.locator('.messages .message:not(.sending)', { hasText: text }).last().waitFor() }
    const escape = async () => { for (let i = 0; i < 3 && (await panels.count()) + (await page.getByRole('dialog').count()) + (await page.getByRole('menu').count()) > 0; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(250) } }
    // A side panel of the open thread: opened, seen, closed.
    const panel = (what: string, kind: string, open: () => Promise<unknown>): Step => ({
      what: `the ${what} panel`,
      counts: [`panel-${kind}/open`],
      run: async () => { await toThread(); await open(); await panels.first().waitFor(); await escape(); await panels.first().waitFor({ state: 'detached' }) },
    })
    // Every section of a settings layer in turn (it opens on its first), then out.
    const settings = async (name: string, sections: string[]) => {
      const dialog = page.getByRole('dialog', { name })
      for (const section of sections) {
        await dialog.getByRole('button', { name: section, exact: true }).click()
        await dialog.locator('[aria-current="page"]', { hasText: section }).waitFor()
      }
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    }
    const sections = (kind: string, names: string[]) => ['settings/open', ...names.map((n) => `settings-${kind}${n}/open`)]
    const steps: Step[] = [
      // Pages: opened, and time on them.
      { what: 'a thread, half a minute in front', counts: ['thread/open', 'thread/dwell'], run: async () => { await toThread(); await halfAMinute() } },
      {
        what: 'the same thread, half a minute with another window in front',
        counts: ['thread/watch'],
        // Visible, as on a second screen, while his hands are elsewhere.
        run: async () => {
          await page.evaluate(() => void Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false }))
          await halfAMinute()
          await page.evaluate(() => void delete (document as { hasFocus?: unknown }).hasFocus)
        },
      },
      { what: 'Mentions in Inbox', counts: ['inbox/open', 'inbox/dwell'], run: async () => { await mentions(page); await halfAMinute(); await escape() } },
      { what: 'a channel', counts: ['channel/open', 'channel/dwell'], run: async () => { await row('website').click(); await message('Deployed').waitFor(); await halfAMinute() } },
      // Settings: each of the three layers, and every section of each (each is read from its label).
      {
        what: 'a thread\'s settings, every section',
        counts: sections('channel-', ['overview', 'notifications', 'output', 'permissions', 'archive', 'delete']),
        run: async () => { await toThread(); await head('More').click(); await item('Edit thread').click(); await settings('Channel settings', ['Notifications', 'Output view', 'Permissions', 'Archive', 'Delete Thread']) },
      },
      {
        what: 'server settings, every section',
        counts: sections('server-', ['overview', 'channels', 'notifications', 'privacy', 'roles', 'members', 'permissions']),
        run: async () => { await page.locator('.sidebar button[aria-haspopup="menu"]', { hasText: 'Home' }).click(); await item('Server settings').click(); await settings('Server settings', ['Channels', 'Notification Settings', 'Privacy Settings', 'Roles', 'Members', 'Permissions']) },
      },
      {
        what: 'user settings, every section',
        counts: sections('', ['account', 'devices', 'notifications', 'appearance', 'accessibility', 'updates', 'privacy']),
        run: async () => { await page.getByRole('button', { name: 'Settings', exact: true }).click(); await page.getByText('User Settings', { exact: true }).first().click(); await settings('User Settings', ['Devices', 'Notifications', 'Appearance', 'Accessibility', 'Updates', 'Privacy']) },
      },
      // Side panels, including a channel shortcut to a tab and a tab opened by hand.
      panel('Search', 'search', () => head('Search messages').click()),
      panel('Mentions here', 'mentions', async () => { await head('Notification Settings').click(); await item('Mentions in this chat').click() }),
      panel('Scheduled in Agents', 'scheduled', async () => {
        await head('More').click()
        await item(/^Scheduled/).click()
        await page.locator('.agents-panel .scheduled-list').waitFor()
      }),
      panel('Linked sessions', 'links', async () => { await head('More').click(); await item(/^Linked sessions/).click() }),
      panel('Services in Machines', 'services', async () => {
        await openMachines(page)
        const machines = page.locator('.machines-panel')
        await machines.getByRole('tab', { name: 'Services' }).click()
        await machines.locator('.service-row').first().waitFor()
        await machines.getByRole('tab', { name: 'This thread' }).click()
        await machines.getByRole('tab', { name: 'All', exact: true }).click()
        await machines.locator('.service-row').first().waitFor()
      }),
      panel('Pinned Messages', 'pins', () => head('Pinned Messages').click()),
      panel('Members', 'members', () => head('Members').click()),
      panel('Threads', 'threads', () => head('Threads').click()),
      panel('Inbox', 'inbox', () => page.getByRole('button', { name: /Inbox/ }).first().click()),
      panel('Agents', 'agents', () => page.getByRole('button', { name: /^Agents\b/ }).click()),
      panel('Machines', 'machines', () => openMachines(page)),
      // The message box.
      { what: 'a message sent', counts: ['composer/send'], run: async () => { await toThread(); await say(TYPED) } },
      {
        what: 'a voice note sent',
        counts: ['voice-note/send'],
        wait: 20_000,
        run: async () => {
          await toThread()
          await page.getByRole('button', { name: 'Record a voice message' }).click()
          const send = page.getByRole('button', { name: 'Send voice message' })
          await send.waitFor()
          await page.waitForTimeout(1500)
          await send.click()
        },
      },
      // The Workspace: by his click, a file opened in it from the chat, and closed. It no longer
      // opens by itself for an agent (an ask marks its button), so open-auto is not performed.
      {
        what: 'the Workspace opened by his click',
        counts: ['workspace/open'],
        run: async () => {
          await toThread()
          await demo.thread.send({ content: 'The report', files: [{ attachment: Buffer.from('# Report\n\nAll good.\n'), name: 'report.md' }] })
          await message('The report').waitFor()
          await head('Workspace').click()
          await workspace.waitFor()
        },
      },
      {
        what: 'a file opened in the Workspace from the chat',
        counts: ['panel-look/open'],
        run: async () => {
          await message('The report').hover()
          await message('The report').getByRole('button', { name: 'Open in Workspace' }).click()
          await workspace.locator('.wsp-body.look-markdown').waitFor()
        },
      },
      {
        what: 'the Workspace closed',
        counts: ['workspace/close'],
        run: async () => {
          await workspace.getByRole('button', { name: 'Close', exact: true }).click()
          await workspace.waitFor({ state: 'detached' })
        },
      },
      {
        what: 'a thread opened beside its channel',
        counts: ['panel-split/open'],
        run: async () => {
          await row('kimaki').click()
          await message('Fix the footer').waitFor()
          await page.locator('.messages').getByRole('link', { name: /Fix footer on short turns/ }).first().click()
          await page.getByRole('complementary', { name: 'Thread' }).waitFor()
          await page.getByRole('button', { name: 'Close thread' }).click()
          await page.getByRole('complementary', { name: 'Thread' }).waitFor({ state: 'detached' })
        },
      },
      // A wide desk screen.
      {
        what: 'a voice room, and half a minute in it (2560 wide)',
        counts: ['voice-room/open', 'voice-room/dwell'],
        run: async () => {
          await page.setViewportSize({ width: 2560, height: 1300 })
          await row('Lounge').click()
          await title('Lounge').waitFor()
          await halfAMinute()
          await page.setViewportSize({ width: 1440, height: 900 })
        },
      },
    ]

    // A hub counts nothing until its owner switches it on: a page looked at before leaves no post and no file.
    await toThread()
    await halfAMinute()
    await hide(page)
    await (await machineUsage(page)).click()
    await page.getByRole('tab', { name: 'Activity' }).click()
    await page.getByText('Counting is off. Nothing is stored.').waitFor()
    const count = page.getByRole('switch', { name: 'Count what I use' })
    expect(await count.getAttribute('aria-checked')).toBe('false')
    expect([posts.filter(isPost), fs.existsSync(file)]).toEqual([[], false])
    await count.click()
    await page.locator('[role="switch"][aria-checked="true"]').waitFor()
    // The line above the switch follows it.
    await page.getByText(/^Counting started on .+ Nothing has been counted yet\.$/).waitFor()

    // Each step must add to every count it names. What a step could not do, or did without
    // anything being counted, is collected, so one run names every broken surface.
    const broken: string[] = []
    const performed = new Set<string>()
    for (const step of steps) {
      const before = await counted()
      try {
        await step.run()
      } catch (error) {
        broken.push(`${step.what}: could not be done (${String((error as Error).message).split('\n').slice(0, 3).join(' ').replace(/\u001b\[\d+m/g, '')})`)
        await escape().catch(() => {})
        await page.setViewportSize({ width: 1440, height: 900 })
        continue
      }
      let missing = step.counts
      const deadline = Date.now() + (step.wait ?? 4000)
      do {
        await hide(page)
        await new Promise((r) => setTimeout(r, 100))
        const now = await counted()
        missing = step.counts.filter((key) => (now.get(key) ?? 0) <= (before.get(key) ?? 0))
      } while (missing.length && Date.now() < deadline)
      if (missing.length) broken.push(`${step.what}: nothing counted for ${missing.join(', ')}`)
      for (const key of step.counts) performed.add(key)
    }
    expect(broken).toEqual([])
    // Filtering a tab's list does not open it again. A drawer opened again within a few minutes comes
    // back on the tab it was left on (tab-memory.ts), so the Agents and Machines steps, run just after
    // their Scheduled and Services steps, show those tabs again: one more opening each, no more.
    const totals = await counted()
    expect(totals.get('panel-scheduled/open')).toBe(2)
    expect(totals.get('panel-services/open')).toBe(2)

    // The table covers the allow-list: every surface and action is in some step, but for these.
    const unasserted = Object.entries(ALLOWED).flatMap(([surface, actions]) => actions.map((action) => `${surface}/${action}`)).filter((key) => !performed.has(key))
    // Time watched is sampled by one line for every page, and is asserted on the thread above. The
    // Workspace opening by itself is still counted (a link to it, an address) but no agent makes it.
    expect(unasserted.sort()).toEqual(['channel/watch', 'inbox/watch', 'voice-room/watch', 'workspace/open-auto'])

    // Machines leads to Usage before the first plan report.
    expect(await page.locator('.sidebar').getByText('Usage', { exact: true }).count()).toBe(0)
    const report = await machineUsage(page)
    await report.click()
    // The page opens on Limits; a hub that reports none yet says so. What was counted is its second view.
    await page.getByRole('tab', { name: 'Limits', selected: true }).waitFor()
    await page.getByText('No login or API key has reported its limits yet.').waitFor()
    expect(page.url()).toBe(`${origin}/#/x/usage`)
    await page.getByRole('tab', { name: 'Activity' }).click()
    const table = page.getByRole('table', { name: 'Where the time goes' })
    await table.getByRole('row', { name: /Thread/ }).waitFor()
    // Opens, per day, minutes in front, per day, minutes watched; the bar has a dimmer part for the watching.
    expect(await table.getByRole('row', { name: /Thread/ }).innerText()).toMatch(/^Thread\s+\d+\s+[\d.]+\s+\d+\s+[\d.]+\s+\d+/)
    expect(await table.getByRole('row', { name: /Thread/ }).locator('.us-bar i.watched').count()).toBe(1)
    await page.getByText('In front: minutes the window was visible and you were working in it.').waitFor()
    await page.getByText('If two windows are visible at once, each one counts, so watched can add up to more than the clock.').waitFor()
    await page.getByRole('table', { name: 'Top actions' }).getByRole('row', { name: /Message box sent/ }).waitFor()
    await page.getByRole('table', { name: 'Window width' }).getByRole('row', { name: /1100-1600/ }).waitFor()
    await page.getByRole('table', { name: 'Window width' }).getByRole('row', { name: /2400-3200/ }).waitFor()
    expect(await page.getByRole('switch', { name: 'Count what I use' }).getAttribute('aria-checked')).toBe('true')
    // Nowhere on the page is there a time of day.
    expect(await page.locator('.chat.usage').innerText()).not.toMatch(/\d\d:\d\d/)

    // Every stored row is its six fields from the fixed lists, by day, at the two widths used.
    const days = await read()
    expect(days.length).toBeGreaterThan(0)
    for (const r of days) {
      expect(Object.keys(r).sort()).toEqual(['action', 'day', 'device', 'n', 'surface', 'viewport'])
      expect(allowed(r['surface'], r['action'])).toBe(true)
      expect(String(r['day'])).toMatch(/^\d{4}-\d\d-\d\d$/)
      expect(r['device']).toBe('desktop')
      expect(VIEWPORTS).toContain(r['viewport'])
      expect(DEVICES).toContain(r['device'])
    }
    expect([...new Set(days.map((r) => r['viewport']))].sort()).toEqual(['1100-1600', '2400-3200'])
    // Each half minute went to in front or to watched, never to both.
    const sums = await counted()
    for (const key of ['thread/dwell', 'thread/watch', 'inbox/dwell', 'channel/dwell', 'voice-room/dwell']) expect((sums.get(key) ?? 0) % 30, key).toBe(0)

    // Nothing that names a place, a person or a message: not in a post, not in the file.
    const state = await page.evaluate(() => fetch('/client/state').then((r) => r.json())) as { me: { id: string }; guild: { id: string; name: string }; channels: Array<{ id: string; name?: string }>; threads: Array<{ id: string; name?: string }>; users: Array<{ id: string; username: string }> }
    const secrets = [
      ...[...state.channels, ...state.threads].flatMap((c) => [c.id, c.name ?? '']),
      ...state.users.flatMap((u) => [u.id, u.username]),
      state.me.id, state.guild.id, state.guild.name, demo.thread.id, demo.kimaki.id, lounge.id, TYPED, 'Carry on', 'Found it', 'footer', 'report.md', 'The report', 'All good',
    ].filter((s) => s.length >= 4)
    expect(secrets).toContain(demo.thread.id)
    expect(secrets).toContain('Fix footer on short turns')
    expect(secrets).toContain('Lounge')
    const bytes = [file, `${file}-wal`].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString('latin1')).join('')
    const sent = posts.filter(isPost)
    expect(sent.length).toBeGreaterThan(0)
    for (const secret of secrets) {
      expect(bytes.includes(secret), `the file holds "${secret}"`).toBe(false)
      for (const p of posts) expect(p.includes(secret), `a request holds "${secret}"`).toBe(false)
    }
    // A post is a device kind and rows of surface, action, width and count: no time, no id.
    for (const p of sent) {
      const body = JSON.parse(p.slice(p.indexOf('{'))) as { device: string; rows: Array<Record<string, unknown>> }
      expect(Object.keys(body).sort()).toEqual(['device', 'rows'])
      for (const r of body.rows) expect(Object.keys(r).sort()).toEqual(['a', 'n', 's', 'v'])
      expect(p).not.toMatch(/\d{10,}/)
    }

    // A fresh load on a channel, with the hub slow to say whether counting is on: nothing is
    // posted before the answer, and the page it opened on is counted once the answer is yes.
    const asks = (calls: string[]) => calls.filter((c) => c !== 'GET /client/x/usage/state ')
    const opens = async (surface: string) => (await counted()).get(`${surface}/open`) ?? 0
    const [channels, threads] = [await opens('channel'), await opens('thread')]
    const fresh = await context.newPage()
    const early: string[] = []
    usageCalls(fresh, early)
    let answer!: () => void
    const asked = new Promise<void>((resolve) => (answer = resolve))
    await fresh.route('**/client/x/usage/state', async (route) => { await asked; await route.continue() })
    await fresh.goto(`${origin}/#/c/${demo.website.id}`)
    await fresh.locator('.app > .chat .composer').waitFor()
    await (await listedThread(fresh, 'Fix footer on short turns', { channel: 'kimaki' })).click()
    await fresh.locator('.messages .message', { hasText: 'Found it' }).waitFor()
    await hide(fresh)
    await fresh.waitForTimeout(300)
    // All it has done is ask.
    expect(early.length).toBeGreaterThan(0)
    expect(asks(early)).toEqual([])
    expect([await opens('channel'), await opens('thread')]).toEqual([channels, threads])
    answer()
    await waitFor(async () => { await hide(fresh); return early.some(isPost) })
    await waitFor(async () => (await opens('thread')) === threads + 1)
    expect(await opens('channel')).toBe(channels + 1)
    const settled = await read()

    // Turned off on the page: every window of his stops at once, and a later page hide posts nothing.
    await page.getByRole('switch', { name: 'Count what I use' }).click()
    await page.locator('[role="switch"][aria-checked="false"]').waitFor()
    const before = posts.length
    await page.evaluate((id) => { location.hash = `#/c/${id}` }, demo.website.id)
    await toThread()
    await page.clock.runFor(61_000)
    await hide(page)
    await page.waitForTimeout(300)
    expect(posts.slice(before).filter(isPost)).toEqual([])
    // And a fresh load while it is off: what it held before the hub's no is dropped, never posted.
    const off = await context.newPage()
    const late: string[] = []
    usageCalls(off, late)
    const told = off.waitForResponse((r) => new URL(r.url()).pathname === '/client/x/usage/state')
    await off.goto(`${origin}/#/c/${demo.website.id}`)
    await off.locator('.app > .chat .composer').waitFor()
    await told
    await (await listedThread(off, 'Fix footer on short turns', { channel: 'kimaki' })).click()
    await off.locator('.messages .message', { hasText: 'Found it' }).waitFor()
    await hide(off)
    await hide(fresh)
    await off.waitForTimeout(300)
    expect(late.length).toBeGreaterThan(0)
    expect(asks(late)).toEqual([])
    expect(early.filter(isPost)).toHaveLength(1)
    expect(await read()).toEqual(settled)
    await off.close()
    await fresh.close()
    await page.evaluate(() => fetch('/client/x/usage/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"on":true}' }))

    // A member who is not the hub owner: no way to it, no page, and not one request.
    const invite = await page.evaluate((guild) => fetch(`/client/guilds/${guild}/invites`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'mallory' }) }).then((r) => r.json()), t.config.guildId) as { code: string; user: { id: string } }
    await hub.store.setProfile(invite.user.id, { tailscaleLogin: 'mallory@example.com' })
    await hub.refreshLogins()
    const theirs: string[] = []
    const other = await browser.newContext({ extraHTTPHeaders: { 'tailscale-user-login': 'mallory@example.com' }, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
    await other.clock.install()
    const member = await other.newPage()
    usageCalls(member, theirs)
    await authenticator(other, member)
    await member.goto(origin)
    await member.getByLabel('Pairing code').fill(invite.code)
    await member.getByText('Pair this device').click()
    await mentions(member)
    await member.keyboard.press('Escape')
    await openMachines(member)
    await member.locator('.machines-panel').waitFor()
    expect(await member.locator('.machines-panel').getByRole('tab').count()).toBe(0)
    await member.keyboard.press('Escape')
    expect(await member.getByRole('button', { name: /^Usage( page)?$/ }).count()).toBe(0)
    await member.clock.runFor(61_000)
    await hide(member)
    await member.goto(`${origin}/#/x/usage`)
    await member.waitForTimeout(300)
    expect(await member.locator('.chat.usage').count()).toBe(0)
    expect(theirs).toEqual([])
    expect(await read()).toEqual(settled)
  } finally {
    await browser.close()
    await demo.stop()
    await hub.stop()
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
}, 300_000)
