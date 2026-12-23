// A thread's settings on a phone, as Discord's Thread Settings (his film of 12 Dec): a sheet over
// the page they came from (the sheets' surface, its rounded top a little way under the status bar),
// titled "Thread Settings" with Back to the page, and their rows grouped in cards, each with its
// glyph. A computer keeps its "Channel settings" layer.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of ['phone', 'desktop'] as const) for (const theme of ['vocorum', 'dark'] as const) {
  test.skipIf(!behaviour)(`revoking access cancels archive and typed deletion, ${size} ${theme}`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Permission check ${size} ${theme}` })
    const p = await f.page(size, { theme })
    let manage = true
    const writes: string[] = []
    try {
      await p.route('**/client/state', async (route) => {
        const response = await wholeState(route)
        const state = await response.json()
        for (const t of state.threads ?? []) if (t.id === thread.id) {
          t.owner_id = '101'
          t.permissions = manage ? '17179935744' : '66560'
        }
        await route.fulfill({ response, json: state })
      })
      p.on('request', (r) => { if (['DELETE', 'PATCH'].includes(r.method())) writes.push(r.method()) })
      await f.go(p, `#/c/${thread.id}`)
      if (size === 'phone') {
        await p.locator('.chat-header .chat-title').tap()
        await p.getByRole('button', { name: 'Edit thread' }).tap()
      } else {
        await p.locator('.chat-header button[aria-label="More"]').click()
        await p.locator('.sheet-item', { hasText: 'Edit Thread' }).click()
      }
      const layer = p.getByRole('dialog', { name: size === 'phone' ? 'Thread Settings' : 'Channel settings' })
      const nav = layer.locator('.settings-phone-row, .settings-nav-item')
      for (const name of ['Archive', 'Delete thread']) {
        await nav.filter({ hasText: name }).click()
        const action = layer.locator('.settings-content, .settings-page').getByRole('button', { name: name === 'Archive' ? 'Archive now' : name, exact: true }).first()
        if (name === 'Delete thread') await layer.getByPlaceholder(thread.name).fill(thread.name)
        await action.waitFor()
        expect(await action.isEnabled()).toBe(true)
        const old = await action.elementHandle()
        manage = false
        f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
        await nav.filter({ hasText: 'Delete thread' }).waitFor({ state: 'detached' })
        await action.waitFor({ state: 'detached' })
        manage = true
        f.hub.events.send('ACCESS_CHANGED', { guild_id: thread.guildId })
        await nav.filter({ hasText: 'Delete thread' }).waitFor()
        expect.soft(await action.count()).toBe(0)
        await old!.evaluate((el) => (el as HTMLElement).click())
        expect(await layer.getByPlaceholder(thread.name).count()).toBe(0)
      }
      expect(writes).toEqual([])
    } finally { await p.context().close() }
  })
}

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: a thread's settings are Discord's Thread Settings sheet (as ${mode})`, async () => {
    const thread = await f.demo.kimaki.threads.create({ name: `Sheet test ${mode}` })
    const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${thread.id}`)
      await p.locator('.chat-header .chat-title').tap()
      await p.locator('.channel-panel').waitFor()
      await p.getByRole('button', { name: 'Edit thread' }).tap()
      const layer = p.getByRole('dialog', { name: 'Thread Settings' })
      await layer.getByRole('button', { name: 'Overview', exact: true }).waitFor()
      expect(await layer.locator('.settings-phone-head h1').innerText()).toBe('Thread Settings')
      // The inert Members drawer still paints. Hit testing alone sees through it.
      const stacked = await layer.evaluate((el) => {
        const drawer = document.querySelector('.channel-panel')?.closest('.sheet-layer')
        return !drawer || Number(getComputedStyle(drawer).zIndex) < Number(getComputedStyle(el).zIndex)
      })
      expect(stacked).toBe(true)
      // A sheet: its top 16px down (no status bar here), the sheets' corners and surface.
      const look = await layer.evaluate((el) => {
        const probe = document.createElement('div')
        probe.style.background = 'var(--sheet)'
        document.body.append(probe)
        const sheet = getComputedStyle(probe).backgroundColor
        probe.remove()
        const s = getComputedStyle(el)
        return { top: Math.round(el.getBoundingClientRect().top), radius: s.borderTopLeftRadius, bg: getComputedStyle(el.querySelector('.settings-push.list')!).backgroundColor, sheet }
      })
      expect(look).toEqual({ top: 16, radius: '24px', bg: look.sheet, sheet: look.sheet })
      // Grouped as Discord's: what it says and how it tells him, then the rest, then Delete; each row
      // with its glyph, the label 56px into its card.
      const groups = await layer.locator('.settings-phone-group').evaluateAll((all) => all.map((g) => [...g.querySelectorAll('.settings-phone-row')].map((r) => r.textContent)))
      expect(groups[0]).toEqual(['Overview', 'Notifications'])
      expect(groups.at(-1)).toEqual(['Delete thread'])
      expect(groups.slice(1, -1).flat()).toContain('Archive')
      const rows = await layer.locator('.settings-phone-row').evaluateAll((all) => all.map((r) => {
        const card = r.closest('.settings-phone-group')!.getBoundingClientRect()
        const label = r.querySelector('span')!.getBoundingClientRect()
        return { glyph: r.firstElementChild?.tagName.toLowerCase(), label: Math.round(label.left - card.left) }
      }))
      expect(rows.every((r) => r.glyph === 'svg' && r.label === 56)).toBe(true)
      // Back goes to the page it came from.
      await layer.locator('.settings-phone-head').getByRole('button', { name: 'Back' }).tap()
      await layer.waitFor({ state: 'detached' })
      await p.locator('.channel-panel').waitFor()
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('computer: a thread\'s settings keep the "Channel settings" layer', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Desk sheet test' })
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-header button[aria-label="More"]').click()
    await p.locator('.sheet-item', { hasText: 'Edit Thread' }).click()
    const layer = p.getByRole('dialog', { name: 'Channel settings' })
    await layer.waitFor()
    expect(await layer.evaluate((el) => el.classList.contains('as-sheet'))).toBe(false)
  } finally { await p.context().close() }
}, 60_000)
