// Three of Discord's small ones: Ctrl+Shift+E in the open Inbox marks its top entry read
// (KEY0099), a bookmark in the Inbox has Remind me (FIN0042), and Server settings, Members has
// a search field (SET0098). FOLD_SHOTS takes the bookmark row and the members search in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, shots, stage, startFold, still, stills, type Fold } from './fold-kit.ts'
import { NO_CHAT, wholeState } from './helpers.ts'

let f: Fold
let marked: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // A device's first window reads everything there is: what is sent after it is unread.
  const first = await f.page('desktop')
  await f.go(first, NO_CHAT)
  await first.context().close()
  marked = (await f.demo.website.send('The ferry timetable for the islands.')).id
  await f.demo.kimaki.send(`<@${f.owner}> the lighthouse survey is ready.`)
  await f.hub.search.flush()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function inbox(p: Page) {
  await f.go(p, NO_CHAT)
  await p.locator('.user-panel > .inbox-button').click()
  await p.locator('.inbox-panel').waitFor()
}
const bookmark = (p: Page) => p.evaluate(([c, m]) => fetch(`/client/bookmarks/${c}/${m}`, { method: 'PUT' }).then((r) => r.status), [f.demo.website.id, marked] as const)

test.skipIf(!behaviour)('Ctrl+Shift+E in the open Inbox marks its top entry read', async () => {
  const p = await f.page('desktop')
  try {
    await inbox(p)
    // For you: the top entry first. The demo session waits on a question, so its Needs you alert
    // heads the tab; one press reads it and leaves the mention unread, the next reads the mention.
    const mention = p.locator('.inbox-panel .mention-row', { hasText: 'lighthouse survey' })
    const alert = p.locator('.inbox-panel .inbox-alert')
    await expect.poll(() => mention.getAttribute('class')).toContain('unread')
    await alert.first().waitFor()
    await p.keyboard.press('Control+Shift+E')
    await expect.poll(() => alert.count()).toBe(0)
    expect(await mention.getAttribute('class')).toContain('unread')
    await p.keyboard.press('Control+Shift+E')
    await expect.poll(() => mention.getAttribute('class')).not.toContain('unread')
    // Unreads: the top chat goes from the list.
    await p.getByRole('tab', { name: /Unreads/ }).click()
    const chats = p.locator('.inbox-panel .unread-chat')
    await chats.first().waitFor()
    const before = await chats.evaluateAll((all) => all.map((c) => c.getAttribute('aria-label')))
    await p.keyboard.press('Control+Shift+E')
    await expect.poll(() => chats.evaluateAll((all) => all.map((c) => c.getAttribute('aria-label')))).toEqual(before.slice(1))
    // Shut, it does nothing (Ctrl+E stays the emoji picker's).
    await p.keyboard.press('Escape')
    await p.locator('.inbox-panel').waitFor({ state: 'detached' })
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('a bookmark in the Inbox has Remind me, which sets a reminder about that message', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, NO_CHAT)
    expect(await bookmark(p)).toBeLessThan(300)
    await p.reload()
    await inbox(p)
    const row = p.locator('.reminder-row', { hasText: 'ferry timetable', has: p.getByRole('button', { name: 'Remove bookmark' }) })
    await row.getByRole('button', { name: 'Remind me' }).click()
    // The menu's first time, whatever the day (on a Sunday Tomorrow and Next week are one).
    await p.locator('.sheet-item').first().click()
    // It is a reminder about that message, listed under Reminders above.
    const made = () => p.evaluate(() => fetch('/client/schedules').then((r) => r.json()).then((s) => s.schedules.map((x: { kind: string; message_id: string | null }) => `${x.kind}:${x.message_id}`)))
    await expect.poll(made).toContain(`reminder:${marked}`)
    // Listed under Reminders above, with the message's words at once (its chat is not open).
    await p.locator('.reminder-row', { hasText: 'ferry timetable', hasNot: p.getByRole('button', { name: 'Remove bookmark' }) }).waitFor()
  } finally {
    await p.context().close()
  }
}, 60_000)

async function members(p: Page) {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
  const layer = p.getByRole('dialog', { name: 'Server settings' })
  await layer.locator('.settings-nav-item', { hasText: /^Members$/ }).click()
  return layer
}

