// Settings, Setup and health on desktop and phone: the hub owner's checks as rows in plain words,
// grouped, what needs him first in each group; Check now runs them again; a failed read says so in
// one line with its Retry. The rows' wording is tests/setup-health.test.ts's.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { KEEP_OUTSIDE, rewriteState, shownTexts } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const HEALTH = {
  checked_at: Date.now(),
  rows: [
    { id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 18 ms.' },
    { id: 'service', group: 'hub', state: 'todo', title: 'After a restart', line: 'The hub does not come back by itself.' },
    { id: 'security-level', group: 'security', state: 'done', title: 'Security level', line: 'Level 4 of 4.' },
    { id: 'bots', group: 'machines', state: 'done', title: 'Machines', line: 'Connected: alpha, beta.' },
    { id: 'devices', group: 'security', state: 'todo', title: 'Your devices', line: 'No phone or other device is paired yet.', open: { section: 'devices', label: 'Add a device' } },
    { id: 'discord-import', group: 'discord', state: 'problem', title: 'Discord history', line: '2 channels with missing messages.' },
  ],
}

async function answer(p: Page, fail = { now: false }) {
  const asked: string[] = []
  await p.route('**/client/setup/health*', async (r) => {
    asked.push(new URL(r.request().url()).search)
    if (fail.now) await r.fulfill({ status: 500, json: { message: 'nope' } })
    else await r.fulfill({ json: HEALTH })
  })
  return asked
}

async function open(p: Page, size: 'desktop' | 'phone') {
  // A completed setup needs the live demo machine assigned to a visible channel.
  await rewriteState(p, s => ({ ...s, features: [...(s.features ?? []), 'project-registration'], general_agent: { channel_id: f.demo.website.id, machine: 'workstation' } }))
  await f.go(p, `#/c/${f.demo.website.id}`)
  if (size === 'desktop') {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
  } else {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: /^Setup and health$/ }).tap()
  }
  return p.locator(size === 'phone' ? '.settings-push.page .settings-content' : '.settings-content')
}

/** The page behind a row, on a page too narrow for all that can be done about it. */
const behind = (p: Page) => p.locator('.settings-behind > .behind')

