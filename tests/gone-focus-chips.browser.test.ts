// A chip, an attachment or a tag that goes while it holds the keyboard: the focus goes to its row of
// chips (live-rows.ts), or to the field around it when the row goes with its last one; never to the
// next chip (a key still down would remove it too) and never to the page.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { goneBy, where } from './gone-focus-kit.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const desktop = () => f.page({ width: 1440, height: 900 }, { theme: 'dark' })
const attach = async (p: Page, names: string[]) => {
  for (const name of names) await p.locator('.footer .composer input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(`${name} bytes`) })
}

test.skipIf(!ready)('the composer: an attachment removed by the keyboard gives the focus to the attachments', async () => {
  const p = await desktop()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await attach(p, ['alpha.txt', 'beta.txt'])
    const tiles = p.locator('.upload-tiles > li')
    await expect.poll(() => tiles.count()).toBe(2)
    expect(await goneBy(p, tiles.first().getByRole('button', { name: 'Remove Attachment' }), tiles, 1)).toBe('list upload-tiles')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the composer on a phone: a thumbnail removed by the keyboard gives the focus to the row; one removed by a finger moves nothing', async () => {
  const p = await f.page('phone', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await attach(p, ['alpha.txt', 'beta.txt', 'gamma.txt'])
    const thumbs = p.locator('.upload-row > li:not(.leaving)')
    await expect.poll(() => thumbs.count()).toBe(3)
    expect(await goneBy(p, p.getByRole('button', { name: 'Remove alpha.txt' }), thumbs, 2)).toBe('list upload-row')
    await p.getByRole('button', { name: 'Remove beta.txt' }).tap()
    await expect.poll(() => thumbs.count()).toBe(1)
    await p.waitForTimeout(150)
    expect(await where(p)).not.toMatch(/^list /)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('search filters: a chip removed by the keyboard gives the focus to its chips, the last one to its field, never to the next chip', async () => {
  const p = await desktop()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+f')
    await p.getByRole('button', { name: 'Filters', exact: true }).click()
    const dialog = p.getByRole('dialog', { name: 'Filters' })
    const has = dialog.locator('#filter-has')
    await has.selectOption('link')
    await has.selectOption('file')
    const chips = dialog.locator('.search-filter-picks > button')
    await expect.poll(() => chips.count()).toBe(2)
    expect(await goneBy(p, dialog.getByRole('button', { name: 'Remove Link' }), chips, 1)).toBe('list search-filter-picks')
    expect(await goneBy(p, dialog.getByRole('button', { name: 'Remove File' }), chips, 0)).toBe('list search-filter-field')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)("a member's roles: a role removed by the keyboard gives the focus to the roles, the last one too, never to the next role", async () => {
  const p = await desktop()
  const id = '311', guild = f.demo.website.guildId
  const user = { id, username: 'Avery', avatar: null }
  try {
    await p.route('**/client/state', async (r) => {
      const response = await wholeState(r)
      const state = await response.json()
      if (state.members?.[guild]) {
        state.users.push(user)
        state.members[guild].push({ user_id: id, roles: ['312', '313'] })
        state.roles[guild].push({ id: '312', name: 'Reviewer', position: 1, permissions: '0' }, { id: '313', name: 'Writer', position: 2, permissions: '0' })
      }
      await r.fulfill({ response, json: state })
    })
    await p.route(`**/client/guilds/${guild}/members/${id}/roles`, (r) => r.fulfill({ json: { user_id: id, roles: (r.request().postDataJSON() as { roles: string[] }).roles } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    await p.getByRole('dialog', { name: 'Server settings' }).getByRole('button', { name: 'Members', exact: true }).click()
    const chips = p.locator('.settings-member', { hasText: 'Avery' }).locator('.settings-chip')
    await expect.poll(() => chips.count()).toBe(2)
    expect(await goneBy(p, p.getByRole('button', { name: 'Remove Reviewer from Avery' }), chips, 1)).toBe('list settings-chips')
    expect(await goneBy(p, p.getByRole('button', { name: 'Remove Writer from Avery' }), chips, 0)).toBe('list settings-chips')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!ready)('the status menu: Clear Custom Status pressed by the keyboard gives the focus to its line', async () => {
  const p = await desktop()
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    expect(await p.evaluate(async () => (await fetch('/client/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ custom_status: { text: 'Out for lunch' } }) })).status)).toBeLessThan(300)
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: /^Status:/ }).click()
    const clear = p.getByRole('button', { name: 'Clear Custom Status' })
    await clear.waitFor()
    expect(await goneBy(p, clear, clear, 0)).toBe('list status-custom')
  } finally { await p.context().close() }
}, 60_000)
