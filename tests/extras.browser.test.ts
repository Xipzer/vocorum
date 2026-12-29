// "Everything it can do": among the first steps and in Setup and health, each thing on or one press with its size, and
// one press for all of it (web/src/Extras.tsx). What the hub counts is tested in extras.test.ts; its answers are made up here.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import type { Extra } from '../src/extras.ts'
import { behaviour, engine, ready, startFold, still, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
let home: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.hub.telemetry.set(true)
  const { paths, config } = f.hub.options
  home = (await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, name: 'general', type: 0 } })).id
  initHub(paths, { generalAgent: { channelId: home, machine: 'workstation' } })
  // Its head alone is steps-fold.browser.test.ts's.
  await f.hub.store.setOpenList(config.ownerUserId, 'extras', true)
  await f.hub.reload()
}, 120_000)
afterAll(() => f?.stop())

const talk: Extra = { id: 'talk', state: 'off', line: 'Speak to a thread, and hear its answers', gb: 3.7 }
const notes: Extra = { id: 'voice-notes', state: 'off', line: 'Written out on the hub’s computer', gb: 0.8 }
const usage: Extra = { id: 'usage', state: 'on', line: 'What is left of Claude and ChatGPT' }
const backup: Extra = { id: 'backup', state: 'on', line: 'Every night, the first one tonight' }
const updates: Extra = { id: 'updates', state: 'off', line: 'By themselves, while no agent works' }
const NEW = [talk, notes, usage, backup, updates]
const on = (row: Extra): Extra => ({ id: row.id, state: 'on', line: row.line })

type Size = 'desktop' | 'phone'
async function page(size: Size, first: Extra[], alerts = false) {
  const p = await f.page(size)
  await rewriteState(p, (state) => ({ ...state, first_steps: true, notifications: { ...state.notifications!, push_subscribed: alerts } }))
  const given = { rows: first, pressed: [] as string[][] }
  await p.route('**/client/setup/extras', (r) => {
    if (r.request().method() === 'POST') {
      const { ids } = r.request().postDataJSON() as { ids: string[] }
      given.pressed.push(ids)
      given.rows = given.rows.map((row) => (!ids.includes(row.id) ? row : row.gb ? { id: row.id, state: 'loading', line: 'Getting it ready, 12%', percent: 12 } : on(row)))
    }
    return r.fulfill({ json: given.rows })
  })
  const option = (id: string, download_gb: number) => ({ id, recommended: id === 'best', off: null as string | null, download_gb, memory_gb: 3 })
  const setup: { state: string; strength: string | null; percent?: number; options: ReturnType<typeof option>[] } = { state: 'none', strength: null, options: [option('best', 3.7), option('light', 1.1)] }, chosen: unknown[] = []
  await p.route('**/client/talk/setup', (r) => {
    if (r.request().method() === 'PUT') {
      chosen.push(r.request().postDataJSON())
      Object.assign(setup, { state: 'loading', strength: 'best', percent: 12 })
    }
    return r.fulfill({ json: setup })
  })
  await f.go(p, `#/c/${home}`)
  return { p, given, setup, chosen, card: p.locator('.welcome-extras'), row: (id: string) => p.locator(`.extra-row[data-extra="${id}"]`).last() }
}
test.skipIf(!ready)('what only reads recordings is taken back alone', async () => {
  const { p, row } = await page('desktop', [talk, { ...notes, state: 'loading', line: 'Getting it ready, 12%', gb: undefined, percent: 12, sound: true }, usage], true)
  const asked: unknown[] = []
  await p.route('**/client/voice-notes/setup', (r) => { if (r.request().method() === 'PUT') asked.push(r.request().postDataJSON()); return r.fulfill({ json: { state: 'on', off: null, download_gb: 0 } }) })
  await row('voice-notes').getByRole('button', { name: 'Voice notes: Cancel' }).click()
  await expect.poll(() => asked).toEqual([{ on: false, sound: true }])
  await p.context().close()
})

