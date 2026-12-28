// Services is in Machines: a thread's header has no Services button of its own. With a
// thread open, the drawer has two tabs, This thread and All, Discord's tabs with a line that slides
// to the one chosen. The choice is kept on this device: with This thread chosen, each thread shows
// its own; a page with no thread shows all, and This thread is back once a thread is open again.

import { openDashboardTab } from './dashboard-tab.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
let other = ''
const NOW = new Date().toISOString()
const unit = (name: string, threads: string[]) => ({ unit: `${name}.service`, kind: 'service', description: name, status: 'running', sub: 'running', pid: 41, since: NOW, restarts: 0, enabled: true, transient: false, version: null, next: null, threads, timer: null, runs: null })

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Migrate the parser' })
  await t.send('Started on the parser.')
  other = t.id
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

async function open(size: 'desktop' | 'phone' = 'desktop', storage: Record<string, string> = {}) {
  const p = await f.page(size, storage)
  // The line's slide is checked as it moves: the kit's windows reduce motion.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  const services = [unit('web-api', [f.demo.thread.id]), unit('price-feed', [f.demo.thread.id]), unit('indexer', [])]
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services } }))
  return p
}
const panel = (p: Page) => p.locator('.machines-panel')
const names = (p: Page) => panel(p).locator('.service-row .service-line > b').allInnerTexts()
const rows = (p: Page) => panel(p).locator('.service-row').count()
const tab = (p: Page, name: string) => panel(p).getByRole('tab', { name })

test.skipIf(!ready)('removing a service invalidates its open confirmation', async () => {
  const p = await open()
  let posts = 0
  try {
    await p.route('**/client/services/*/*', async r => {
      if (r.request().method() === 'POST') posts++
      await r.fulfill({ json: { events: [] } })
    })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await openDashboardTab(p, 'Services')
    await panel(p).locator('.service-row', { hasText: 'web-api' }).click()
    await panel(p).getByRole('button', { name: 'Stop', exact: true }).click()
    const action = p.getByRole('alertdialog').getByRole('button', { name: 'Stop', exact: true })
    await action.waitFor()
    f.hub.events.send('SERVICES', { services: [] })
    await panel(p).getByText('Service removed').waitFor()
    expect(await action.count()).toBe(0)
    expect(posts).toBe(0)
  } finally { await p.context().close() }
})

