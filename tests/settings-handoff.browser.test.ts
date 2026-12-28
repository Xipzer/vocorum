import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { openDashboardTab } from './dashboard-tab.ts'
import { wholeState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!ready)('Private channel is one request: closing the page after it leaves both rules, and nothing says Private before', async () => {
  const p = await f.page('desktop')
  const { id: channel, guildId: guild } = f.demo.website
  const held = Promise.withResolvers<void>()
  const writes: string[] = []
  const rules = async () => (await f.hub.store.overwrites()).get(channel) ?? []
  const before = await rules()
  try {
    await p.route(`**/client/channels/${channel}/**`, async r => {
      if (r.request().method() !== 'PUT') return r.continue()
      writes.push(r.request().url().split(channel)[1]!)
      await held.promise
      await r.continue()
    })
    const open = async () => {
      await f.go(p, `#/c/${channel}`)
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
      await p.locator('.settings-nav-item', { hasText: /^Channels$/ }).click()
      await p.getByRole('button', { name: 'Edit website', exact: true }).click()
      await p.locator('.settings-nav-item', { hasText: /^Permissions$/ }).click()
    }
    await open()
    const toggle = p.getByRole('switch', { name: 'Private channel' })
    await toggle.click()
    await expect.poll(() => writes).toEqual(['/private'])
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await p.evaluate(() => history.back())
    await p.locator('.settings-overwrites').waitFor({ state: 'detached' })
    held.resolve()
    await expect.poll(async () => (await rules()).map(o => [o.id, BigInt(o.allow) & 1024n, BigInt(o.deny) & 1024n]).sort()).toEqual([[f.owner, 1024n, 0n], [guild, 0n, 1024n]].sort())
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await open()
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true')
    await toggle.click()
    await expect.poll(async () => (await rules()).map(o => o.id)).toEqual([f.owner])
    expect(writes).toEqual(['/private', '/private'])
  } finally {
    held.resolve()
    await p.context().close()
    for (const o of await rules()) await f.hub.store.setOverwrite(channel, { id: o.id, remove: true })
    for (const o of before) await f.hub.store.setOverwrite(channel, o)
    f.hub.access.invalidate()
  }
}, 30_000)