async function health(p: Page, size: Size) {
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    return p.locator('.settings-phone-row', { hasText: /^Setup and health$/ }).tap()
  }
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  await p.locator('.settings-nav-item', { hasText: /^Setup and health$/ }).click()
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`one press for all of it, asked once with its size; then one line: ${size}`, async () => {
  const { p, given, card, row } = await page(size, NEW, true)
  await card.waitFor()
  await still(p, `extras-${size}`)
  // The browser of a phone has nothing to get.
  expect(await p.locator('.welcome-step', { hasText: 'Get the Vocorum app' }).count()).toBe(size === 'phone' ? 0 : 1)
  expect(await card.locator('.extra-row b').allInnerTexts()).toEqual(['Talk', 'Voice notes', 'Alerts', 'Usage', 'Backup', 'Updates'])
  expect(await card.locator('.extras-head [role=status]').innerText()).toBe('3 of 6 not on yet · 4.5 GB')
  await card.getByRole('button', { name: 'Turn on all' }).click()
  const ask = p.getByRole('dialog', { name: 'Turn on all' })
  await ask.getByText("4.5 GB go to the hub's computer.").waitFor()
  // Talk brings programs of others.
  expect(await ask.getByRole('link', { name: 'licences of its makers' }).getAttribute('href')).toMatch(/docs\/talk\.md#whose-work/)
  await still(p, `extras-asked-${size}`)
  expect(given.pressed).toEqual([])
  await ask.getByRole('button', { name: 'Download' }).click()
  await ask.waitFor({ state: 'detached' })
  expect(given.pressed).toEqual([['talk', 'voice-notes', 'updates']])
  await expect.poll(() => row('talk').innerText()).toContain('12%')
  await still(p, `extras-loading-${size}`)
  // No internet, or no room: the row says why it waits, and there is nothing to press.
  given.rows = [{ id: 'talk', state: 'waiting', line: 'Waits for the internet, then goes on', percent: 40 }, ...given.rows.slice(1)]
  await expect.poll(() => row('talk').innerText(), { timeout: 6000 }).toContain('Waits for the internet')
  expect((await row('talk').getByRole('button').allInnerTexts()).map((s) => s.trim())).toEqual(['Cancel'])
  await still(p, `extras-waiting-${size}`)
  // Broken off with the computer: the hub goes on by itself, and the row follows without a press.
  if (size === 'desktop') {
    given.rows = [{ id: 'talk', state: 'failed', line: 'It was broken off. Try again: it goes on where it stopped.' }, ...NEW.slice(1).map(on)]
    await row('talk').getByRole('button', { name: 'Talk: Turn on' }).waitFor({ timeout: 20_000 })
    given.rows = [{ id: 'talk', state: 'loading', line: 'Getting it ready, 41%', percent: 41 }, ...NEW.slice(1).map(on)]
    await expect.poll(() => row('talk').innerText(), { timeout: 20_000 }).toContain('41%')
  }
  // What he turned on is seen here until he goes.
  given.rows = NEW.map(on)
  await expect.poll(() => card.locator('.extras-head [role=status]').innerText(), { timeout: 6000 }).toBe('All on')
  await p.reload()
  const line = p.locator('.welcome-all-on')
  await line.waitFor()
  expect((await line.innerText()).trim()).toBe('Everything is on')
  expect(await card.count()).toBe(0)
  await still(p, `extras-all-on-${size}`)
  await p.context().close()
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`Setup and health lists what is not on, and nothing twice: ${size}`, async () => {
  const { p, given, chosen } = await page(size, NEW, true)
  await health(p, size)
  // A phone has them behind one row.
  const over = p.locator('.settings-behind > .behind'), group = size === 'phone' ? over : p.locator('.settings-group', { has: p.getByRole('heading', { name: 'Not on yet' }) })
  if (size === 'phone') await p.getByRole('button', { name: 'Not on yet' }).tap()
  await group.waitFor()
  if (size === 'desktop') await p.locator('.settings-health-row').last().waitFor()
  const turnOn = (name: string) => group.getByRole('button', { name: `${name}: Turn on`, exact: true })
  expect(await group.locator('.settings-item, .extra-row').getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))).toEqual(['Talk', 'Voice notes', 'Updates'].map((name) => `${name}: Turn on`))
  expect(await p.getByRole('radiogroup', { name: 'Talk', exact: true }).count()).toBe(0)
  await still(p, `extras-health-${size}`)
  // One alone: no question where nothing is downloaded, and it keeps its place.
  await turnOn('Updates').click()
  await expect.poll(() => given.pressed).toEqual([['updates']])
  await group.getByText('On', { exact: true }).waitFor({ state: 'attached' })
  // Talk is one press too: which of its strengths it is, the hub's computer decides.
  await turnOn('Talk').click()
  const ask = p.getByRole('dialog', { name: 'Talk' })
  await ask.getByText("Speak to a thread, and hear its answers. 3.7 GB go to the hub's computer.").waitFor()
  expect(await ask.getByRole('radio').count()).toBe(0)
  await still(p, `extras-talk-asked-${size}`)
  await ask.getByRole('button', { name: 'Download' }).click()
  await ask.waitFor({ state: 'detached' })
  expect(chosen).toEqual([{ strength: 'best' }])
  await p.context().close()
}, 90_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`what is being fetched has the bar of every download, and what waits says why: ${size}`, async () => {
  const { p } = await page(size, [{ id: 'talk', state: 'loading', line: 'Getting it ready, 12%', percent: 12 }, { id: 'voice-notes', state: 'waiting', line: 'Waits for the internet, then goes on', percent: 40 }, usage, backup, updates], true)
  await health(p, size)
  if (size === 'phone') await p.getByRole('button', { name: 'Not on yet' }).tap()
  const its = (name: string) => p.locator('.settings-item, .extra-row').filter({ has: p.getByRole('button', { name: `${name}: Cancel` }) }).last()
  // The colours of a measure say how full something is.
  expect(await its('Talk').locator('[data-measure]').count()).toBe(0)
  await its('Talk').locator('.connect-progress').waitFor({ timeout: 5000 })
  expect((await its('Voice notes').getByText('Waits for the internet, then goes on').boundingBox({ timeout: 5000 }))!.width).toBeGreaterThan(100)
  await p.context().close()
}, 60_000)