test.skipIf(!ready)('a delayed server save never follows the selection into a newly created server', async () => {
  const garden = await f.hub.store.addGuild('Garden')
  await f.hub.reload()
  const p = await f.page('desktop')
  const first = Promise.withResolvers<void>()
  const writes: string[] = []
  try {
    await p.route('**/client/guilds/*', async r => {
      const name = r.request().postDataJSON().name
      const id = new URL(r.request().url()).pathname.split('/').pop()
      writes.push(`${id}:${name}`)
      await first.promise
      await r.fulfill({ json: { id, name } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    const field = p.getByRole('textbox', { name: 'Server name' })
    await field.fill('First rename')
    await field.press('Enter')
    await expect.poll(() => writes.length).toBe(1)
    await field.fill('Final rename')
    await p.evaluate(async id => {
      const s = await (await fetch('/client/state')).json()
      localStorage.setItem(`guild:${s.bot.id}:${s.device.id}:${s.me.id}`, id)
    }, garden.id)
    f.hub.events.send('ACCESS_CHANGED', { guild_id: garden.id })
    await expect.poll(() => field.inputValue()).toBe('Garden')
    first.resolve()
    await expect.poll(() => writes.length).toBe(2)
    expect(writes).toEqual([`${f.demo.website.guildId}:First rename`, `${f.demo.website.guildId}:Final rename`])
    expect(await field.inputValue()).toBe('Garden')
  } finally { first.resolve(); await p.context().close() }
})

test.skipIf(!ready)('server rename keeps queued edits with their server and stops on revoked access', async () => {
  const p = await f.page('desktop')
  const first = Promise.withResolvers<void>()
  const guild = f.demo.website.guildId
  let manage = true
  const names: string[] = []
  try {
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      for (const g of state.guilds ?? []) if (g.id === guild) Object.assign(g, { owner_id: '201', permissions: manage ? '32' : '0' })
      await r.fulfill({ response, json: state })
    })
    await p.route('**/client/guilds/*', async r => {
      const name = r.request().postDataJSON().name
      names.push(`${new URL(r.request().url()).pathname}:${name}`)
      await first.promise
      await r.fulfill({ json: { id: guild, name } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    const field = p.getByRole('textbox', { name: 'Server name' })
    await field.fill('Original edit')
    await field.press('Enter')
    await expect.poll(() => names.length).toBe(1)
    await field.fill('Keep draft')
    await field.press('Enter')
    manage = false
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await expect.poll(() => field.isDisabled()).toBe(true)
    const reply = p.waitForResponse('**/client/guilds/*')
    first.resolve()
    await (await reply).finished()
    manage = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await expect.poll(() => field.isEnabled()).toBe(true)
    expect.soft(names).toEqual([`/client/guilds/${guild}:Original edit`])
    expect(await field.inputValue()).toBe('Keep draft')
    await field.press('Enter')
    await expect.poll(() => names.length).toBe(2)
    expect(names[1]).toBe(`/client/guilds/${guild}:Keep draft`)
  } finally { first.resolve(); await p.context().close() }
})

test.skipIf(!ready)('on an older hub, channel privacy does not continue a staged override after Manage Roles is lost', async () => {
  const p = await f.page('desktop')
  const first = Promise.withResolvers<void>()
  const id = f.demo.website.id
  const targets: string[] = []
  let allowed = true
  try {
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      // The hub sets it in one request now; one from before takes two, and the second can be too late.
      state.features = state.features?.filter((x: string) => x !== 'private-channel')
      for (const c of state.channels ?? []) if (c.id === id) c.permissions = allowed ? '268436496' : '1040'
      await r.fulfill({ response, json: state })
    })
    await p.route('**/client/channels/*/permissions/*', async r => {
      targets.push(new URL(r.request().url()).pathname)
      await first.promise
      await r.fulfill({ json: { channel_id: id, permission_overwrites: [] } })
    })
    await f.go(p, `#/c/${id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    const layer = p.locator('.settings-layer')
    await layer.getByRole('button', { name: 'Channels', exact: true }).click()
    await layer.getByRole('button', { name: 'Edit website', exact: true }).click()
    const permissions = layer.getByRole('button', { name: 'Permissions', exact: true })
    await permissions.click()
    await layer.getByRole('switch', { name: 'Private channel' }).click()
    await expect.poll(() => targets.length).toBe(1)
    allowed = false
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await permissions.waitFor({ state: 'detached' })
    const reply = p.waitForResponse('**/client/channels/*/permissions/*')
    first.resolve()
    await (await reply).finished()
    allowed = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await permissions.waitFor()
    expect(targets).toEqual([`/client/channels/${id}/permissions/${f.owner}`])
  } finally { first.resolve(); await p.context().close() }
})

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum','dark']) {
  test.skipIf(!ready)(`private creation submits once and output selection retries, ${size} ${theme}`, async () => {
    const p = await f.page(size, { theme })
    const first = Promise.withResolvers<void>()
    const writes: string[] = []
    const guild = f.demo.website.guildId
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size === 'phone') {
        await p.getByRole('button', { name: 'Channels' }).first().tap()
        await p.locator('.user-panel-me').tap()
        await p.locator('.profile-dock button').tap()
      } else {
        await p.locator('.side-title').click()
        await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      }
      const layer = p.locator('.settings-layer')
      const nav = layer.locator('.settings-nav-item, .settings-phone-row')
      await nav.filter({ hasText: /^Channels$/ }).click()
      await p.route('**/client/guilds/*/channels', async r => {
        const body = r.request().postDataJSON()
        writes.push(new URL(r.request().url()).pathname)
        if (writes.length === 1) await first.promise
        if (writes.length === 1 && body.type === 4) return r.fulfill({ status: 503, json: { error: 'Retry category' } })
        await r.continue()
      })
      await layer.getByRole('button', { name: 'Create Category' }).click()
      const form = p.locator('.modal.create-channel')
      const name = form.getByRole('textbox')
      const create = form.getByRole('button', { name: /^Create/ })
      await name.fill(`Private ${theme} ${size}`)
      await form.getByRole('switch').click()
      await create.click()
      await expect.poll(() => writes.length).toBe(1)
      await form.evaluate(el => (el as HTMLFormElement).requestSubmit())
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${size}-${theme}-category.png`, animations: 'disabled' })
      first.resolve()
      await form.getByRole('alert').waitFor()
      expect.soft(writes).toEqual([`/client/guilds/${guild}/channels`])
      expect(await name.inputValue()).toBe(`Private ${theme} ${size}`)
      expect(await form.getByRole('switch').getAttribute('aria-checked')).toBe('true')
      const category = p.waitForResponse('**/client/guilds/*/channels')
      await create.click()
      const created = await (await category).json()
      expect(created.permission_overwrites).toEqual(expect.arrayContaining([expect.objectContaining({ id: guild, deny: '1024' }), expect.objectContaining({ id: f.owner, allow: '1024' })]))
      await form.waitFor({ state: 'detached' })
      await layer.getByRole('button', { name: 'Create Channel' }).click()
      await name.fill(`test-${theme}-${size}`)
      await form.getByRole('combobox', { name: 'Category' }).selectOption(created.id)
      await form.getByRole('switch').click()
      const channel = p.waitForResponse('**/client/guilds/*/channels')
      await create.click()
      const made = await (await channel).json()
      expect(made.parent_id).toBe(created.id)
      expect(made.permission_overwrites).toEqual(expect.arrayContaining([expect.objectContaining({ id: guild, deny: '1024' }), expect.objectContaining({ id: f.owner, allow: '1024' })]))
      await form.waitFor({ state: 'detached' })
      // On a phone the row itself opens it.
      await (size === 'phone' ? layer.locator('.settings-channel-group [data-row]', { hasText: 'website' }) : layer.getByRole('button', { name: 'Edit website', exact: true })).click()
      await (size === 'phone' ? layer.locator('.settings-behind .settings-item') : nav).filter({ hasText: /^Output view$/ }).click()
      const output = layer.getByRole('radiogroup', { name: 'Output view' })
      const calls: string[] = []
      await p.route('**/client/channels/*/output', async r => {
        calls.push(new URL(r.request().url()).pathname)
        await r.fulfill(calls.length === 1 ? { status: 409, json: { error: 'Retry output' } } : { json: {} })
      })
      const response = p.waitForResponse('**/client/channels/*/output')
      await output.getByText('Output feed', { exact: true }).click()
      await (await response).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (stage) await p.screenshot({ path: `${shots}/${stage}-${size}-${theme}-output.png`, animations: 'disabled' })
      expect(await output.getByRole('radio', { name: /Conversation/ }).isChecked()).toBe(true)
      await output.getByText('Output feed', { exact: true }).click()
      await expect.poll(() => calls.length).toBe(2)
      await expect.poll(() => output.getByRole('radio', { name: /Output feed/ }).isChecked()).toBe(true)
      expect(new Set(calls)).toEqual(new Set([`/client/channels/${f.demo.website.id}/output`]))
    } finally { first.resolve(); await p.context().close() }
  })
}

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!behaviour)(`Roles and Members agree on rank and revoked permissions, ${size} ${theme}`, async () => {
  const p = await f.page(size, { theme, 'developer-mode': '1' })
  const writes: string[] = []
  p.on('request', (r) => { if (['DELETE', 'PATCH'].includes(r.method())) writes.push(r.method()) })
  let manage = true
  try {
    await p.route('**/client/state', async (route) => {
      const response = await wholeState(route)
      const state = await response.json()
      state.roles ??= {}
      state.members ??= {}
      state.users ??= []
      const id = state.guild.id
      state.hub_owner = false
      for (const guild of [state.guild, ...(state.guilds ?? [])]) {
        if (guild.id === id) Object.assign(guild, { owner_id: '101', permissions: manage ? '268435488' : '0' })
      }
      state.roles[id] = [
        { id: '201', position: 3, name: 'Managers', permissions: '268435488' },
        { id: '202', position: 2, name: 'Publishers', permissions: '8' },
        { id: '203', position: 1, name: 'Readers', permissions: '0' },
        { id: '204', position: 1, name: 'Incomplete' },
      ]
      state.members[id] = [{ user_id: state.me.id, roles: ['201'] }]
      for (const [idText, username, roles] of [['101', 'Founder', []], ['102', 'Peer', ['201']], ['103', 'Junior', []], ['104', 'Unknown', ['missing']]] as const) {
        state.users.push({ id: idText, username })
        state.members[id].push({ user_id: idText, roles })
      }
      await route.fulfill({ response, json: state })
    })
    if (size === 'phone') {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
      await p.locator('.settings-phone-row', { hasText: /^Members$/ }).tap()
    } else await members(p)
    const layer = p.locator('.settings-layer'), phone = size === 'phone', behind = layer.locator('.settings-behind > .behind')
    // On a phone what can be done with a person or a role stands on the page behind its row.
    const open = async (name: string) => { if (phone) { await layer.locator('.settings-item', { hasText: name }).first().tap(); await behind.waitFor() } }
    const back = async () => { if (phone) { await behind.locator('.settings-phone-head').getByRole('button', { name: 'Back' }).tap(); await behind.waitFor({ state: 'detached' }) } }
    await layer.getByText('Junior', { exact: true }).first().waitFor()
    await open('Unknown')
    expect.soft(await layer.getByLabel('Add a role to Unknown').count()).toBe(0)
    await back()
    await open('Junior')
    await layer.getByLabel('Add a role to Junior').waitFor()
    expect.soft(await layer.getByLabel('Add a role to Junior').locator('option[value="204"]').count()).toBe(0)
    const junior = phone ? behind : layer.locator('.settings-member', { hasText: 'Junior' })
    expect.soft(await layer.locator('.settings-member .danger, .settings-member .soft-danger').count()).toBe(0)
    if (!phone) await junior.getByRole('button', { name: 'More for Junior' }).click()
    await (phone ? behind.getByRole('button', { name: 'Remove from Server' }) : p.getByRole('menuitem', { name: 'Remove from Server', exact: true })).click()
    await junior.getByRole('alertdialog').waitFor()
    const oldRemove = await junior.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).elementHandle()
    manage = false
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await layer.getByLabel('Add a role to Junior').waitFor({ state: 'detached' })
    expect.soft(await junior.getByRole('alertdialog').count()).toBe(0)
    manage = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await layer.getByLabel('Add a role to Junior').waitFor()
    expect.soft(await junior.getByRole('alertdialog').count()).toBe(0)
    await oldRemove!.evaluate((el) => (el as HTMLElement).click())
    await back()
    for (const name of ['Peer', 'Founder']) {
      await open(name)
      expect(await layer.getByLabel(`Add a role to ${name}`).count()).toBe(0)
      await back()
    }
    if (phone) await layer.locator('.settings-phone-head').getByRole('button', { name: 'Back' }).tap()
    await layer.locator('.settings-nav-item, .settings-phone-row', { hasText: /^Roles$/ }).click()
    const row = layer.locator(phone ? '.settings-item' : '.settings-channel', { hasText: 'Publishers' })
    await row.click({ button: 'right' })
    await p.getByText('Copy Role ID', { exact: true }).first().waitFor()
    const removeRole = p.locator('.sheet-item, [role="menuitem"]', { hasText: /^Delete$/ })
    await removeRole.waitFor()
    manage = false
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await removeRole.waitFor({ state: 'detached' })
    manage = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await expect.poll(() => layer.getByRole('button', { name: 'Create role' }).isEnabled()).toBe(true)
    expect.soft(await removeRole.count()).toBe(0)
    if (!await p.getByText('Copy Role ID', { exact: true }).count()) await row.click({ button: 'right' })
    expect(await p.getByText('Duplicate', { exact: true }).count()).toBe(0)
    await p.locator('.sheet-item, [role="menuitem"]', { hasText: /^Edit$/ }).click()
    await expect.poll(() => layer.getByRole('textbox', { name: 'Role name' }).inputValue()).toBe('Publishers')
    expect(await layer.getByLabel('Add a member to this role').count()).toBe(0)
    if (phone) await back()
    else await layer.locator('.settings-back').click()
    await (phone ? layer.locator('.settings-item', { hasText: 'Readers' }) : layer.getByRole('button', { name: 'Edit Readers', exact: true })).click()
    const add = layer.getByLabel('Add a member to this role')
    await add.waitFor()
    expect(await add.locator('option').evaluateAll((options) => options.map((o) => o.getAttribute('value')).sort())).toEqual(['', '103', f.owner].sort())
    await layer.locator('.button, .act').and(layer.getByRole('button', { name: 'Delete Role', exact: true })).click()
    await layer.getByRole('alertdialog').waitFor()
    const field = layer.getByRole('textbox', { name: 'Role name' })
    await field.fill('Draft name')
    manage = false
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await expect.poll(() => field.isDisabled()).toBe(true)
    expect(await layer.getByRole('alertdialog').count()).toBe(0)
    manage = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await expect.poll(() => field.isEnabled()).toBe(true)
    expect(await layer.getByRole('alertdialog').count()).toBe(0)
    expect(await field.inputValue()).toBe('Draft name')
    expect(writes).toEqual([])
  } finally {
    await p.context().close()
  }
})

