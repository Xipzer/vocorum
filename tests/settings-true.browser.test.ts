// A setting does what it says, on every device it is for, and taken back all is as it was.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function settings(p: Page, section: string) {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.keyboard.press('Control+,')
  await p.locator('.settings-nav-item', { hasText: section }).click()
}
const on = (p: Page, name: string) => p.getByRole('switch', { name, exact: true }).getAttribute('aria-checked')

test.skipIf(!ready)('what he sets of his account on one device, his other shows where the page stands open', async () => {
  const [a, b] = [await f.page(), await f.page()]
  try {
    await settings(a, 'Privacy')
    await settings(b, 'Privacy')
    for (const name of ['Show where I am', 'Show my status', 'Link previews', 'Record how I use the app']) {
      const was = (await on(a, name))!, now = was === 'true' ? 'false' : 'true'
      expect([name, await on(b, name)]).toEqual([name, was])
      await a.getByRole('switch', { name, exact: true }).click()
      await expect.poll(async () => [name, await on(a, name), await on(b, name)]).toEqual([name, now, now])
      await b.getByRole('switch', { name, exact: true }).click()
      await expect.poll(async () => [name, await on(a, name), await on(b, name)]).toEqual([name, was, was])
    }
  } finally { await Promise.all([a, b].map((p) => p.context().close())) }
}, 60_000)

