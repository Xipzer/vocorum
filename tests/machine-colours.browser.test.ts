// A machine is the Discord bot its agent posts as there (machine_bots): in the member list it is one
// member, not the machine and again its bot, and it takes that bot's colour: its role's where it has
// one (as Discord colours the bot), else the colour the hub owner chose for the machine. Its messages
// take the same colour. COLOUR_SHOTS=<dir> takes stills of the member list in both themes.

import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

const BOT = '960000000000000077'
let f: Fold
let roleId: string

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const twin = f.hub.twin
  const guildId = f.hub.options.config.guildId
  // The demo machine's Discord bot, imported into the server with its managed red role.
  await twin.mirrorUser({ id: BOT, username: 'Workstation PC', bot: true })
  await twin.mirrorMember({ guildId, userId: BOT })
  roleId = (await twin.createRole({ guildId, name: 'Workstation PC', color: 0xff0000 })).id
  await twin.prisma.guildMember.update({ where: { guildId_userId: { guildId, userId: BOT } }, data: { roles: JSON.stringify([roleId]) } })
  await f.hub.mirror.machineBot('workstation', { discord_user_id: BOT, name: 'Workstation PC' })
  await f.demo.kimaki.send('Build finished.')
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const members = (p: Page) => p.locator('.side-panel .member').evaluateAll((all) => all.map((m) => {
  const b = m.querySelector('.member-line b') as HTMLElement
  return { name: b.textContent, color: getComputedStyle(b).color, away: m.classList.contains('away') }
}))
const openMembers = async (p: Page) => {
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header button[aria-label="Members"], .chat-header button[aria-label="Show Member List"]').first().click()
  await p.locator('.side-panel .member').first().waitFor()
}
const head = (p: Page) => p.locator('.message', { hasText: 'Build finished.' }).last().locator('.message-head .author, .message-head b, .message-head .name').first().evaluate((e) => [e.textContent, getComputedStyle(e).color])

for (const kind of ['role', 'machine']) for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`${kind} colour: a refused choice restores the saved swatch and hex, ${theme}`, async () => {
    const p = await f.page('desktop', { theme })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (kind === 'role') {
        await p.locator('.side-title').first().click()
        await p.getByRole('menuitem', { name: /Server Settings/ }).click()
        await p.locator('.settings-nav-item', { hasText: /^Roles$/ }).first().click()
        await p.getByRole('button', { name: 'Edit Workstation PC' }).click()
      } else {
        await p.locator('.user-audio').getByRole('button', { name: 'Open settings' }).click()
        await p.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
        await p.getByRole('button', { name: 'Workstation PC: change colour' }).click()
      }
      const choice = p.getByRole('group', { name: kind === 'role' ? 'Role Colour' : 'Workstation PC colour', exact: true })
      const field = choice.getByLabel(/: hex$/)
      const saved = await field.inputValue()
      const target = kind === 'role' ? `**/client/guilds/*/roles/${roleId}` : '**/client/machines/workstation/color'
      let release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      const writes: (number | null)[] = []
      await p.route(target, async route => {
        const attempt = writes.push(route.request().postDataJSON().color)
        if (attempt === 2) await held
        if (attempt <= 2 || attempt === 4) return route.fulfill({ status: 409, json: { error: 'Colour not saved' } })
        return route.fallback()
      })
      const pick = choice.getByRole('button', { name: '#9b59b6' })
      await pick.click()
      await p.locator('.settings-layer [role=alert]').waitFor()
      expect.soft(await field.inputValue()).toBe(saved)
      expect(await pick.getAttribute('aria-pressed')).toBe('false')

      // Hold a retry while choosing a custom colour. The older refusal cannot
      // clear the newer selection, or put its error back beside a successful save.
      await pick.click()
      await expect.poll(() => writes.length).toBe(2)
      try {
        await choice.getByRole('button', { name: '#1abc9c' }).click()
        await field.fill('b500ff')
        expect(await field.inputValue()).toBe('b500ff')
        expect(writes).toEqual([0x9b59b6, 0x9b59b6])
      } finally { release() }
      await expect.poll(() => writes.length).toBe(3)
      await expect.poll(() => choice.getAttribute('aria-busy')).toBe('false')
      expect(writes).toEqual([0x9b59b6, 0x9b59b6, 0xb500ff])
      expect(await field.inputValue()).toBe('b500ff')
      expect(await p.locator('.settings-layer [role=alert]').count()).toBe(0)
      const reset = choice.getByRole('button', { name: 'Default colour' })
      await reset.click()
      await p.locator('.settings-layer [role=alert]').waitFor()
      expect(await field.inputValue()).toBe('b500ff')
      expect(await choice.locator('.colour-swatch.custom.on').count()).toBe(1)
      if (saved) await field.fill(saved)
      else await reset.click()
      await expect.poll(() => choice.getAttribute('aria-busy')).toBe('false')
      expect(writes.slice(3)).toEqual(kind === 'role' ? [0, 0xff0000] : [null, null])
      expect(await field.inputValue()).toBe(saved)
      expect(await p.locator('.settings-layer [role=alert]').count()).toBe(0)
    } finally { await p.context().close() }
  })
}