// An older hub has no such request: access for him first, then @everyone's.
test.skipIf(!ready)('a departed permission subject cannot fall back to editing everyone, and with an older hub Back stops the second private write', async () => {
  const p = await f.page('desktop')
  const channel = f.demo.website.id, guild = f.demo.website.guildId
  const person = { id: '802', username: 'Sample' }
  const held = Promise.withResolvers<void>()
  const writes: string[] = []
  const path = `**/client/channels/${channel}/permissions/*`
  try {
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      state.features = state.features?.filter((name: string) => name !== 'private-channel')
      if (state.members?.[guild]) {
        state.users.push(person)
        state.members[guild].push({ user_id: person.id, roles: [] })
        state.channels.find((c: { id: string }) => c.id === channel).permission_overwrites = [{ id: person.id, type: 1, allow: '0', deny: '2048' }]
      }
      await r.fulfill({ response, json: state })
    })
    await p.route(path, async r => {
      const id = r.request().url().split('/').pop()!
      writes.push(id)
      await held.promise
      await r.fulfill({ json: { channel_id: channel, permission_overwrites: [{ id, ...r.request().postDataJSON() }] } })
    })
    await f.go(p, `#/c/${channel}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Channels$/ }).click()
    await p.getByRole('button', { name: 'Edit website', exact: true }).click()
    await p.locator('.settings-nav-item', { hasText: /^Permissions$/ }).click()
    const sample = p.locator('.settings-target', { hasText: 'Sample' })
    await sample.click()
    expect(await p.getByRole('radio', { name: 'Deny Send Messages', exact: true }).getAttribute('aria-checked')).toBe('true')
    f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id: guild, user: person })
    await sample.waitFor({ state: 'detached' })
    expect(await p.locator('.settings-target[aria-selected=true], .settings-tri').count()).toBe(0)
    const sent = p.waitForRequest(path)
    await p.getByRole('switch', { name: 'Private channel' }).click()
    await sent
    await p.evaluate(() => history.back())
    await p.locator('.settings-overwrites').waitFor({ state: 'detached' })
    const done = p.waitForResponse(path)
    held.resolve()
    await (await done).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(writes).toEqual([f.owner])
  } finally { held.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!ready)('an old role acknowledgement cannot restore a former membership or its picture', async () => {
  const p = await f.page('desktop')
  const held = Promise.withResolvers<void>()
  const id = '301', guild = f.demo.website.guildId, role = '302'
  const user = { id, username: 'Sample', avatar: 'old' }
  const path = `**/client/guilds/${guild}/members/${id}/roles`
  try {
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      if (state.members?.[guild]) {
        state.users.push(user)
        state.members[guild].push({ user_id: id, roles: [] })
        state.roles[guild].push({ id: role, name: 'Reviewer', position: 1, permissions: '0' })
      }
      await r.fulfill({ response, json: state })
    })
    await p.route(`**/client/avatars/${id}*`, r => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"/>' }))
    await p.route(path, async r => {
      await held.promise
      await r.fulfill({ json: { user_id: id, roles: [role] } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    await p.getByRole('dialog', { name: 'Server settings' }).getByRole('button', { name: 'Members', exact: true }).click()
    const row = p.locator('.settings-member', { hasText: 'Sample' })
    const pending = p.waitForRequest(path)
    await row.locator('select').selectOption(role)
    await pending
    f.hub.events.send('GUILD_MEMBER_REMOVE', { guild_id: guild, user })
    await row.waitFor({ state: 'detached' })
    f.hub.events.send('PRESENCE_UPDATE', { user_id: id, status: 'offline' })
    f.hub.events.send('GUILD_MEMBER_ADD', { guild_id: guild, user: { ...user, avatar: 'fresh' }, roles: [] })
    const picture = row.locator('img.avatar')
    await expect.poll(() => picture.getAttribute('src')).toContain('v=fresh')
    const reply = p.waitForResponse(path)
    held.resolve()
    await (await reply).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await picture.getAttribute('src')).toContain('v=fresh')
    expect(await row.locator('.role-chip').count()).toBe(0)
  } finally { held.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!ready)('Back keeps an unfinished status and timer, but Cancel discards them', async () => {
  const p = await f.page('desktop')
  const field = p.getByPlaceholder('Support has arrived!')
  const open = async () => {
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: /^Status:/ }).click()
    await p.locator('.status-custom button').first().click()
  }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await open()
    await field.fill('🌙 Sketching')
    await p.locator('.modal select').selectOption({ label: '30 minutes' })
    await p.evaluate(() => history.back())
    await field.waitFor({ state: 'detached' })
    await open()
    expect(await field.inputValue()).toBe('🌙 Sketching')
    expect(await p.locator('.modal option:checked').textContent()).toBe('30 minutes')
    await p.getByRole('button', { name: 'Cancel' }).click()
    await field.waitFor({ state: 'detached' })
    await open()
    expect(await field.inputValue()).toBe('')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!ready)('Back dismisses only the session confirmation; a pending bulk sign-out stops at an access change', async () => {
  const p = await f.page('desktop')
  const hold = Promise.withResolvers<void>()
  const requested: string[] = []
  let refreshed = false
  try {
    await p.route('**/client/devices', r => r.fulfill({ json: { devices: (refreshed ? ['Current', 'Replacement'] : ['Current', 'Tablet', 'Phone']).map((name, i) => ({
      id: String(100 + i), name, current: i === 0, open: false, online: true, created_at: Date.now(), last_seen_at: Date.now(), push: false,
    })) } }))
    await p.route('**/client/devices/*', async r => {
      if (r.request().method() !== 'DELETE') return r.abort()
      const id = r.request().url().split('/').pop()!
      requested.push(id)
      await hold.promise
      await r.fulfill({ json: { revoked: id, signed_out: false } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Devices$/ }).click()
    const bulk = p.getByRole('button', { name: 'Log Out All Other Devices' })
    const prompt = p.getByRole('alertdialog', { name: /^Log out/ })
    await bulk.click()
    await prompt.waitFor()
    await p.evaluate(() => history.back())
    await bulk.waitFor()
    expect(requested).toEqual([])
    await bulk.click()
    await prompt.getByRole('button', { name: 'Log Out' }).click()
    await expect.poll(() => requested).toEqual(['101'])
    refreshed = true
    f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.website.guildId })
    await p.getByText('Replacement', { exact: true }).waitFor()
    const reply = p.waitForResponse('**/client/devices/101')
    hold.resolve()
    await (await reply).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(requested).toEqual(['101'])
    expect(await p.getByText('Replacement', { exact: true }).count()).toBe(1)
  } finally { hold.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!ready)('two refused notification levels return to the last confirmed choice', async () => {
  const p = await f.page('desktop')
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>()
  const guild = f.demo.website.guildId
  try {
    await p.route(`**/client/notifications/${guild}`, async r => {
      const level = r.request().postDataJSON().level
      await (level === 'all' ? first : second).promise
      await r.fulfill({ status: 403, json: { error: `Denied: ${level}` } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Notifications$/ }).click()
    const levels = p.getByRole('radiogroup', { name: 'Server default' })
    f.hub.events.send('NOTIFICATION_SETTINGS_UPDATE', { scope_id: guild, level: 'mentions', muted_until: null })
    await f.hub.events.flush()
    const selected = () => levels.locator('input:checked').inputValue()
    await expect.poll(selected).toBe('mentions')
    const sending = p.waitForRequest(`**/client/notifications/${guild}`)
    await levels.getByText('All Messages', { exact: true }).click()
    await sending
    await levels.getByText('Nothing', { exact: true }).click()
    expect(await selected()).toBe('nothing')
    // The second level is sent once the first has answered, so the hub ends on the last click.
    const next = p.waitForRequest(r => r.url().endsWith(`/client/notifications/${guild}`) && r.postDataJSON().level === 'nothing')
    const refused = p.waitForResponse(`**/client/notifications/${guild}`)
    first.resolve()
    await (await refused).finished()
    await next
    expect(await selected()).toBe('nothing')
    second.resolve()
    await p.getByText('The notification setting was not changed. Denied: nothing', { exact: true }).waitFor()
    expect(await selected()).toBe('mentions')
  } finally { first.resolve(); second.resolve(); await p.context().close() }
}, 30_000)

test.skipIf(!ready)('an old avatar response cannot replace a newer picture or display name', async () => {
  const p = await f.page('desktop')
  const held = Promise.withResolvers<void>()
  const original = { id: f.owner, username: 'Viewer', global_name: 'Original', avatar: 'before' }
  try {
    await p.route('**/client/state', async r => {
      const response = await wholeState(r)
      const state = await response.json()
      if (state.users) Object.assign(state.users.find((u: { id: string }) => u.id === f.owner), original)
      await r.fulfill({ response, json: state })
    })
    await p.route(`**/client/avatars/${f.owner}*`, r => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5"/></svg>' }))
    await p.route('**/client/me/avatar', async r => {
      await held.promise
      await r.fulfill({ json: { user: { ...original, avatar: null } } })
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: 'User settings' }).click()
    const pending = p.waitForRequest('**/client/me/avatar')
    await p.getByRole('button', { name: 'Change Avatar' }).click()
    await p.getByRole('menuitem', { name: 'Remove Avatar' }).click()
    await pending
    f.hub.events.send('USER_UPDATE', { ...original, global_name: 'Updated', avatar: 'newer' })
    const image = p.locator('.settings-profile img.avatar')
    await expect.poll(() => image.getAttribute('src')).toContain('v=newer')
    const done = p.waitForResponse('**/client/me/avatar')
    held.resolve()
    await (await done).finished()
    await p.locator('.settings-layer [role=alert]').first().waitFor()
    expect(await p.locator('.settings-profile-name').textContent()).toContain('Updated')
    expect(await image.getAttribute('src')).toContain('v=newer')
    expect(await p.locator('.user-panel-me img.avatar').getAttribute('src')).toContain('v=newer')
  } finally { held.resolve(); await p.context().close() }
}, 30_000)

for (const theme of ['vocorum', 'dark']) test.skipIf(!ready)(`an unconfirmed display name survives Back until an explicit retry, ${theme}`, async () => {
  const p = await f.page('desktop', { theme })
  const writes: string[] = []
  const name = `Revised ${theme}`
  const open = async () => {
    await p.locator('.user-panel-me').click()
    await p.getByRole('button', { name: 'User settings' }).click()
  }
  try {
    await p.route('**/client/me', async route => {
      if (route.request().method() !== 'PATCH') return route.continue()
      writes.push(route.request().postDataJSON().global_name)
      // The same viewer's last confirmed profile is not a receipt for this edit.
      if (writes.length === 1) return route.fulfill({ response: await route.fetch({ method: 'GET', postData: '' }) })
      if (writes.length === 2) return route.fulfill({ status: 403, json: { error: 'Permission changed' } })
      return route.continue()
    })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await open()
    const field = p.getByRole('textbox', { name: 'Display name' })
    const error = p.locator('.settings-field', { has: field }).getByRole('alert')
    await field.fill(name)
    for (const message of ['profile changed', 'Permission changed']) {
      await field.press('Enter')
      await expect.poll(() => error.textContent()).toContain(message)
      expect(await field.inputValue()).toBe(name)
      await field.press('Escape')
      await field.waitFor({ state: 'detached' })
      await open()
      expect(await field.inputValue()).toBe(name)
    }
    expect(writes).toEqual([name, name])
    const saved = p.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith('/client/me'))
    await field.press('Enter')
    expect((await (await saved).json()).user.global_name).toBe(name)
    await expect.poll(() => p.locator('.settings-profile-name b').innerText()).toBe(name)
    expect(writes).toEqual([name, name, name])
  } finally { await p.context().close() }
})

for (const theme of ['vocorum', 'dark']) for (const mode of ['privacy', 'status', 'channel', 'service', 'profile', 'role', 'name']) {
  test.skipIf(!ready)(`viewer handoff: ${mode}, ${theme}`, async () => {
    const p = await f.page('desktop', { theme, ...(mode === 'role' && { 'developer-mode': '1' }) })
    const a = Promise.withResolvers<void>(), b = Promise.withResolvers<void>()
    let second = false
    const writes: string[] = []
    const guild = f.demo.website.guildId
    const trigger = p.locator('.user-panel-me')
    const switchTo = async (other: boolean) => {
      second = other
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
      await expect.poll(() => trigger.locator('.user-panel-line').textContent()).toContain(other ? 'Second' : 'First')
    }
    const account = async () => {
      await trigger.click()
      await p.getByRole('button', { name: 'User settings' }).click()
    }
    const server = async () => {
      await p.locator('.side-title').click()
      await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    }
    const custom = async () => {
      await trigger.click()
      await p.getByRole('button', { name: /^Status:/ }).click()
      await p.getByRole('menuitem', { name: 'Set Custom Status' }).click()
    }
    const release = async () => {
      const reply = p.waitForResponse(r => r.request().method() === 'PATCH')
      a.resolve()
      await (await reply).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    }
    try {
      await p.route('**/client/state', async r => {
        const response = await wholeState(r)
        const s = await response.json()
        if (s.me && s.users) {
          const person = s.users.find((u: {id:string}) => u.id === s.me.id)
          if (second) { s.me.id = '909'; s.hub_owner = false }
          Object.assign(person, { id: s.me.id, global_name: second ? 'Second' : 'First' })
          s.privacy = { show_presence: true, show_activity: true }
          s.user_status = { status: 'online', custom_status: null }
        }
        await r.fulfill({ response, json: s })
      })
      await p.route('**/client/services', r => r.fulfill({ json: { available: true, services: [{ unit: 'sample.service', kind: 'service', description: 'Sample', status: 'running', threads: [], since: new Date().toISOString() }] } }))
      await p.route('**/client/services/*/*', r => r.fulfill({ json: { events: [] } }))
      await p.route(/\/client\/(me|channels\/[^/]+\/settings)$/, async r => {
        if (r.request().method() !== 'PATCH') return r.continue()
        writes.push(second ? 'second' : 'first')
        await (second ? b : a).promise
        await r.fulfill({ status: 503, json: { error: 'Retry first choice' } })
      })
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (mode === 'service') {
        const panel = await openDashboardTab(p, 'Services')
        await panel.locator('.service-row').first().click()
        await panel.getByRole('button', { name: 'Stop', exact: true }).click()
        await p.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).waitFor()
        await switchTo(true)
        expect(await p.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).count()).toBe(0)
        return
      }
      if (mode === 'profile') {
        await p.getByRole('button', { name: 'Members', exact: true }).click()
        await p.locator('.member', { hasText: 'Workstation' }).first().click()
        await p.locator('.profile-sheet').waitFor()
        await switchTo(true)
        expect(await p.locator('.profile-sheet').count()).toBe(0)
        return
      }
      if (mode === 'role') {
        await server()
        await p.getByRole('button', { name: 'Roles', exact: true }).click()
        await p.locator('.settings-channel', { hasText: '@everyone' }).first().click({ button: 'right' })
        await p.getByText('Copy Role ID', { exact: true }).first().waitFor()
        await switchTo(true)
        expect(await p.getByText('Copy Role ID', { exact: true }).count()).toBe(0)
        return
      }
      if (mode === 'privacy') {
        const edit = async () => {
          if (!await p.locator('.settings-layer').count()) {
            await account()
            await p.getByRole('button', { name: 'Privacy', exact: true }).first().click()
          }
          await p.getByRole('switch', { name: 'Show where I am' }).click()
        }
        await edit()
        await expect.poll(() => writes.length).toBe(1)
        await switchTo(true)
        await edit()
        await expect.poll(() => writes.length).toBe(2)
        await release()
        expect(await p.getByRole('switch', { name: 'Show where I am' }).isDisabled()).toBe(true)
        return
      }
      const open = async () => {
        if (mode === 'name') await account()
        else if (mode === 'status') await custom()
        else {
          await server()
          await p.getByRole('button', { name: 'Channels', exact: true }).click()
          await p.getByRole('button', { name: 'Edit website', exact: true }).click()
        }
      }
      const field = mode === 'status' ? p.getByPlaceholder('Support has arrived!') : p.getByRole('textbox', { name: mode === 'name' ? 'Display name' : 'Topic' })
      await open()
      await field.fill('Submitted')
      await field.press(mode === 'channel' ? 'Control+Enter' : 'Enter')
      await expect.poll(() => writes.length).toBe(1)
      await field.fill('Private unfinished draft')
      if (mode === 'channel') await field.press('Control+Enter')
      await switchTo(true)
      expect.soft(await field.count()).toBe(0)
      await release()
      expect.soft(writes).toEqual(['first'])
      await switchTo(false)
      if (!await field.count()) await open()
      expect(await field.inputValue()).toBe('Private unfinished draft')
    } finally {
      a.resolve()
      b.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  })
}