test.skipIf(!behaviour)('phone: what needs him is first, a line each; what is fine is one row that opens to its list', async () => {
  const p = await f.page('phone')
  try {
    const fail = { now: false }, asked = await answer(p, fail), content = await open(p, 'phone'), over = behind(p)
    const checks = (at = content) => at.locator('[data-check]').evaluateAll((els) => els.map((el) => el.getAttribute('data-check')))
    await content.locator('[data-check]').first().waitFor()
    expect(await checks()).toEqual(['discord-import', 'devices', 'service', 'fine'])
    for (const row of await content.locator('[data-check]').all()) expect((await row.boundingBox())!.height).toBeLessThanOrEqual(64)
    await expect.poll(() => content.locator('.settings-item').first().innerText()).toMatch(/^3 things need you\nChecked /)
    await content.getByRole('button', { name: '4 fine' }).tap()
    await expect.poll(() => checks(over)).toEqual(['discord-bring', 'bots', 'security-level', 'hub'])
    expect(await shownTexts(over.locator('.settings-heading'))).toEqual(['Discord', 'Security', 'Hub'])
    await p.goBack()
    await over.waitFor({ state: 'detached' })
    expect(asked).toEqual([''])
    await content.getByRole('button', { name: 'Check now' }).tap()
    await expect.poll(() => asked).toEqual(['', '?fresh=1'])
    fail.now = true
    await content.getByRole('button', { name: 'Check now' }).tap()
    const error = content.locator('.not-loaded.line')
    await error.getByText("Couldn't check the hub.", { exact: true }).waitFor()
    expect(await p.locator('.error-pill').count()).toBe(0)
    expect(await checks()).toHaveLength(4)
    fail.now = false
    await error.getByRole('button', { name: 'Retry' }).tap()
    await expect.poll(() => error.count()).toBe(0)
    // A fix that is a page of the app's own opens it.
    await content.locator('[data-check="devices"]').tap()
    const made = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/client/devices/pair'))
    await over.getByRole('button', { name: 'Add a device' }).tap()
    // Not the list of his devices, but what adds one, and its code is made at once.
    await over.getByRole('heading', { name: 'Add a device', level: 1 }).waitFor()
    await made
    await over.getByRole('button', { name: 'Back' }).tap()
    await over.waitFor({ state: 'detached' })
    await expect.poll(() => shownTexts(p.locator('.settings-push.page h1'))).toEqual(['Devices'])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)("desktop: the owner's Setup and health lists the checks, grouped, what needs him first", async () => {
  const p = await f.page('desktop')
  try {
    const fail = { now: false }
    const asked = await answer(p, fail)
    const content = await open(p, 'desktop')
    await content.locator('.settings-health-row').first().waitFor()
    // Where the computer of the test cannot run Talk, its reason stands there too.
    await expect.poll(async () => (await shownTexts(content.locator('.settings-heading'))).filter((name) => name !== 'Talk')).toEqual(['Discord', 'Security', 'Hub', 'Not on yet'])
    const checks = () => content.locator('.settings-health-row').evaluateAll((els) => els.map((el) => el.getAttribute('data-check')))
    // Those that are fine are one line, until he wants them.
    expect(await checks()).toEqual(['discord-import', 'devices', 'service'])
    const rest = content.getByRole('button', { name: '4 fine', exact: true })
    expect((await rest.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await rest.click()
    await expect.poll(checks).toEqual(['discord-import', 'devices', 'service', 'discord-bring', 'bots', 'security-level', 'hub'])
    expect(await rest.getAttribute('aria-expanded')).toBe('true')
    await rest.click()
    await expect.poll(checks).toEqual(['discord-import', 'devices', 'service'])
    await expect.poll(() => content.locator('.settings-note').first().textContent()).toMatch(/^3 things need you\. Checked /)
    expect(asked).toEqual([''])
    await content.getByRole('button', { name: 'Check now' }).click()
    await expect.poll(() => asked).toEqual(['', '?fresh=1'])
    fail.now = true
    await content.getByRole('button', { name: 'Check now' }).click()
    // What is known stands, and says itself how old it is: one quiet line beside it.
    const error = content.locator('.not-loaded.line')
    await error.getByText("Couldn't check the hub.", { exact: true }).waitFor()
    expect(await p.locator('.error-pill').count()).toBe(0)
    expect(await content.locator('.settings-health-row').count()).toBeGreaterThan(0)
    fail.now = false
    await error.getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => error.count()).toBe(0)
    // A fix that is a page of the app's own opens it.
    const made = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/client/devices/pair'))
    await content.getByRole('button', { name: 'Add a device' }).click()
    await expect.poll(() => shownTexts(p.locator('.settings-title'))).toContain('Devices')
    await made
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: checks that never came are a quiet line with Retry, not the red pill`, async () => {
  const p = await f.page(size)
  try {
    const fail = { now: true }
    await answer(p, fail)
    const content = await open(p, size), line = content.locator('.not-loaded.line')
    await line.getByText("Couldn't check the hub.", { exact: true }).waitFor()
    expect(await p.locator('.error-pill').count()).toBe(0)
    fail.now = false
    await line.getByRole('button', { name: 'Retry' }).click()
    await content.locator('[data-check]').first().waitFor()
    expect(await line.count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('Check my servers goes to Discord and comes back to Setup and health; a failed read says so with Retry', async () => {
  const p = await f.page('desktop')
  try {
    const rows = [{ id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: 'Not compared yet.', run: { id: 'discord-servers-check', label: 'Check my servers' } }, ...HEALTH.rows]
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows } }))
    // Discord stands in by sending the browser straight back, as the hub's callback does.
    let result = 'ok'
    const asked: string[] = []
    await p.route('**/client/setup/discord-servers/check', (r) => {
      asked.push(r.request().method())
      return r.fulfill({ json: { url: `${f.origin}/settings/setup?discord_servers=${result}` } })
    })
    const content = await open(p, 'desktop')
    expect(await content.locator('[data-check]').first().getAttribute('data-check')).toBe('discord-servers')
    await Promise.all([p.waitForRequest((r) => r.url().includes('/settings/setup?discord_servers=ok')), content.getByRole('button', { name: 'Check my servers' }).click()])
    await expect.poll(() => new URL(p.url()).pathname + new URL(p.url()).search, { timeout: 15_000 }).toBe('/')
    const back = p.locator('.settings-content')
    await back.locator('.settings-health-row').first().waitFor({ timeout: 15_000 })
    await expect.poll(() => shownTexts(p.locator('.settings-title'))).toContain('Setup and health')
    expect(await back.getByRole('alert').count()).toBe(0)
    result = 'failed'
    await Promise.all([p.waitForRequest((r) => r.url().includes('/settings/setup?discord_servers=failed')), back.getByRole('button', { name: 'Check my servers' }).click()])
    const error = p.locator('.settings-content').getByRole('alert')
    await expect.poll(() => error.textContent(), { timeout: 15_000 }).toBe("Couldn't read your Discord servers.")
    expect(asked).toEqual(['POST', 'POST'])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('Bring over starts the import of that server and reads the rows again; a refusal says so with Retry', async () => {
  const p = await f.page('desktop')
  try {
    const server = { id: 'discord-server 140000000000000003', group: 'discord', state: 'todo', title: 'Family', line: 'Not in Vocorum. office-bot is in it.', run: { id: 'discord-server-import', label: 'Bring over', server: '140000000000000003' } }
    let reads = 0
    await p.route('**/client/setup/health?*', (r) => r.fallback())
    await p.route('**/client/setup/health', (r) => (reads++, r.fulfill({ json: { ...HEALTH, rows: [server, ...HEALTH.rows] } })))
    const sent: unknown[] = []
    let refuse = false
    await p.route('**/client/setup/health/import', (r) => (sent.push(r.request().postDataJSON()), refuse ? r.fulfill({ status: 409, json: { message: 'An import is already running' } }) : r.fulfill({ json: { started: '140000000000000003' } })))
    const content = await open(p, 'desktop')
    await content.getByRole('button', { name: 'Bring over' }).click()
    await expect.poll(() => reads).toBe(2)
    expect(sent).toEqual([{ server: '140000000000000003' }])
    refuse = true
    await content.getByRole('button', { name: 'Bring over' }).click()
    const error = content.getByRole('alert')
    await expect.poll(() => error.textContent()).toBe("Couldn't start bringing Family over.")
    refuse = false
    await p.locator('.error-pill').getByRole('button', { name: 'Retry' }).click()
    await expect.poll(() => sent.length).toBe(3)
    await expect.poll(() => error.count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a machine\'s projects row opens Add folders, or New project, there; the rows are read again after', async () => {
  const p = await f.page('desktop')
  try {
    const folders = { id: 'projects desk', group: 'machines', state: 'todo', title: 'Projects on desk', line: 'New projects go in /srv/work. 1 connected. 1 more folder there looks like a project.', run: { id: 'project-folders', label: 'Add folders', machine: 'desk' } }
    const create = { id: 'projects bench', group: 'machines', state: 'done', title: 'Projects on bench', line: 'New projects go in /srv/work. None connected yet.', run: { id: 'project-new', label: 'New project', machine: 'bench' } }
    let reads = 0
    await p.route('**/client/setup/health?*', (r) => r.fallback())
    await p.route('**/client/setup/health', (r) => (reads++, r.fulfill({ json: { ...HEALTH, rows: [folders, create, ...HEALTH.rows] } })))
    const list = { root: { path: '/srv/work', how: 'found' }, projects: [], candidates: [{ path: '/srv/old/tool', name: 'tool', kind: 'git', under_root: false }] }
    const fleet = ['desk', 'bench'].map(name => ({ name, registration_id: `registered-${name}`, online: true, features: ['projects'], running: 0, waiting: 0, failed: 0 }))
    await p.route('**/client/overview', r => r.fulfill({ json: { machines: fleet, sessions: [] } }))
    await p.route('**/client/machines/*/projects*', r => r.fulfill({ json: { ...list, registration_id: `registered-${new URL(r.request().url()).pathname.split('/')[3]}` } }))
    const content = await open(p, 'desktop')
    await content.locator('[data-check="projects desk"]').waitFor()
    if (process.env['PROJECT_SHOTS']) await content.locator('.settings-list').filter({ has: p.locator('[data-check="projects desk"]') }).screenshot({ path: `${process.env['PROJECT_SHOTS']}/health-projects.png` })
    await content.locator('[data-check="projects desk"]').getByRole('button', { name: 'Add folders' }).click()
    const existing = p.getByRole('dialog', { name: 'Add existing folders' })
    await existing.getByText('on Desk', { exact: true }).waitFor()
    await existing.locator('.project-folder', { hasText: 'tool' }).waitFor()
    const before = reads
    await existing.getByRole('button', { name: 'Done' }).click()
    await expect.poll(() => existing.count()).toBe(0)
    await expect.poll(() => reads).toBeGreaterThan(before)
    await content.getByRole('button', { name: / fine/ }).click()
    const start = content.locator('[data-check="projects bench"]').getByRole('button', { name: 'New project' })
    await start.waitFor()
    f.hub.events.send('MACHINES_UPDATE', [fleet[0], { ...fleet[1], online: false }], { hubOwner: true })
    await expect.poll(() => start.count(), { timeout: 2500 }).toBe(0)
    f.hub.events.send('MACHINES_UPDATE', fleet, { hubOwner: true })
    await start.click()
    await p.getByRole('dialog', { name: 'New project' }).getByText('on bench').waitFor()
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('phone: a hub from before the numbers says the projects of a computer in words, with no bar and nothing in its place', async () => {
  const p = await f.page('phone'), errors: string[] = []
  p.on('pageerror', (e) => errors.push(String(e)))
  try {
    const projects = { id: 'projects desk', group: 'machines', state: 'todo', title: 'Projects on desk', line: 'New projects go in /srv/work. 1 connected. 1 more folder there looks like a project.', root: { machine: 'desk', path: '/srv/work' } }
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [projects, ...HEALTH.rows] } }))
    const content = await open(p, 'phone'), over = behind(p), row = content.locator('[data-check="projects desk"]')
    expect((await row.innerText()).trim()).toBe('Projects on desk\nNew projects go in /srv/work.')
    await row.tap()
    await over.getByText('1 more folder there looks like a project.').waitFor()
    expect(await shownTexts(over.locator('.act'))).toEqual(['Change folder', 'Check now'])
    expect(await p.locator('.measure-bar').count()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('phone: a check has one button by the middle of its words, or the arrow to the page that has them all', async () => {
  const p = await f.page('phone')
  try {
    const row = { id: 'tailnet workshop', group: 'machines', state: 'todo', title: 'workshop', line: 'Not connected.', ignorable: true }
    const two = { ...row, id: 'tailnet desk', title: 'desk', open: { label: 'Open', section: 'devices' } }
    const long = { ...row, id: 'tailnet attic', title: 'attic', line: 'On your network, not connected to Vocorum. It was last seen there a week ago.' }
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [row, two, long, ...HEALTH.rows] } }))
    const content = await open(p, 'phone'), over = behind(p), at = (id: string) => content.locator(`[data-check="tailnet ${id}"]`)
    const box = async (id: string, of: string) => (await at(id).locator(of).first().boundingBox())!
    await at('workshop').waitFor()
    const [sign, words, button] = [await box('workshop', 'svg'), await box('workshop', '.settings-item-text'), await box('workshop', '.button')]
    expect(sign.x + sign.width).toBeLessThan(words.x)
    expect(button.x).toBeGreaterThanOrEqual(words.x + words.width)
    expect(Math.abs(button.y + button.height / 2 - (words.y + words.height / 2))).toBeLessThanOrEqual(1)
    expect(await at('desk').locator('.button').count()).toBe(0)
    expect(await at('attic').locator('.settings-item-note').innerText()).toBe('On your network, not connected to Vocorum.')
    for (const [id, can] of [['desk', ['Open', 'Ignore', 'Check now']], ['attic', ['Ignore', 'Check now']]] as const) {
      await at(id).tap()
      expect(await shownTexts(over.locator('.act'))).toEqual(can)
      if (id === 'attic') expect(await over.innerText()).toContain('It was last seen there a week ago.')
      await over.getByRole('button', { name: 'Back' }).tap()
      await over.waitFor({ state: 'detached' })
    }
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a computer that is no machine can be ignored; ignored rows are counted at the end and can come back', async () => {
  const p = await f.page('desktop')
  try {
    const ignored = new Set<string>()
    const peer = (name: string) => ({ id: `tailnet ${name}`, group: 'machines', state: 'todo', title: name, line: 'On your network, not connected to Vocorum.', ignorable: true })
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [peer('workshop'), peer('desk'), ...HEALTH.rows].map((row) => (ignored.has(row.id) ? { ...row, ignored: true } : row)) } }))
    await p.route('**/client/setup/health/ignore', (r) => {
      const { id, ignored: on } = r.request().postDataJSON() as { id: string; ignored: boolean }
      if (on) ignored.add(id)
      else ignored.delete(id)
      return r.fulfill({ json: { id, ignored: on } })
    })
    const content = await open(p, 'desktop')
    const machines = () => content.locator('.settings-health-row[data-check^="tailnet "]').evaluateAll((els) => els.map((el) => el.getAttribute('data-check')))
    await expect.poll(machines).toEqual(['tailnet workshop', 'tailnet desk'])
    await content.locator('[data-check="tailnet desk"]').getByRole('button', { name: 'Ignore' }).click()
    await expect.poll(machines).toEqual(['tailnet workshop'])
    // The count no longer holds it: the desk needs nothing from him now.
    await expect.poll(() => content.locator('.settings-note').first().textContent()).toMatch(/^4 things need you\./)
    await content.getByRole('button', { name: '4 fine, 1 ignored' }).click()
    await content.locator('[data-check="tailnet desk"]').getByRole('button', { name: 'Show again' }).click()
    await expect.poll(machines).toEqual(['tailnet workshop', 'tailnet desk'])
    await content.getByRole('button', { name: '4 fine', exact: true }).waitFor()
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('in the app, a sign-in that comes back with nothing says so after the hub had time; one that read the list, even late, does not', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await p.clock.install()
    await p.addInitScript(KEEP_OUTSIDE)
    let read: string | null = null
    const rows = [{ id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: 'Not compared yet.', run: { id: 'discord-servers-check', label: 'Check my servers' } }, ...HEALTH.rows]
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, servers_checked_at: read, rows } }))
    await p.route('**/client/setup/discord-servers/check', (r) => r.fulfill({ json: { url: 'https://discord.example/oauth2/authorize?state=x' } }))
    const content = await open(p, 'desktop')
    const opened = () => p.evaluate(() => (window as unknown as { opened: string[] }).opened.length)
    const back = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    const error = content.getByRole('alert')
    const settle = async () => { for (let i = 0; i < 5; i++) await p.clock.runFor(50) }
    await content.getByRole('button', { name: 'Check my servers' }).click()
    await expect.poll(opened).toBe(1)
    // Back while the hub still reads his list (seconds): nothing said yet; the read lands, nothing said.
    await back()
    await settle()
    await p.clock.runFor(2_000)
    await settle()
    expect(await error.count()).toBe(0)
    read = '2026-12-20T14:00:00Z'
    await p.clock.runFor(15_000)
    await settle()
    expect(await error.count()).toBe(0)
    // Nothing came back at all: said once the hub has had its time, with Retry (the sign-in again).
    await content.getByRole('button', { name: 'Check my servers' }).click()
    await expect.poll(opened).toBe(2)
    await back()
    await settle()
    await p.clock.runFor(3_100)
    await settle()
    expect(await error.count()).toBe(0)
    await p.clock.runFor(10_100)
    await settle()
    await expect.poll(() => error.textContent()).toBe("Discord didn't come back. Try from a browser that trusts your hub.")
    await p.locator('.error-pill').getByRole('button', { name: 'Retry' }).click()
    await expect.poll(opened).toBe(3)
  } finally {
    await p.context().close()
  }
}, 90_000)

test.skipIf(!behaviour)('a server list from an account not known to be his asks whether it is; yes keeps it as his', async () => {
  const p = await f.page('desktop')
  try {
    let sure = false
    const confirmed: string[] = []
    const ask = { id: 'discord-servers', group: 'discord', state: 'todo', title: 'Your Discord servers', line: 'Your server list was read from the Discord account someone. Is that you?', run: { id: 'discord-account-confirm', label: "Yes, that's me", account: '140000000000000066' }, alt: { id: 'discord-servers-check', label: 'Check with mine' } }
    const done = { id: 'discord-servers', group: 'discord', state: 'done', title: 'Your Discord servers', line: 'Your server is in Vocorum.', run: { id: 'discord-servers-check', label: 'Check again' } }
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [sure ? done : ask, ...HEALTH.rows] } }))
    await p.route('**/client/setup/health/confirm-account', (r) => {
      confirmed.push((r.request().postDataJSON() as { account: string }).account)
      sure = true
      return r.fulfill({ json: { account: '140000000000000066' } })
    })
    const content = await open(p, 'desktop')
    const row = content.locator('[data-check="discord-servers"]')
    await expect.poll(() => row.getByRole('button').allTextContents()).toEqual(['Check with mine', "Yes, that's me"])
    await row.getByRole('button', { name: "Yes, that's me" }).click()
    await expect.poll(() => confirmed).toEqual(['140000000000000066'])
    await expect.poll(() => row.textContent()).toContain('Your server is in Vocorum.')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a press cures its line, which stays with its tick; with nothing left the page is one line', async () => {
  const p = await f.page('desktop')
  try {
    const row = { id: 'alerts p1', group: 'hub', state: 'todo', title: 'Alerts on Sam’s phone', line: 'None was sent yet. Try one.', run: { id: 'cure', label: 'Send a test' } }
    const fine = HEALTH.rows.filter((r) => r.state === 'done')
    let cured = false, refuse = true
    const asked: unknown[] = []
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [...fine, cured ? { ...row, state: 'done', line: 'The last one arrived just now.', run: undefined } : row] } }))
    await p.route('**/client/setup/health/cure', (r) => {
      asked.push(r.request().postDataJSON())
      if (refuse) return r.fulfill({ status: 502, json: { message: 'The test did not get through' } })
      cured = true
      return r.fulfill({ status: 204 })
    })
    const content = await open(p, 'desktop'), line = content.locator('[data-check="alerts p1"]')
    await line.getByRole('button', { name: 'Send a test' }).click()
    await expect.poll(() => content.getByRole('alert').textContent()).toContain('The test did not get through')
    refuse = false
    await line.getByRole('button', { name: 'Send a test' }).click()
    await expect.poll(() => line.textContent()).toContain('The last one arrived just now.')
    expect(await line.getByRole('button').count()).toBe(0)
    expect(asked).toEqual([{ id: 'alerts p1' }, { id: 'alerts p1' }])
    await expect.poll(() => content.locator('.settings-note').first().textContent()).toMatch(/^All set\./)
    // Looked at again, nothing is left to do.
    await p.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
    await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
    await content.getByRole('button', { name: '5 fine', exact: true }).waitFor()
    expect(await content.locator('.settings-health-row').count()).toBe(0)
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`${size}: opened again after a restart, it shows what it found last, and when, until the hub has looked`, async () => {
  const p = await f.page(size)
  try {
    let found = { ...HEALTH, checked_at: Date.now() - 3 * 3_600_000 }, letGo = () => {}
    let held: Promise<void> | null = null
    await p.route('**/client/setup/health*', async (r) => { await held; await r.fulfill({ json: found }).catch(() => {}) })
    const first = await open(p, size)
    await first.locator('[data-check]').first().waitFor()
    held = new Promise((done) => { letGo = done })
    found = { checked_at: Date.now(), rows: HEALTH.rows.map((r) => (r.id === 'service' ? { ...r, state: 'done', line: 'All of it comes back by itself.' } : r)) }
    await p.reload()
    const content = await open(p, size), row = content.locator('[data-check="service"]')
    const said = async () => size === 'phone' ? `${(await content.locator('.settings-item-text').first().innerText()).trim().replace('\n', '. ')}.` : content.locator('.settings-note').first().textContent()
    await row.getByText('The hub does not come back by itself.').waitFor()
    expect(await said()).toBe('3 things need you. Checked 3 h ago.')
    expect(await content.locator('[aria-label="Checking setup and health"]').count()).toBe(0)
    const at = (await row.boundingBox())!.y
    letGo()
    await row.getByText('All of it comes back by itself.').waitFor()
    expect(await said()).toBe('2 things need you. Checked just now.')
    expect(Math.abs((await row.boundingBox())!.y - at)).toBeLessThanOrEqual(1)
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a press whose answer was lost asks for the same again, not for the opposite', async () => {
  const p = await f.page('desktop')
  try {
    const row = { id: 'awake', group: 'hub', state: 'done', title: 'Keep this Mac awake', line: 'It stays awake while plugged in, lid open.', run: { id: 'cure', label: 'Turn off', of: 'awake off' } }
    const asked: unknown[] = []
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [row] } }))
    await p.route('**/client/setup/health/cure', (r) => { asked.push(r.request().postDataJSON()); return asked.length < 2 ? r.abort() : r.fulfill({ status: 204 }) })
    const content = await open(p, 'desktop')
    await content.getByRole('button', { name: / fine/ }).click()
    await content.locator('[data-check="awake"]').getByRole('button', { name: 'Turn off' }).click()
    await content.getByRole('alert').waitFor()
    // The page still has the line as it was.
    await content.locator('[data-check="awake"]').getByRole('button', { name: 'Turn off' }).click()
    await expect.poll(() => asked).toEqual([{ id: 'awake off' }, { id: 'awake off' }])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a press that goes on at a page outside opens it, on a phone too', async () => {
  const p = await f.page('phone')
  try {
    const row = { id: 'tailscale-ends', group: 'hub', state: 'todo', title: 'Tailscale', line: 'Sign in again as sam@example.com by 12 January, or your devices lose this hub.', run: { id: 'cure', label: 'Sign in to Tailscale' } }
    await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { ...HEALTH, rows: [row] } }))
    await p.route('**/client/setup/health/cure', (r) => r.fulfill({ json: { opens: 'https://login.example.com/a/1' } }))
    await p.context().route('https://login.example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: 'Sign in' }))
    // As the notification about it opens it.
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.evaluate(() => { location.hash = '#/settings/health' })
    const came = p.context().waitForEvent('page')
    await p.locator('.settings-layer [data-check="tailscale-ends"]').click()
    await p.locator('.settings-layer').getByRole('button', { name: 'Sign in to Tailscale' }).last().click()
    await (await came).waitForURL('https://login.example.com/a/1')
  } finally { await p.context().close() }
}, 60_000)

// The page as it reads on a hub long in use, both themes, both sizes.
const HIS = { checked_at: Date.now(), rows: [
  { id: 'answers', group: 'machines', state: 'todo', title: 'Agents in your servers', line: 'No agent answers in Club.' },
  { id: 'plain laptop', group: 'machines', state: 'todo', title: 'Agent on Laptop', line: 'Its Kimaki is not Vocorum’s, so Queue and Send are missing.', ignorable: true },
  { id: 'alerts p1', group: 'hub', state: 'problem', title: 'Alerts on Sam’s phone', line: 'The last one did not get through.', run: { id: 'cure', label: 'Send a test' } },
  { id: 'alerts p2', group: 'hub', state: 'todo', title: 'Alerts on Tablet', line: 'It gets none. Open Vocorum there and turn them on.', ignorable: true },
  { id: 'backup', group: 'hub', state: 'todo', title: 'Backup', line: 'It is off. A broken disk would take everything.', open: { section: 'backup', label: 'Turn on' } },
  { id: 'comes-back', group: 'hub', state: 'todo', title: 'After a restart', line: 'It comes back only once somebody logs in there.', run: { id: 'cure', label: 'Start by itself' } },
  { id: 'bots', group: 'machines', state: 'done', title: 'Machines', line: 'Connected: alpha, beta, gamma, talk.' },
  { id: 'security-level', group: 'security', state: 'done', title: 'Security level', line: "Level 4 of 4, paired devices that are also on your Tailscale account (or a friend's)." },
  { id: 'devices', group: 'security', state: 'done', title: 'Your devices', line: '3 paired.' },
  { id: 'agent-access', group: 'security', state: 'done', title: 'Who can drive agents', line: 'Only you can drive agents.' },
  { id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 20 ms.' },
  { id: 'https', group: 'hub', state: 'done', title: 'Secure connection', line: 'Devices reach the hub over HTTPS.' },
] }
for (const size of ['desktop', 'phone'] as const)
  for (const theme of ['vocorum', 'dark'] as const)
    for (const fine of [false, true]) test.skipIf(!stills)(`stills: Setup and health, ${size}, ${theme} theme${fine ? ', nothing to do' : ''}`, async () => {
      const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
      try {
        await p.route('**/client/setup/health*', (r) => r.fulfill({ json: fine ? { ...HIS, rows: HIS.rows.map((row) => ({ ...row, state: 'done' })) } : HIS }))
        const content = await open(p, size)
        await content.getByRole('button', { name: / fine/ }).waitFor()
        await still(p, `setup-health-${fine ? 'fine-' : ''}${size}-${theme}`)
      } finally {
        await p.context().close()
      }
    }, 60_000)