// Playwright's WebKit on Linux has no push, so there is no row.
test.skipIf(!behaviour || engine === 'webkit')('alerts the system refuses: its row says so, the others go on; turned off by himself they are not offered', async () => {
  const { p, given, card, row } = await page('desktop', [on(talk), on(notes), usage, backup, updates])
  await p.evaluate(() => { Notification.requestPermission = async () => 'denied' })
  await card.getByRole('button', { name: 'Turn on all' }).click()
  await expect.poll(() => row('alerts').innerText()).toContain('Blocked')
  expect(given.pressed).toEqual([['updates']])
  expect(await card.locator('.feedback, .form-error').count()).toBe(0)
  await still(p, 'extras-alerts-refused')
  // Allowed, and the browser has no service for them: not in its own words.
  await p.evaluate(() => {
    Notification.requestPermission = async () => 'granted'
    // The app's worker is not there in these tests, and alerts wait for it.
    const pushManager = { getSubscription: async () => null, subscribe: async () => { throw new DOMException('Registration failed - push service not available', 'AbortError') } }
    Object.defineProperty(navigator.serviceWorker, 'ready', { value: Promise.resolve({ pushManager }) })
  })
  await row('alerts').getByRole('button').click()
  await expect.poll(() => row('alerts').innerText()).toContain('This browser could not set up alerts. Try again, or use another browser.')
  // The hub's own check of this device says the same: it stands in Setup and health once, beside other devices'.
  const device = await p.evaluate(() => fetch('/client/state').then((r) => r.json()).then((s) => s.device.id as string))
  const alerts = (id: string, title: string) => ({ id: `alerts ${id}`, group: 'hub', state: 'todo', title, line: 'It gets none.', ignorable: true })
  await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [alerts(device, 'Alerts on this one'), alerts('p2', 'Alerts on Tablet')] } }))
  await health(p, 'desktop')
  await p.locator('.settings-health-row', { hasText: 'Alerts on Tablet' }).waitFor()
  await row('alerts').waitFor()
  expect(await p.getByText('Alerts on this one').count()).toBe(0)
  await p.keyboard.press('Escape')
  await p.evaluate(() => localStorage.setItem('alertsOff', 'on'))
  await p.reload()
  await p.locator('.welcome-all-on').waitFor()
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`a thread has its headphones before Talk is on, and they turn it on: ${size}`, async () => {
  const { p, setup, chosen } = await page(size, NEW, true)
  let there = false
  await rewriteState(p, (state) => ({ ...state, ...(there && { talk: '140000000000000098' }) }))
  await f.go(p, `#/c/${f.demo.thread.id}`)
  const talks = p.locator('.talk-button')
  await talks.waitFor()
  await still(p, `talk-offered-${size}`)
  await talks.click()
  const ask = p.getByRole('dialog', { name: 'Talk' })
  // Refused: the question stands and says why.
  await p.route('**/client/talk/setup', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 409, json: { message: 'No room for it.' } }) : r.fallback()), { times: 1 })
  await ask.getByRole('button', { name: 'Download' }).click()
  await ask.getByText('No room for it.').waitFor()
  await ask.getByRole('button', { name: 'Download' }).click()
  await ask.waitFor({ state: 'detached' })
  await expect.poll(() => talks.getAttribute('title')).toBe('Getting it ready, 12%. You can go on meanwhile.')
  expect(chosen).toEqual([{ strength: 'best' }])
  await still(p, `talk-coming-${size}`)
  await talks.click()
  await p.getByRole('dialog', { name: 'Talk' }).getByText('12%').waitFor()
  await still(p, `talk-coming-pressed-${size}`)
  await p.keyboard.press('Escape')
  // It is still the headphones, with how far it is around them; once it is there it says so, once.
  expect(await talks.locator('svg').count()).toBe(2)
  Object.assign(setup, { state: 'on', percent: undefined })
  there = true
  await p.getByRole('button', { name: /^Talk to / }).waitFor({ timeout: 15_000 })
  await p.locator('.copy-notice', { hasText: 'Talk is ready' }).waitFor()
  await still(p, `talk-ready-${size}`)
  there = false
  await p.reload()
  await talks.waitFor()
  expect(await p.getByText('Talk is ready').count()).toBe(0)
  // Where it cannot run, and where he turned it off himself, nothing is offered.
  for (const not of [{ unwanted: true }, { options: setup.options.map((o) => ({ ...o, off: 'Talk needs more memory.' })) }]) {
    Object.assign(setup, { state: 'none', strength: null, percent: undefined }, not)
    await p.reload()
    await p.locator('.chat-actions').first().waitFor()
    await p.waitForTimeout(600)
    expect(await talks.count()).toBe(0)
    delete (setup as { unwanted?: boolean }).unwanted
  }
  await p.context().close()
}, 90_000)