for (const size of ['phone', 'desktop'] as const) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`late startup services respect the fresh thread filter, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme, servicesTab: 'all' })
    const gate = Promise.withResolvers<void>()
    const first = Promise.withResolvers<void>()
    let reads = 0
    await p.route('**/client/services', async route => {
      const old = ++reads === 1
      if (old) { first.resolve(); await gate.promise }
      const services = [unit(old ? 'former-api' : 'current-api', [f.demo.thread.id]), unit('another-job', [other])]
      await route.fulfill({ json: { available: true, services } })
    })
    try {
      await f.go(p, `#/c/${f.demo.thread.id}`)
      await first.promise
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Review this draft later')
      await draft.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(7, 11))
      if (size === 'phone') await p.locator('.chat-header .icon-button.menu').first().tap()
      await openDashboardTab(p, 'Services', size === 'phone')
      await panel(p).locator('.service-row', { hasText: 'current-api' }).waitFor()
      await tab(p, 'This thread').click()
      await expect.poll(() => rows(p)).toBe(1)
      const late = p.waitForResponse('**/client/services')
      gate.resolve()
      await (await late).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${size}-${theme}-services.png`, animations: 'disabled' })
      expect.soft(await panel(p).locator('.service-row').innerText()).toContain('current-api')
      expect(await tab(p, 'This thread').getAttribute('aria-selected')).toBe('true')
      expect(await draft.inputValue()).toBe('Review this draft later')
      expect(await draft.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])).toEqual([7, 11])
    } finally { gate.resolve(); await p.context().close() }
  })
}

test.skipIf(!behaviour)('a thread header has no Services button; Machines opens Services with This thread and All, remembered', async () => {
  const p = await open()
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat-title', { hasText: 'Fix footer' }).waitFor()
    expect(await p.locator('.chat-header [aria-label^="Services"]').count()).toBe(0)
    // Record actual slides even if the whole transition passes between two samples.
    // Opening the panel should place the line immediately, switching should slide it once.
    const slides = await p.evaluateHandle(() => {
      const targets: string[] = []
      document.addEventListener('transitionrun', e => {
        if (e.propertyName !== 'transform' || !(e.target instanceof Element) || !e.target.matches('.services-tabs .panel-tab-beam')) return
        targets.push(e.target.parentElement!.querySelector<HTMLElement>('[aria-selected=true]')!.innerText)
      })
      return targets
    })
    await openDashboardTab(p, 'Services')
    await panel(p).locator('.service-row').first().waitFor()
    expect(await panel(p).locator('.services-tabs').getByRole('tab').allInnerTexts()).toEqual(['This thread', 'All'])
    // All by default: every service on the machine.
    expect(await tab(p, 'All').getAttribute('aria-selected')).toBe('true')
    expect(await rows(p)).toBe(3)
    // This thread: its two. The line slides from All to it.
    const beam = panel(p).locator('.services-tabs .panel-tab-beam')
    const at = () => beam.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41)
    // Verify the line against the actual tab, independently of the service row count.
    const aligned = (name: 'All' | 'This thread') => tab(p, name).evaluate((button) => {
      const line = button.parentElement!.querySelector('.panel-tab-beam')!.getBoundingClientRect()
      const box = button.getBoundingClientRect()
      return [Math.abs(Math.round(line.x - box.x)), Math.abs(Math.round(line.width - box.width))]
    })
    await expect.poll(() => aligned('All')).toEqual([0, 0])
    expect(await slides.jsonValue()).toEqual([])
    const from = await at()
    expect(await beam.evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration))).toBeGreaterThan(0)
    await tab(p, 'This thread').click()
    await expect.poll(() => rows(p)).toBe(2)
    await expect.poll(at).toBeLessThan(from)
    // Once the slide is over, the line lies exactly under the chosen tab.
    await expect.poll(() => aligned('This thread')).toEqual([0, 0])
    expect(await slides.jsonValue()).toEqual(['This thread'])
    // Another thread, the drawer still open: its own services (none).
    await f.go(p, `#/c/${other}`)
    await p.locator('.chat-title', { hasText: 'Migrate the parser' }).waitFor()
    await expect.poll(() => rows(p)).toBe(0)
    expect(await tab(p, 'This thread').getAttribute('aria-selected')).toBe('true')
    // A page with no thread: no tabs, all of them.
    await f.go(p, NO_CHAT)
    await expect.poll(() => rows(p)).toBe(3)
    expect(await panel(p).locator('.services-tabs').getByRole('tab').count()).toBe(0)
    // Back in a thread: This thread again.
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await expect.poll(() => rows(p)).toBe(2)
    expect(await tab(p, 'This thread').getAttribute('aria-selected')).toBe('true')
    // Kept across a reload; arrow keys move between the tabs.
    await p.reload()
    await openDashboardTab(p, 'Services')
    await expect.poll(() => rows(p)).toBe(2)
    await expect.poll(() => aligned('This thread')).toEqual([0, 0])
    await tab(p, 'This thread').focus()
    await p.keyboard.press('ArrowRight')
    await expect.poll(() => rows(p)).toBe(3)
    expect(await tab(p, 'All').evaluate((el) => el === document.activeElement)).toBe(true)
    await expect.poll(() => aligned('All')).toEqual([0, 0])
  } finally {
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('phone: the same tabs in the drawer opened from the user panel', async () => {
  const p = await open('phone', { servicesTab: 'thread' })
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat-header .icon-button.menu').first().tap()
    await p.locator('.sidebar.open').waitFor()
    await openDashboardTab(p, 'Services', true)
    await panel(p).getByRole('tab', { name: 'This thread' }).waitFor()
    expect(await tab(p, 'This thread').getAttribute('aria-selected')).toBe('true')
    await expect.poll(() => rows(p)).toBe(2)
    await tab(p, 'All').tap()
    await expect.poll(() => rows(p)).toBe(3)
  } finally {
    await p.context().close()
  }
}, 90_000)