test.skipIf(!behaviour)('Server settings, Members: a search field keeps the members whose name matches', async () => {
  const p = await f.page('desktop')
  try {
    const layer = await members(p)
    const rows = layer.locator('.settings-content .settings-list').last().locator(':scope > *')
    await rows.first().waitFor()
    const all = await rows.count()
    const search = layer.getByRole('searchbox', { name: 'Search members' })
    await search.fill('owner')
    await expect.poll(() => rows.count()).toBeLessThan(all + 1)
    expect(await rows.first().innerText()).toMatch(/owner/i)
    await search.fill('zzzz')
    await layer.getByText('No members match.').waitFor()
    expect(await rows.count()).toBe(0)
    await search.fill('')
    await expect.poll(() => rows.count()).toBe(all)
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the bookmark row and the members search, ${theme} theme`, async () => {
    const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
    try {
      await f.go(p, NO_CHAT)
      await bookmark(p)
      await p.reload()
      await inbox(p)
      const row = p.locator('.reminder-row', { hasText: 'ferry timetable', has: p.getByRole('button', { name: 'Remove bookmark' }) })
      await row.hover()
      await still(p, `batch8-bookmark-${theme}`)
      await p.keyboard.press('Escape')
      const layer = await members(p)
      await layer.getByRole('searchbox', { name: 'Search members' }).fill('own')
      await still(p, `batch8-members-search-${theme}`)
    } finally {
      await p.context().close()
    }
  }, 90_000)