test.skipIf(!ready)('what is not on yet stays at the start of Home for the first two weeks, also once a second device has signed in', async () => {
  const { p, given, card } = await page('desktop', NEW, true)
  let days = true
  await rewriteState(p, (state) => ({ ...state, first_steps: false, first_days: days, notifications: { ...state.notifications!, push_subscribed: true } }))
  await p.reload()
  await card.waitFor()
  expect(await p.locator('.welcome-step').count()).toBe(1)
  await still(p, 'extras-days')
  given.rows = NEW.map(on)
  // The page shows first what it heard last.
  await p.reload()
  await expect.poll(() => card.locator('.extras-head [role=status]').innerText()).toBe('All on')
  await p.reload()
  await p.locator('.channel-start').waitFor()
  await p.waitForTimeout(600)
  expect(await p.locator('.start-steps .welcome-step').count()).toBe(0)
  given.rows = NEW
  days = false
  await p.reload()
  await p.locator('.channel-start').waitFor()
  await p.waitForTimeout(600)
  expect(await card.count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`a computer too weak for Talk says so in Talk's row, with nothing to press, and it does not count: ${size}`, async () => {
  const weak: Extra = { id: 'talk', state: 'waiting', line: 'Not on this computer: its processor is too old. A newer one can.', never: true }
  const { p, given, card, row } = await page(size, [weak, notes, usage, backup, updates], true)
  await row('talk').getByText('Not on this computer').waitFor()
  await still(p, `extras-weak-${size}`)
  expect(await row('talk').getByRole('button').count()).toBe(0)
  expect(await card.locator('.extras-head [role=status]').innerText()).toBe('2 of 5 not on yet · 0.8 GB')
  given.rows = [weak, on(notes), usage, backup, on(updates)]
  await p.reload()
  await expect.poll(() => card.locator('.extras-head [role=status]').innerText()).toBe('All on')
  await p.reload()
  await p.locator('.welcome-all-on').waitFor()
  await p.context().close()
}, 60_000)