// The hub records which agent set a service up, by machine: the machine whose bot wrote the
// command, or whose session thread it ran in. A person's command elsewhere records nobody.
test.skipIf(!behaviour)('the hub records a service\'s agents; a machine\'s direct messages offer This agent when it owns one', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'svc-agents-')), 'systemctl.json')
  const u = (id: string) => ({ Id: id, Description: id, LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 41, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user', id), WorkingDirectory: '', UnitFileState: 'enabled', ActiveEnterTimestamp: new Date(Date.now() - 3_600_000).toISOString(), InactiveEnterTimestamp: '', ExecMainStartTimestamp: '', Triggers: '' })
  fs.writeFileSync(state, JSON.stringify({ units: [u('footer-preview.service'), u('site-preview.service'), u('backup.service')] }))
  process.env['FAKE_SYSTEMCTL_STATE'] = state
  process.env['VOCORUM_SYSTEMCTL'] = path.resolve(import.meta.dirname, 'fake-systemctl.mjs')
  const services = f.hub.sessions.services as unknown as { originsAt: number; poll: () => Promise<void>; list: () => Array<{ unit: string; agents: string[] }> }
  await f.demo.thread.send('Starting the preview: `systemctl --user start footer-preview`')
  // A hub-minted bot posts as the hub's own bot user: outside any session thread, its machine is
  // the one machine in that server.
  await f.demo.website.send('Restarted the site: `systemctl --user restart site-preview`')
  expect(f.hub.sessions.summaryOf(f.demo.website.id)).toBeUndefined()
  await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: f.owner, content: 'I ran `systemctl --user restart backup` myself' })
  services.originsAt = -Infinity
  await services.poll()
  const agents = (unit: string) => services.list().find((s) => s.unit === unit)?.agents
  expect(agents('footer-preview.service')).toEqual(['workstation'])
  expect(agents('site-preview.service')).toEqual(['workstation'])
  expect(agents('backup.service')).toEqual([])
  // A unit an agent started with no chat line: the machine says so itself, with its bot's token.
  const token = (f.demo.bot as unknown as { token: string }).token
  const say = (body: unknown, auth = `Bot ${token}`) => fetch(`${f.hub.localUrl}/hub/services/started-by`, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await say({ unit: 'backup' }, 'Bot nope')).status).toBe(401)
  expect((await say({ unit: '../etc/passwd' })).status).toBe(400)
  // Only a unit on the list: a name that is not there is refused, and nothing is kept for it.
  expect((await say({ unit: 'never-there' })).status).toBe(404)
  const owners = async () => (await f.hub.store.db.execute('SELECT unit, agent FROM service_owners ORDER BY agent')).rows.map((r) => `${r['unit']} ${r['agent']}`)
  expect(await owners()).toEqual([])
  // Answered at once: the call itself reads neither systemctl nor the messages.
  const polls = { n: 0 }
  const poll = services.poll.bind(services)
  services.poll = async () => { polls.n++; return poll() }
  const said = await say({ unit: 'backup' })
  expect(await said.json()).toEqual({ unit: 'backup.service', agent: 'workstation', machine: 'workstation' })
  expect(polls.n).toBe(0)
  services.poll = poll
  // The next look has it.
  await services.poll()
  expect(agents('backup.service')).toEqual(['workstation'])
  // An agent that runs on that machine names itself (a voice assistant); a name that is not one is refused.
  expect((await say({ unit: 'backup', agent: 'voice ops!' })).status).toBe(400)
  expect(await (await say({ unit: 'backup', agent: 'Voice' })).json()).toEqual({ unit: 'backup.service', agent: 'voice', machine: 'workstation' })
  await services.poll()
  expect(agents('backup.service')?.sort()).toEqual(['voice', 'workstation'])
  // Kept: the next look at the origins still has it.
  services.originsAt = -Infinity
  await services.poll()
  expect(agents('backup.service')?.sort()).toEqual(['voice', 'workstation'])
  expect(await owners()).toEqual(['backup.service voice', 'backup.service workstation'])
  // The unit leaves the list: its owners go with it, so no dead names are kept.
  fs.writeFileSync(state, JSON.stringify({ units: [u('footer-preview.service'), u('site-preview.service')] }))
  await services.poll()
  expect(await owners()).toEqual([])
  fs.writeFileSync(state, JSON.stringify({ units: [u('footer-preview.service'), u('site-preview.service'), u('backup.service')] }))
  // Back to a hand-made unit for what follows.
  await f.hub.store.db.execute('DELETE FROM service_owners')
  services.originsAt = -Infinity
  await services.poll()

  const p = await f.page('desktop')
  try {
    await f.go(p, NO_CHAT)
    const dm = await p.evaluate(async () => (await (await fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) })).json()) as { id: string })
    await f.go(p, `#/c/${dm.id}`)
    await openDashboardTab(p, 'Services')
    await panel(p).locator('.service-row').first().waitFor()
    expect(await panel(p).locator('.services-tabs').getByRole('tab').allInnerTexts()).toEqual(['This agent', 'All'])
    await tab(p, 'This agent').click()
    await expect.poll(() => panel(p).locator('.service-row').allInnerTexts()).toEqual([expect.stringContaining('footer-preview'), expect.stringContaining('site-preview')])
    // A page with no agent: no tabs, all of them.
    await f.go(p, NO_CHAT)
    await expect.poll(() => panel(p).locator('.services-tabs').getByRole('tab').count()).toBe(0)
    await expect.poll(() => rows(p)).toBe(3)
  } finally {
    await p.context().close()
  }
}, 90_000)