test.skipIf(!ready)('a machine and its Discord bot are one member, in the bot\'s role colour; its messages too; the owner can colour a machine without a role', async () => {
  const p = await f.page('desktop')
  try {
    await openMembers(p)
    await expect.poll(async () => (await members(p)).filter((m) => m.name === 'Workstation PC').length, { timeout: 5000 }).toBe(1)
    const row = (await members(p)).find((m) => m.name === 'Workstation PC')!
    expect([row.color, row.away]).toEqual(['rgb(255, 0, 0)', false])
    expect(await head(p)).toEqual(['Workstation PC', 'rgb(255, 0, 0)'])
    if (process.env['COLOUR_SHOTS']) for (const theme of ['vocorum', 'dark']) {
      await p.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
      await p.waitForTimeout(200)
      await p.locator('.side-panel').first().screenshot({ path: path.join(process.env['COLOUR_SHOTS'], `members-${theme}.png`) })
    }
    // Without its role, the machine takes the colour the owner gives it, everywhere at once.
    await f.hub.twin.prisma.guildMember.update({ where: { guildId_userId: { guildId: f.hub.options.config.guildId, userId: BOT } }, data: { roles: '[]' } })
    const put = await p.evaluate(() => fetch('/client/machines/workstation/color', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ color: 0xb500ff }) }).then((r) => r.status))
    expect(put).toBe(200)
    await p.reload()
    await p.locator('.side-panel .member').first().waitFor()
    await expect.poll(async () => (await members(p)).find((m) => m.name === 'Workstation PC')?.color, { timeout: 5000 }).toBe('rgb(181, 0, 255)')
    expect(await head(p)).toEqual(['Workstation PC', 'rgb(181, 0, 255)'])
    // Settings, Devices: the machine's colour is there to change.
    expect(await p.evaluate(() => fetch('/client/state').then((r) => r.json()).then((s) => s.machine_bots.workstation.color))).toBe(0xb500ff)
  } finally {
    await p.context().close()
  }
}, 90_000)

test.skipIf(!ready)('a role\'s colour is chosen as on Discord: default, custom, twenty swatches and the hex', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.side-title').first().click()
    await p.getByRole('menuitem', { name: /Server Settings/ }).click()
    await p.locator('.settings-nav-item', { hasText: /^Roles$/ }).first().click()
    await p.getByRole('button', { name: 'Edit Workstation PC' }).click()
    const choice = p.getByRole('group', { name: 'Role colour' })
    await choice.waitFor()
    expect(await choice.locator('.colour-grid .colour-swatch').count()).toBe(20)
    // The twenty stand beside the two large ones, not half the window away.
    expect(await choice.evaluate((el) => el.querySelector('.colour-grid')!.getBoundingClientRect().left - el.querySelector('.colour-big')!.getBoundingClientRect().right)).toBe(12)
    // The bot's role is red: none of Discord's twenty, so the custom swatch is the chosen one.
    expect(await choice.getByLabel('Role colour: hex').inputValue()).toBe('ff0000')
    expect(await choice.locator('.colour-swatch.custom.on').count()).toBe(1)
    const colour = () => p.evaluate((id) => fetch('/client/state').then((r) => r.json()).then((s) => (Object.values(s.roles) as Array<Array<{ id: string; color: number }>>).flat().find((r) => r.id === id)?.color), roleId)
    await choice.getByRole('button', { name: '#9b59b6' }).click()
    await expect.poll(colour).toBe(0x9b59b6)
    expect(await choice.getByRole('button', { name: '#9b59b6' }).getAttribute('aria-pressed')).toBe('true')
    const field = choice.getByLabel('Role colour: hex')
    await field.fill('b500ff')
    await expect.poll(colour).toBe(0xb500ff)
    if (process.env['COLOUR_SHOTS']) for (const theme of ['vocorum', 'dark']) {
      await p.evaluate((t) => { if (t === 'dark') document.documentElement.dataset['theme'] = 'dark'; else delete document.documentElement.dataset['theme'] }, theme)
      await p.waitForTimeout(200)
      await p.locator('.settings-item', { has: choice }).screenshot({ path: path.join(process.env['COLOUR_SHOTS'], `role-colour-${theme}.png`) })
    }
    await choice.getByRole('button', { name: 'Default colour' }).click()
    await expect.poll(colour).toBe(0)
  } finally {
    await p.context().close()
  }
}, 90_000)

// A name in a line of the chat is in the colour the message head gives it: who a reply is to, who
// pinned (and every other system row, which writes its names the same way). (They were plain: only the
// head, and "used /command", took the colour.)
test.skipIf(!ready)('in the chat, a name in a reply line and in system rows is in the colour the message head gives it', async () => {
  const first = await f.demo.kimaki.send('The build is green.')
  await first.reply('Replying to my own report.')
  await first.pin()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.message.system:has-text("pinned")').last().waitFor()
    const [name, colour] = await p.locator('.message', { hasText: 'The build is green.' }).last().locator('.message-head .author, .message-head b, .message-head .name').first().evaluate((e) => [e.textContent, getComputedStyle(e).color])
    expect(colour).toMatch(/^rgb\((255, 0, 0|181, 0, 255)\)$/)
    const named = (row: string) => p.locator(row).last().locator('strong').first().evaluate((e) => [e.textContent, getComputedStyle(e).color])
    expect(await named('.message .reply-preview:not(.interaction):not(.missing)')).toEqual([name, colour])
    expect(await named('.message.system:has-text("pinned")')).toEqual([name, colour])
  } finally {
    await p.context().close()
  }
}, 90_000)
