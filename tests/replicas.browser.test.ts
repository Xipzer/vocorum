// A live copy of the hub on another machine is one line on that machine's card (Replicas.tsx), never a tab: its age and last test
// restore while it works, and red with Ask agent and a count on the Machines button once it needs him.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const DAY = 86_400_000
const copy = (age: number | null, more: object = {}) => ({ cutAt: age === null ? null : Date.now() - age * 1000, ageSeconds: age, level: 'green', verify: null, ...more })
const passed = (daysAgo = 1) => ({ ok: true, at: Date.now() - daysAgo * DAY, seconds: 27 })
const service = (threads: string[]) => [{ unit: 'hub-copy@laptop.service', kind: 'service', status: 'running', sub: 'running', description: 'Copies the hub', threads, since: new Date().toISOString(), restarts: 0, enabled: true, transient: false }]

async function machines(p: Page, replicas: () => object | undefined, laptop = true) {
  await p.route('**/client/overview', (r) => r.fulfill({ json: { machines: [{ name: 'Studio', online: true, running: 2, waiting: 0, failed: 0 }, { name: 'Laptop', online: laptop, running: 0, waiting: 0, failed: 0 }], sessions: [] } }))
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: service([f.demo.thread.id]), replicas: replicas() } }))
}
const line = (p: Page, name: string) => p.locator('.machines-panel .db-machine', { hasText: name }).locator('.db-copy')
/** Without the line end one engine puts after a last block. */
const words = async (p: Page, name: string) => (await line(p, name).innerText()).trim()
const button = (p: Page) => p.locator('.machines-button')
const changed = (replicas?: object) => f.hub.events.send('SERVICES_CHANGED', { changed: [], removed: [], replicas }, { hubOwner: true })

