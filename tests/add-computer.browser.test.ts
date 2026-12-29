// "Add a computer" on the Machines page, and the line that tells of one on every device of his (add-computer.test.ts has the hub's half).
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { AddedComputer, Computers, ComputersPage } from '../web/src/api.ts'
import { ready, startFold, still, type Fold, type Size } from './fold-kit.ts'
import { friendly } from './friends-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const SCRIPTS = 'https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts'
const to = `100.64.0.9:47080/${'3f9a07c2'.repeat(8)}`
const laptop = (over: Partial<AddedComputer> = {}): AddedComputer => ({ name: 'laptop', system: 'Windows', at: Date.now(), connected: true, news: true, ...over })
const none: Computers = { line: null, added: [] }
const open = (over: Partial<NonNullable<Computers['line']>> = {}): Computers['line'] => ({ id: 'l1', made_on: 'my-phone', expires_at: Date.now() + 30 * 60_000, asking: null, ...over })

async function page(size: Size, at: Computers = none, more: Partial<ComputersPage> = {}, owner = true, motion?: true) {
  const p = await f.page(size, process.env['FOLD_LIGHT'] ? { theme: 'light' } : {}, { motion })
  const hub = await friendly(p, ['full-access-v1', 'add-computer-v1'], { full_access: [], computers: at, hub_owner: owner })
  await p.addInitScript(() => { const w = window as unknown as { shared: string[] }; w.shared = []; Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: ShareData) => { w.shared.push(d.text ?? '') } }) })
  const asked: string[] = [], now = { list: at }
  await p.route('**/client/computers**', (r) => {
    const { pathname } = new URL(r.request().url()), method = r.request().method()
    asked.push(`${method} ${pathname}${r.request().postData() ?? ''}`)
    if (method === 'GET') return r.fulfill({ json: { ...now.list, reach: true, tailscale: true, again: [], confirm: false, ...more } })
    if (pathname.endsWith('/line') && method === 'POST') return r.fulfill({ json: { id: 'l1', code: 'K7MPQ4', expires_at: Date.now() + 30 * 60_000, unix: `command -v curl >/dev/null && curl -fsSLO ${SCRIPTS}/install.sh || wget -qO install.sh ${SCRIPTS}/install.sh && sh install.sh --join ${to}`, windows: `irm ${SCRIPTS}/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1 -Join ${to}` } })
    return r.fulfill({ status: 204 })
  })
  await f.go(p, size === 'phone' ? '' : `#/c/${f.demo.thread.id}`)
  return { p, asked, say: (list: Computers) => { now.list = list; hub.say('COMPUTERS', { computers: list }, { computers: list }) } }
}
const machines = async (p: Page) => {
  await p.locator('.machines-button').first().click()
  await p.locator('.machines-panel').getByRole('tab', { name: /^Stats/ }).click()
}
const dialog = (p: Page) => p.getByRole('dialog', { name: 'Add a computer' })
const line = (p: Page) => p.locator('.access-line')