test.skipIf(!ready)('a colour theme taken back leaves the theme he had, and so does "Same as Device Theme"', async () => {
  const p = await f.page('desktop', { theme: null })
  const shown = () => p.evaluate(() => { const { theme = 'vocorum', themeGradient = 'none' } = document.documentElement.dataset; return `${theme} ${themeGradient}` })
  const swatch = (group: string, name: string) => p.getByRole('radiogroup', { name: group, exact: true }).locator('label', { has: p.getByRole('radio', { name, exact: true }) }).click()
  const device = () => p.getByRole('switch', { name: 'Same as Device Theme' }).click()
  try {
    await p.emulateMedia({ colorScheme: 'light' })
    await settings(p, 'Appearance')
    await swatch('Theme', 'Onyx')
    // One light, one dark, and then none.
    await swatch('Colour theme', 'Mint Apple')
    expect(await shown()).toBe('light mint-apple')
    await swatch('Colour theme', 'Crimson Moon')
    expect(await shown()).toBe('dark crimson-moon')
    await swatch('Colour theme', 'None')
    expect(await shown()).toBe('onyx none')
    // The device's own, over a colour theme: the theme he had is the one for the dark, and the switch off brings the colours back.
    await swatch('Colour theme', 'Mint Apple')
    await device()
    expect(await shown()).toBe('light none')
    await p.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(shown).toBe('onyx none')
    await device()
    expect(await shown()).toBe('light mint-apple')
    await swatch('Colour theme', 'None')
    expect(await shown()).toBe('onyx none')
    // A colour theme over the device's own, taken back, follows the device again.
    await device()
    await swatch('Colour theme', 'Crimson Moon')
    expect([await shown(), await on(p, 'Same as Device Theme')]).toEqual(['dark crimson-moon', 'false'])
    await swatch('Colour theme', 'None')
    expect([await shown(), await on(p, 'Same as Device Theme')]).toEqual(['onyx none', 'true'])
    await p.emulateMedia({ colorScheme: 'light' })
    await expect.poll(shown).toBe('light none')
    await device()
    // A theme he picks himself is where he is from there on.
    await swatch('Colour theme', 'Mint Apple')
    await swatch('Theme', 'Ash')
    await swatch('Colour theme', 'None')
    expect(await shown()).toBe('ash none')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a page of what is his everywhere reads it anew as another of his devices sets it, and logging out all others never says more than it did', async () => {
  const other = await pairedDevice(f.hub, 'Pier tablet'), old = await pairedDevice(f.hub, 'Old phone')
  const p = await f.page()
  const row = (name: string) => p.locator('.settings-content').getByText(name, { exact: true }).first()
  const held = Promise.withResolvers<void>()
  try {
    await settings(p, 'Secrets')
    await p.getByText('No secrets yet.').waitFor()
    await other.json('/client/secrets', { method: 'POST', json: { name: 'HARBOUR_KEY', value: 'made up', machines: [] } })
    await row('HARBOUR_KEY').waitFor()
    await other.json('/client/secrets/HARBOUR_KEY', { method: 'DELETE' })
    await p.getByText('No secrets yet.').waitFor()

    await p.locator('.settings-nav-item', { hasText: 'Devices' }).click()
    await row('Old phone').waitFor()
    const { devices } = await other.json('/client/devices') as { devices: Array<{ id: string; name: string }> }, id = devices.find((d) => d.name === 'Old phone')!.id
    await other.json(`/client/devices/${id}`, { method: 'PATCH', json: { name: 'Lamp phone' } })
    await row('Lamp phone').waitFor()

    // The list changes while he logs the others out: it stops there, and does not say they are gone.
    let asked = 0
    await p.route('**/client/devices/*', async (r) => { if (r.request().method() === 'DELETE' && !asked++) await held.promise; await r.continue() })
    await p.getByRole('button', { name: 'Log Out All Other Devices' }).click()
    await p.getByRole('alertdialog').getByRole('button', { name: /^Log Out/ }).click()
    await expect.poll(() => asked).toBe(1)
    await other.json(`/client/devices/${id}`, { method: 'PATCH', json: { name: 'Mill phone' } })
    await row('Mill phone').waitFor()
    held.resolve()
    await p.getByText('Your devices changed. Check who is still here.').waitFor()
    expect(await p.getByText(/logged out\./).count()).toBe(0)
    expect(asked).toBe(1)
  } finally { held.resolve(); await p.context().close(); void old }
}, 60_000)

test.skipIf(!ready)('what it can do beside the agent is shown as it is, also where another of his devices turned it on', async () => {
  const other = await pairedDevice(f.hub, 'Pier tablet'), p = await f.page()
  let state = 'off'
  try {
    await p.route('**/client/setup/extras', (r) => r.fulfill({ json: [{ id: 'updates', state, line: 'By themselves' }] }))
    await settings(p, 'Setup and health')
    const row = p.locator('.extra-row[data-extra="updates"]').last()
    await row.getByRole('button').waitFor()
    state = 'on'
    await other.json('/client/setup/extras', { method: 'POST', json: { ids: [] } })
    await expect.poll(() => row.getByRole('button').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('headings and code in a message keep to the text size he chose, and a card keeps its own', async () => {
  await f.demo.website.send('# The harbour\n## The pier\n### The lamp\nWords about it.\n```\nlight(1)\n```')
  await f.demo.website.send({ embeds: [{ description: '# The berth\n```\nrope(1)\n```' }] })
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size)
    const card = () => p.locator('.app > .chat .embed-card').last().evaluate((el) => ['h1', '.codeblock code'].map((s) => getComputedStyle(el.querySelector(s)!).fontSize))
    const sizes = (font: string | null) => p.evaluate((v) => {
      if (v) document.documentElement.style.setProperty('--chat-font', v)
      const row = [...document.querySelectorAll('.app > .chat .message:not(:has(.embed-card)):has(.codeblock)')].at(-1)!
      return ['h1', 'h2', 'h3', '.paragraph', '.codeblock code'].map((s) => { const { fontSize, lineHeight } = getComputedStyle(row.querySelector(s)!); return [parseFloat(fontSize), parseFloat(lineHeight)] })
    }, font)
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.app > .chat .embed-card .codeblock').last().waitFor()
      const inCard = await card(), usual = await sizes(null), code = size === 'phone' ? [15, 20] : [14, 18]
      expect(usual).toEqual([[24, 30], [20, 27.5], [16, 22], [16, size === 'phone' ? 21 : 22], code])
      // Half as large again, each of them.
      expect(await sizes('24px')).toEqual(usual.map((pair) => pair.map((n) => n * 1.5)))
      expect(await card()).toEqual(inCard)
      // What copies a block of one line stands in the middle of it.
      const off = () => p.locator('.app > .chat .message:not(:has(.embed-card)) .codeblock').last().evaluate((el) => {
        const { top, height } = el.getBoundingClientRect(), copy = el.querySelector('.codeblock-copy')!.getBoundingClientRect()
        return Math.abs(top + height / 2 - copy.top - copy.height / 2)
      })
      expect(await off()).toBeLessThan(0.6)
      expect(await sizes('12px')).toEqual(usual.map((pair) => pair.map((n) => n * 0.75)))
      expect(await off()).toBeLessThan(0.6)
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!ready)('a mute is said wherever its notifications are set, and is over everywhere as it ends', async () => {
  const other = await pairedDevice(f.hub, 'Pier desk'), p = await f.page(), guild = f.demo.website.guildId, channel = f.demo.website.id
  const mute = (id: string, until: number | null, level?: string | null) => other.json(`/client/notifications/${id}`, { method: 'PUT', json: { muted_until: until, ...(level !== undefined && { level }) } })
  try {
    await mute(guild, Date.now() + 3_600_000, 'all')
    await settings(p, 'Notifications')
    // The open server has its level above; that it is muted stands with the others, and its Reset leaves the level.
    const row = p.locator('.settings-list-row', { hasText: 'Muted until' })
    await expect.poll(() => row.count()).toBe(1)
    await row.getByRole('button', { name: /^Reset/ }).click()
    await expect.poll(() => row.count()).toBe(0)
    expect(await p.getByRole('radio', { name: 'All Messages' }).isChecked()).toBe(true)

    await mute(guild, Date.now() + 5000, null)
    await mute(channel, Date.now() + 5000)
    await expect.poll(() => row.count()).toBe(2)
    const muted = () => p.evaluate(() => [document.querySelectorAll('.rail-item[data-muted]').length, document.querySelectorAll('.sidebar .channel.muted, .sidebar [data-muted]').length])
    expect((await muted())[0]).toBe(1)
    await expect.poll(async () => [await row.count(), (await muted())[0]], { timeout: 9000 }).toEqual([0, 0])
  } finally { await mute(guild, null, null); await mute(channel, null); await p.context().close() }
}, 60_000)

test.skipIf(!ready)('what a shortcut opens stands in front: a menu goes for it, and under a window nothing opens or folds', async () => {
  const p = await f.page('desktop')
  // Whether the words he types now arrive, and in what.
  const typed = async () => { await p.keyboard.type('mill'); return p.evaluate(() => { const at = document.activeElement as HTMLInputElement; return `${at.placeholder}: ${at.value}` }) }
  const side = () => p.evaluate(() => document.documentElement.dataset['sideCollapsed'])
  const menu = async () => { await p.locator('.app > .chat .message').last().click({ button: 'right' }); await p.locator('.sheet').waitFor() }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    for (const open of [menu, async () => { await p.keyboard.press('Control+e'); await p.locator('.sheet').waitFor() }, async () => { await p.keyboard.press('Control+k'); await p.locator('.switcher').waitFor() }]) {
      await open()
      await p.keyboard.press('Control+f')
      await p.locator('.search-panel').waitFor()
      await expect.poll(() => p.locator('.sheet, .switcher').count()).toBe(0)
      expect(await typed()).toBe('Search: mill')
      await p.keyboard.press('Escape'); await p.keyboard.press('Escape')
      await p.locator('.search-panel').waitFor({ state: 'detached' })
      await open()
      await p.keyboard.press('Control+,')
      await p.locator('.settings-layer').waitFor()
      await expect.poll(() => p.locator('.sheet, .switcher').count()).toBe(0)
      // Settings alone is open: one Escape, and nothing is.
      await p.keyboard.press('Control+f'); await p.keyboard.press('Control+b')
      await p.keyboard.press('Escape')
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
      expect(await p.locator('.search-panel, .sheet, .switcher').count()).toBe(0)
      expect(await side()).toBe('false')
    }
    await p.locator('.side-title').click()
    await p.getByText('Create Channel', { exact: true }).last().click()
    await p.getByRole('dialog', { name: 'Create Channel' }).waitFor()
    for (const key of ['Control+f', 'Control+,', 'Control+b']) await p.keyboard.press(key)
    expect(await typed()).toBe('new-channel: mill')
    expect(await p.locator('.search-panel, .settings-layer').count()).toBe(0)
    expect(await side()).toBe('false')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!ready)('the list of members is there again after a start, with an address and without one, until it is closed', async () => {
  const p = await f.page('desktop'), list = p.locator('.members-panel')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+u')
    await list.waitFor()
    await p.reload()
    await list.waitFor()
    // As the app starts: no address, the chat he was in opens by itself.
    await p.goto(new URL('/', p.url()).href)
    await list.waitFor()
    // A window without room for a column starts without them.
    await p.setViewportSize({ width: 1000, height: 800 })
    await p.reload()
    await p.locator('.composer').first().waitFor()
    expect(await list.count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('a choice of this device is in its other window at once: on the page, and in Settings if that is open', async () => {
  const p = await f.page('desktop', { theme: null }), other = await p.context().newPage()
  const swatch = (at: Page, group: string, name: string) => at.getByRole('radiogroup', { name: group, exact: true }).locator('label', { has: at.getByRole('radio', { name, exact: true }) })
  const theme = () => other.evaluate(() => document.documentElement.dataset['theme'] ?? 'vocorum')
  try {
    await settings(p, 'Appearance')
    await settings(other, 'Appearance')
    const was = await theme()
    await swatch(p, 'Theme', 'Light').click()
    await expect.poll(theme).toBe('light')
    await expect.poll(() => swatch(other, 'Theme', 'Light').getByRole('radio').isChecked()).toBe(true)
    await p.getByRole('switch', { name: 'Same as Device Theme' }).click()
    await expect.poll(() => on(other, 'Same as Device Theme')).toBe('true')
    await other.getByRole('switch', { name: 'Same as Device Theme' }).click()
    await expect.poll(() => on(p, 'Same as Device Theme')).toBe('false')
    await swatch(other, 'Theme', 'Dark').click()
    await expect.poll(() => swatch(p, 'Theme', 'Dark').getByRole('radio').isChecked()).toBe(true)
    expect([await theme(), was]).not.toContain('light')
    // One that the page alone does not show.
    await settings(p, 'Accessibility')
    await settings(other, 'Accessibility')
    await p.getByRole('switch', { name: /motion/i }).first().click()
    await expect.poll(async () => on(other, (await other.getByRole('switch', { name: /motion/i }).first().getAttribute('aria-label'))!)).toBe('true')
  } finally { await p.context().close() }
}, 60_000)
