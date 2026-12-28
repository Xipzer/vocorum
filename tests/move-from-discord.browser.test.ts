// Move from Discord on desktop and phone (web/src/MoveFromDiscord.tsx): the row, the sheet with its one choice, how
// far it is, a row for each server with its one button, and Stop. The hub's half is tests/discord-connect.test.ts.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const ICON = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="%233a7d5c"/><circle cx="4" cy="4" r="2" fill="%23f2d06b"/></svg>'
const FOUND = { bot: 'Helper', you: 'sam', threads: 412, keys: ['GARDEN_TOKEN', 'OPENAI_API_KEY'], without: true, servers: [{ id: '1', name: 'Garden Club', icon: ICON }, { id: '2', name: 'Weather Station', icon: null }] }
type Now = Record<string, unknown>
const NOW: Now = { here: true, computer: 'studio', found: FOUND, stage: null, failed: null, on: false, servers: [] }
const side = (...states: string[]) => ({ ...NOW, found: null, stage: 'ready', on: true, servers: states.map((state, i) => ({ id: String(i + 1), name: FOUND.servers[i]!.name, state, ...(state === 'reading' && { read: 120, of: 300 }) })) })

async function hub(p: Page, now: { say: Now }) {
  const asked: string[] = []
  await p.route('**/client/setup/discord', async (r) => {
    const method = r.request().method()
    if (method !== 'GET') asked.push(`${method} ${r.request().postData() ?? ''}`.trim())
    if (method === 'POST') now.say = { ...NOW, found: null, stage: 'switch' }
    if (method === 'PATCH') now.say = side('step', 'step')
    if (method === 'DELETE') now.say = { ...NOW, found: null, stage: 'back' }
    await r.fulfill({ json: now.say })
  })
  await p.route('**/client/setup/health*', (r) => r.fulfill({ json: { checked_at: Date.now(), servers_checked_at: null, rows: [{ id: 'hub', group: 'hub', state: 'done', title: 'Hub running', line: 'Answers in 18 ms.' }] } }))
  await rewriteState(p, (s) => ({ ...s, features: [...(s.features ?? []), 'discord-move'] }))
  return asked
}

async function open(p: Page, size: 'desktop' | 'phone') {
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
const shot = async (p: Page, name: string) => { if (process.env['MOVE_SHOTS']) { await p.waitForTimeout(400); await p.screenshot({ path: `${process.env['MOVE_SHOTS']}/${name}.png` }) } }

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!behaviour)(`${size}: two presses and one choice, then a row for each server, and Stop`, async () => {
    const p = await f.page(size), now = { say: NOW }
    try {
      const asked = await hub(p, now), content = await open(p, size)
      const row = content.locator('[data-check="discord-move"]'), over = p.locator('.settings-behind > .behind')
      // A phone has one thing at the right of a row: where there are two, or the words take the room, they are on its page.
      const press = async (of: Locator, name: string) => {
        const paged = await of.evaluate((el) => el.tagName === 'BUTTON')
        if (paged) await of.click()
        await (paged ? over : of).getByRole('button', { name }).click()
        return async () => { if (paged) { await over.getByRole('button', { name: 'Back' }).click(); await over.waitFor({ state: 'detached' }) } }
      }
      await expect.poll(() => row.locator('.settings-item-note').textContent()).toBe('2 servers, 412 threads')
      await shot(p, `${size}-1-row`)
      await row.getByRole('button', { name: 'Move' }).click()
      const sheet = p.getByRole('dialog', { name: 'Move from Discord' }), move = sheet.getByRole('button', { name: 'Move', exact: true })
      await sheet.getByRole('radio').first().waitFor()
      // Nothing is chosen for him.
      expect(await sheet.getByRole('radio').evaluateAll((all) => all.map((r) => (r as HTMLInputElement).checked))).toEqual([false, false])
      expect(await move.isDisabled()).toBe(true)
      await shot(p, `${size}-2-sheet`)
      await sheet.getByRole('radio', { name: 'Yes, both show the same' }).check({ force: true })
      await shot(p, `${size}-3-chosen`)
      await move.click()
      await expect.poll(() => asked).toEqual(['POST {"copy":true}'])
      await expect.poll(() => row.locator('.settings-item-note').textContent()).toBe('Starting Discord and Vocorum together.')
      expect(await row.getByRole('button').count()).toBe(0)
      await shot(p, `${size}-4-moving`)

      now.say = side('step', 'reading')
      const [garden, weather] = [content.locator('[data-check="discord-side 1"]'), content.locator('[data-check="discord-side 2"]')]
      await expect.poll(() => garden.locator('.settings-item-note').textContent()).toBe('In step with Discord')
      expect(await weather.locator('.settings-item-note').textContent()).toBe('Bringing its history over: 120 of 300 channels')
      await shot(p, `${size}-5-together`)
      now.say = side('step', 'off')
      await expect.poll(() => weather.locator('.settings-item-note').textContent(), { timeout: 15_000 }).toBe('Discord side is not running')
      await shot(p, `${size}-6-off`)
      const back = await press(weather, 'Start')
      await expect.poll(() => weather.locator('.settings-item-note').textContent()).toBe('In step with Discord')
      await back()
      await press(garden, 'Stop')
      await shot(p, `${size}-7-stop`)
      await p.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click()
      await expect.poll(() => row.locator('.settings-item-note').textContent()).toBe('Starting your own Kimaki on Discord again.')
      expect(asked).toEqual(['POST {"copy":true}', 'PATCH {}', 'DELETE'])
      now.say = { ...NOW, here: false }
      await expect.poll(() => row.locator('.settings-item-note').textContent()).toBe(`Open Vocorum on Studio to move.${size === 'phone' ? '' : ' 2 servers, 412 threads there.'}`)
      expect(await row.getByRole('button').count()).toBe(0)
    } finally {
      await p.context().close()
    }
  }, 90_000)

test.skipIf(!behaviour)('where only one answer can be had there is no question: Move can be pressed at once', async () => {
  const p = await f.page('desktop'), now = { say: { ...NOW, found: { ...NOW.found!, without: false } } }
  try {
    const asked = await hub(p, now), content = await open(p, 'desktop')
    await content.locator('[data-check="discord-move"]').getByRole('button', { name: 'Move' }).click()
    const sheet = p.getByRole('dialog', { name: 'Move from Discord' })
    await sheet.getByText('What you write in Vocorum goes to Discord too, pasted passwords included.').waitFor()
    expect(await sheet.getByRole('radio').count()).toBe(0)
    await shot(p, 'one-answer')
    await sheet.getByRole('button', { name: 'Move', exact: true }).click()
    await expect.poll(() => asked).toEqual(['POST {"copy":true}'])
  } finally {
    await p.context().close()
  }
}, 60_000)