// It turned into "Try again", with no word on what had failed.
test.skipIf(!ready)('a Cancel the hub refused is said, and stays a Cancel', async () => {
  const { p } = await page('desktop', { line: open(), added: [] })
  try {
    await p.route('**/client/computers/line', (r) => r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: {} }) : r.fallback())
    const cancel = line(p).getByRole('button', { name: 'Cancel' })
    await cancel.click()
    await p.locator('.snackbar.bad', { hasText: 'It was not cancelled' }).waitFor()
    await cancel.waitFor()
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: the line and its code, each step as the other computer takes it, and the end`, async () => {
    const { p, asked, say } = await page(size)
    try {
      await machines(p)
      await p.getByRole('button', { name: 'Add a computer' }).click()
      await dialog(p).getByText('can run commands on the others').waitFor()
      await still(p, `add-${size}-first`)
      await dialog(p).getByRole('button', { name: 'Get a code' }).click()
      await dialog(p).getByLabel('Code', { exact: true }).waitFor()
      say({ line: open(), added: [] })
      expect(await dialog(p).getByLabel('Code', { exact: true }).innerText()).toBe('K7M PQ4')
      const text = () => dialog(p).locator('.command-line code').innerText()
      await dialog(p).getByRole('radio', { name: 'Mac or Linux' }).click()
      expect(await text()).toContain(`sh install.sh --join ${to}`)
      await dialog(p).getByRole('radio', { name: 'Windows' }).click()
      expect(await text()).toContain(`-Join ${to}`)
      expect(await text()).not.toContain('K7MPQ4')
      // Whole, for who is about to run it; a phone hands it on by its own Share.
      expect(await dialog(p).locator('.command-line code').evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).whiteSpace !== 'nowrap')).toBe(true)
      expect(await dialog(p).getByRole('button', { name: 'Share' }).count()).toBe(size === 'phone' ? 1 : 0)
      if (size === 'phone') {
        await dialog(p).getByText('Send it only to yourself.').waitFor()
        await dialog(p).getByRole('button', { name: 'Share' }).click()
        expect(await p.evaluate(() => (window as unknown as { shared: string[] }).shared)).toEqual([await text()])
      }
      await still(p, `add-${size}-line`)
      expect(await dialog(p).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      say({ line: open({ asking: 'laptop' }), added: [] })
      await dialog(p).getByText('laptop is getting its agent').waitFor()
      say({ line: null, added: [laptop({ connected: false })] })
      await dialog(p).getByText('laptop was added. Its agent is starting').waitFor()
      say({ line: null, added: [laptop()] })
      await dialog(p).getByText('laptop is connected.').waitFor()
      await still(p, `add-${size}-there`)
      await dialog(p).getByRole('button', { name: 'Done' }).click()
      await dialog(p).waitFor({ state: 'detached' })
      expect(asked.filter((a) => a.startsWith('DELETE'))).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${size}: over Tailscale a short address brings the line over, and the line itself is a press away`, async () => {
    const { p } = await page(size, none, { page: 'http://100.64.0.9:47080/add' })
    try {
      await machines(p)
      await p.getByRole('button', { name: 'Add a computer' }).click()
      await dialog(p).getByRole('button', { name: 'Get a code' }).click()
      await dialog(p).getByLabel('Code', { exact: true }).waitFor()
      expect(await dialog(p).locator('.command-line code').allInnerTexts()).toEqual(['100.64.0.9:47080/add'])
      await p.waitForTimeout(400)
      await still(p, `add-${size}-short`)
      await dialog(p).getByRole('button', { name: 'Or paste a line there' }).click()
      await dialog(p).getByRole('radio', { name: 'Mac or Linux' }).click()
      await expect.poll(() => dialog(p).locator('.command-line code').last().innerText()).toContain(`sh install.sh --join ${to}`)
      expect(await dialog(p).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await p.waitForTimeout(400)
      await still(p, `add-${size}-short-line`)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${size}: closed, the line stays, since the other computer may be at its download; Cancel ends it`, async () => {
    const { p, asked } = await page(size)
    try {
      await machines(p)
      await p.getByRole('button', { name: 'Add a computer' }).click()
      await dialog(p).getByRole('button', { name: 'Get a code' }).click()
      await dialog(p).getByLabel('Code', { exact: true }).waitFor()
      await p.keyboard.press('Escape')
      await dialog(p).waitFor({ state: 'detached' })
      await p.getByRole('button', { name: 'Add a computer' }).click()
      await dialog(p).getByRole('button', { name: 'Get a code' }).click()
      await dialog(p).getByLabel('Code', { exact: true }).waitFor()
      expect(asked.filter((a) => a.startsWith('DELETE'))).toEqual([])
      await dialog(p).getByRole('button', { name: 'Cancel' }).click()
      await dialog(p).waitFor({ state: 'detached' })
      expect(asked).toContain('DELETE /client/computers/line')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!ready)(`${size}: a new computer is told on every device until he says it is his; one that is open can be taken back`, async () => {
    const { p, asked, say } = await page(size)
    try {
      expect(await line(p).count()).toBe(0)
      say({ line: open(), added: [] })
      await line(p).getByText(/A computer can be added until/).waitFor()
      await still(p, `told-${size}-open`)
      await line(p).getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => asked).toContain('DELETE /client/computers/line')
      say({ line: null, added: [laptop()] })
      await line(p).getByText('laptop was added to your computers').waitFor()
      await still(p, `told-${size}-new`)
      await line(p).getByRole('button', { name: 'Show' }).click()
      const told = p.getByRole('dialog', { name: 'New computer' })
      await told.getByRole('button', { name: 'Remove' }).waitFor()
      await still(p, `told-${size}-asked`)
      await told.getByRole('button', { name: 'Yes, that was me' }).click()
      await expect.poll(() => asked).toContain('POST /client/computers/seen{"name":"laptop"}')
      say({ line: null, added: [laptop({ news: false })] })
      await line(p).waitFor({ state: 'detached' })
    } finally { await p.context().close() }
  }, 60_000)
}

// It went on asking there, with the line over his card gone.
for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: the question about a new computer goes once he has answered it on another device`, async () => {
  const { p, say } = await page(size, { line: null, added: [laptop()] }, {}, true, true)
  try {
    await line(p).getByRole('button', { name: 'Show' }).click()
    const told = p.getByRole('dialog', { name: 'New computer' })
    await told.getByRole('button', { name: 'Yes, that was me' }).waitFor()
    // Heard of again with nothing answered, it stays.
    say({ line: null, added: [laptop({ connected: false })] })
    await p.waitForTimeout(500)
    expect(await told.count()).toBe(1)
    const left = p.waitForFunction(() => document.querySelector('.overlay[data-leaving]'), undefined, { polling: 'raf', timeout: 3000 })
    say({ line: null, added: [laptop({ news: false })] })
    await left
    await told.waitFor({ state: 'detached' })
  } finally { await p.context().close() }
}, 60_000)

// The button stands in the foot of the dialog, whose list he had read to its end: what came began over what he saw. And all of it was
// squeezed into the view: the words of the command lay over the lines round them.
test.skipIf(!ready)('what to run and its code are seen from their top on a low screen', async () => {
  const p = (await page({ width: 1200, height: 400 }, { line: null, added: Array.from({ length: 9 }, (_, i) => laptop({ name: `box-${i}`, news: false })) }, {}, true, true)).p
  try {
    await machines(p)
    await p.getByRole('button', { name: 'Add a computer' }).click()
    await dialog(p).getByText('box-8').waitFor()
    await dialog(p).locator('.modal-body').evaluate(async (el) => { el.scrollTop = el.scrollHeight; await new Promise((done) => setTimeout(done, 400)) })
    await dialog(p).getByRole('button', { name: 'Get a code' }).click()
    await dialog(p).getByLabel('Code', { exact: true }).waitFor()
    const from = () => dialog(p).locator('.modal-body').evaluate((el) => Math.round(el.querySelector('[aria-label="Its system"]')!.getBoundingClientRect().top - el.getBoundingClientRect().top))
    await expect.poll(from).toBeGreaterThanOrEqual(0)
    expect(await dialog(p).locator('.modal-body').evaluate((el) => el.scrollHeight - el.clientHeight), 'not all of it fits').toBeGreaterThan(10)
    expect(await dialog(p).locator('.command-line').evaluate((el) => el.clientHeight - el.querySelector('code')!.offsetHeight), 'the command in its box').toBeGreaterThanOrEqual(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the added ones are listed, one is removed after a question, and a removed one can take its old place', async () => {
  const { p, asked } = await page('desktop', { line: null, added: [laptop({ news: false })] }, { again: ['tower'], tailscale: false })
  try {
    await machines(p)
    await p.getByRole('button', { name: 'Add a computer' }).click()
    await dialog(p).getByRole('button', { name: 'Remove' }).waitFor()
    await still(p, 'add-desktop-list')
    await dialog(p).getByRole('button', { name: 'Remove' }).click()
    await p.getByRole('dialog', { name: 'Remove laptop?' }).getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => asked).toContain('POST /client/computers/remove{"name":"laptop"}')
    await dialog(p).getByLabel('Which computer').selectOption('tower')
    await dialog(p).getByRole('button', { name: 'Get a code' }).click()
    await expect.poll(() => asked).toContain('POST /client/computers/line{"again":"tower"}')
    await dialog(p).getByText('If the hub\'s address at home changes').waitFor()
    await still(p, 'add-desktop-home')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('no other device can connect yet: it leads there first; and nobody but the owner is offered it', async () => {
  const { p } = await page('desktop', none, { reach: false })
  try {
    await machines(p)
    await p.getByRole('button', { name: 'Add a computer' }).click()
    await dialog(p).getByRole('button', { name: 'Let my devices connect' }).click()
    await p.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { name: 'Devices' }).first().waitFor()
    expect(await dialog(p).count()).toBe(0)
  } finally { await p.context().close() }
  const other = await page('desktop', none, {}, false)
  try {
    await other.p.locator('.machines-button').first().click()
    await other.p.locator('.machines-panel').waitFor()
    expect(await other.p.getByRole('button', { name: 'Add a computer' }).count()).toBe(0)
  } finally { await other.p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!ready)(`${size}: while the hub says nothing the mark waits in the middle; what it refuses is said quietly, once, and read again`, async () => {
    const { p } = await page(size)
    let answers = false, letGo = () => {}
    const held = new Promise<void>((done) => { letGo = done })
    await p.route('**/client/computers', async (r) => {
      if (r.request().method() !== 'GET' || answers) return r.fallback()
      await held
      return r.abort()
    })
    const off = (selector: string) => dialog(p).locator(selector).evaluate((el) => {
      const a = el.getBoundingClientRect(), b = el.closest('.modal-body')!.getBoundingClientRect()
      return Math.abs(a.left + a.right - b.left - b.right) / 2
    })
    try {
      await machines(p)
      await p.getByRole('button', { name: 'Add a computer' }).click()
      await dialog(p).locator('.loading-mark .mark').waitFor()
      expect(await off('.loading-mark .mark')).toBeLessThan(2)
      await still(p, `add-${size}-waits`)
      letGo()
      await dialog(p).locator('.not-loaded').waitFor()
      expect(await off('.not-loaded button')).toBeLessThan(2)
      expect(await dialog(p).locator('.error-row').count()).toBe(0)
      await still(p, `add-${size}-refused`)
      answers = true
      await dialog(p).getByRole('button', { name: 'Retry' }).click()
      await dialog(p).getByText('can run commands on the others').waitFor()
      expect(await dialog(p).locator('.not-loaded').count()).toBe(0)
    } finally { await p.close() }
  }, 60_000)
}

for (const size of ['desktop', 'phone'] as const) test.skipIf(!ready)(`${size}: from the first question to the end nothing in it jumps`, async () => {
  const { p, say } = await page(size, none, { tailscale: false, again: ['tower'] }, true, true)
  try {
    await machines(p)
    await p.waitForTimeout(1000)
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    await p.route('**/client/computers', async (r) => { if (r.request().method() === 'GET') await held; await r.fallback() })
    const steps: Array<[string, () => unknown]> = [
      ['opened', async () => { await p.getByRole('button', { name: 'Add a computer' }).click(); await p.waitForTimeout(700); answer() }],
      ['a code', async () => { await dialog(p).getByRole('button', { name: 'Get a code' }).click(); say({ line: open(), added: [] }) }],
      ['its system', () => dialog(p).getByRole('radio', { name: 'Mac or Linux' }).click()],
      ['asking', () => say({ line: open({ asking: 'laptop' }), added: [] })],
      ['added', () => say({ line: null, added: [laptop({ connected: false })] })],
      ['connected', () => say({ line: null, added: [laptop()] })],
    ]
    for (const [name, act] of steps) {
      await watchLeaps(p)
      await act()
      await p.waitForTimeout(1000)
      expect({ name, found: (await leaps(p)).found }).toEqual({ name, found: [] })
    }
  } finally { await p.context().close() }
}, 60_000)