test.skipIf(!behaviour)('one line on the machine that holds it; old or unproven it counts on Machines, and clears itself', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await machines(p, () => ({ laptop: copy(4, { verify: passed() }) }))
    await f.go(p, NO_CHAT)
    await button(p).click()
    expect((await p.locator('.machines-panel [role=tab]').allInnerTexts()).map((t) => t.trim())).toEqual(['Stats', 'Services', 'Logs', 'Usage'])
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy \d+ seconds? old, test restore passed yesterday$/)
    expect(await line(p, 'Studio').count()).toBe(0)
    expect(await button(p).getAttribute('aria-label')).toBe('Machines: 1 healthy service')
    // An hour is not old; a second more is.
    changed({ laptop: copy(3500, { verify: passed() }) })
    await expect.poll(() => words(p, 'Laptop')).toContain('58 minutes old')
    expect(await button(p).locator('.count-badge').count()).toBe(0)
    changed({ laptop: copy(9 * 86_400 + 60, { verify: passed(9), stopped: { why: 'limit', bytes: 11_500_000_000 } }) })
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy has stopped, over its 11\.5 GB limit, last copy 9 days old\s+Ask agent$/)
    expect(await button(p).getAttribute('aria-label')).toBe('Machines: 1 healthy service, a live copy needs you')
    expect(await button(p).locator('.count-badge').innerText()).toBe('1')
    expect((await p.locator('.machines-panel .dashboard-tabs [role=tab]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['Stats 1', 'Services', 'Logs', 'Usage'])
    // Switched off on purpose is no fault; a disk without room is one only once the copy is old.
    changed({ laptop: copy(9 * 86_400 + 60, { verify: passed(9), stopped: { why: 'off' } }) })
    await expect.poll(() => words(p, 'Laptop')).toBe('Live copy switched off, last copy 9 days old')
    await expect.poll(() => button(p).locator('.count-badge').count()).toBe(0)
    changed({ laptop: copy(1500, { verify: passed(), stopped: { why: 'disk' } }) })
    await expect.poll(() => words(p, 'Laptop')).toBe('Live copy 25 minutes old, waiting: the disk there is full')
    changed({ laptop: copy(7300, { verify: passed(), stopped: { why: 'disk' } }) })
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy is 2 hours old\. The disk there is full\.\s+Ask agent$/)
    changed({ laptop: copy(1500, { verify: passed(), stopped: { why: 'failed' } }) })
    await expect.poll(() => words(p, 'Laptop')).toBe('Live copy 25 minutes old, waiting: the last try failed')
    changed({ laptop: copy(7300, { verify: passed(), stopped: { why: 'away' } }) })
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy is 2 hours old\. It does not answer\.\s+Ask agent$/)
    changed({ laptop: copy(3, { verify: { ok: false, at: Date.now(), seconds: 8 } }) })
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy failed its test restore\. It is \d+ seconds? old\./)
    changed({ laptop: copy(null) })
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy has not arrived yet\./)
    // One on a machine that is not in the list is still said.
    changed({ laptop: copy(2, { verify: { ok: true, at: Date.now() + 1000, seconds: 8 } }), attic: copy(2 * 86_400) })
    await expect.poll(() => p.locator('.machines-panel .db-panel > .db-copy').innerText()).toMatch(/^Live copy on Attic is 2 days old\./)
    // Two of them keep their places, whichever the sender names first.
    const order = () => p.locator('.machines-panel .db-panel > .db-copy').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.copy))
    changed({ shed: copy(5), attic: copy(6) })
    await expect.poll(order).toEqual(['attic', 'shed'])
    changed({ attic: copy(3), shed: copy(4) })
    await p.waitForTimeout(200)
    expect(await order()).toEqual(['attic', 'shed'])
    changed()
    await expect.poll(() => p.locator('.db-copy').count()).toBe(0)
    await expect.poll(() => button(p).locator('.count-badge').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a machine that is off has a day before its copy is called old', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await machines(p, () => ({ laptop: copy(20 * 3600, { verify: passed() }) }), false)
    await f.go(p, NO_CHAT)
    await button(p).click()
    await expect.poll(() => words(p, 'Laptop')).toBe('Live copy 20 hours old, test restore passed yesterday')
    expect(await button(p).locator('.count-badge').count()).toBe(0)
    changed({ laptop: copy(25 * 3600, { verify: passed() }) })
    await expect.poll(() => words(p, 'Laptop')).toContain('Live copy is 25 hours old.')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('only a later restore can clear a failure, independently of new cuts', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    const at = Date.now() - 600_000
    const made = (cutAt: number, ok: boolean, proofAt: number) => ({ laptop: { cutAt, ageSeconds: 1, level: ok ? 'green' : 'red', verify: { ok, at: proofAt, seconds: 12 } } })
    await machines(p, () => made(at, false, at))
    await f.go(p, NO_CHAT)
    await button(p).click()
    await expect.poll(() => words(p, 'Laptop')).toContain('failed its test restore')
    changed({ laptop: { ...made(at + 1000, true, at - 1).laptop, ageSeconds: 75 } })
    await expect.poll(() => words(p, 'Laptop')).toContain('It is 1 minute old')
    expect(await words(p, 'Laptop')).toContain('failed its test restore')
    changed(made(at + 4000, true, at + 4000))
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy \d+ seconds? old, test restore passed today$/)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('its age grows on by itself, whatever the clock says; while the app is offline it is not called old', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await p.clock.install()
    let offline = false, close = async () => {}
    await p.routeWebSocket('**/client/events', (client) => {
      if (offline) return
      const server = client.connectToServer()
      close = async () => { offline = true; await Promise.all([client.close(), server.close()]) }
    })
    const replicas = { laptop: { ...copy(15), verify: passed() } }
    await machines(p, () => replicas)
    await p.route('**/client/services', (r) => offline ? r.abort() : r.fulfill({ json: { available: true, services: [], replicas } }))
    await f.go(p, NO_CHAT)
    await button(p).click()
    await line(p, 'Laptop').waitFor()
    await p.clock.setSystemTime(new Date('2044-01-01T00:00:00Z'))
    await p.clock.fastForward(330_000)
    await expect.poll(() => words(p, 'Laptop')).toContain('5 minutes old')
    await close()
    await p.clock.fastForward(3_600_000)
    await expect.poll(() => words(p, 'Laptop')).toMatch(/^Live copy 1 hour old when last seen/)
    expect(await button(p).locator('.count-badge').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('Ask agent opens a filled-in message to the thread that looks after it; nothing goes before Send', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    const sent: Array<{ channel: string; content: string }> = []
    await p.route('**/channels/*/messages', async (r) => {
      if (r.request().method() !== 'POST') return r.continue()
      sent.push({ channel: new URL(r.request().url()).pathname.split('/').at(-2)!, content: r.request().postDataJSON().content })
      await r.continue()
    })
    await machines(p, () => ({ laptop: copy(9 * 86_400 + 60, { unit: 'hub-copy@laptop.service', stopped: { why: 'limit', bytes: 11_500_000_000 } }) }))
    await f.go(p, NO_CHAT)
    await button(p).click()
    const ask = line(p, 'Laptop').getByRole('button', { name: 'Ask agent' })
    await ask.click()
    const card = p.getByRole('dialog', { name: 'Ask an agent' })
    const to = card.locator('.ask-to')
    expect(await to.locator('b').innerText()).toBe(f.demo.thread.name)
    const text = card.getByRole('textbox', { name: 'Message' })
    expect(await text.inputValue()).toBe("The live copy of the hub on Laptop has stopped, over its 11.5 GB limit. Find the cause and fix it, then check that a new copy arrives and restores.")
    // Escape puts it away and sends nothing; the keyboard is back on the button.
    await p.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    expect(await ask.evaluate((el) => el === document.activeElement)).toBe(true)
    await ask.click()
    // Another thread can be chosen; the words stay.
    await text.fill('Look at the laptop backup')
    // Closed before it went, his words are there when it opens again.
    await p.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    await ask.click()
    expect(await text.inputValue()).toBe('Look at the laptop backup')
    await to.click()
    await card.getByRole('textbox', { name: 'Find a thread' }).fill(f.demo.thread.name.slice(0, 5))
    await card.getByRole('option').first().click()
    expect(await text.inputValue()).toBe('Look at the laptop backup')
    expect(sent).toEqual([])
    await card.getByRole('button', { name: 'Send' }).click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]).toEqual({ channel: f.demo.thread.id, content: expect.stringMatching(/^Look at the laptop backup\nLook at hub-copy@laptop\.service, last copy /) })
    await card.waitFor({ state: 'detached' })
    expect(await p.locator('.machines-panel').isVisible()).toBe(true)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['dark', 'vocorum'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: live copies, ${size}, ${theme}`, async () => {
    const p = await f.page(size, theme === 'dark' ? { theme } : {})
    try {
      await machines(p, () => ({ studio: copy(4, { verify: passed() }), laptop: copy(9 * 86_400 + 60, { unit: 'hub-copy@laptop.service', stopped: { why: 'limit', bytes: 11_500_000_000 } }) }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
      await (size === 'phone' ? button(p).first().tap() : button(p).first().click())
      await line(p, 'Laptop').waitFor()
      await p.waitForTimeout(600)
      await still(p, `copies-panel-${size}-${theme}`)
      await line(p, 'Laptop').getByRole('button', { name: 'Ask agent' }).click()
      await p.getByRole('dialog', { name: 'Ask an agent' }).waitFor()
      await p.waitForTimeout(500)
      await still(p, `ask-agent-${size}-${theme}`)
    } finally { await p.context().close() }
  }, 60_000)
