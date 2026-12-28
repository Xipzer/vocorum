import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'
import { ready, shots, stage, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// Hold the authority read independently of the intercepted mutation. No role
// or member write, including a write to an unexpected server, reaches the hub.
async function scene(theme: string, page = 'Roles') {
  const p = await f.page('desktop', { theme })
  const guild = f.demo.website.guildId, second = snowflake(), owner = snowflake()
  const role = (name: string, position: number) => ({ id: snowflake(), name, position, permissions: '0', color: 0, mentionable: false, hoist: false })
  const a = role('Orchard', 1), b = role('Meadow', 2), manager = role('Manager', 6), created = role('new role', 3)
  const person = { id: snowflake(), username: 'Sample' }
  const state = { viewer: f.owner, allowed: true, unknown: false, owner: false, refuse: false, roles: [a, b, manager], result: created as unknown, joined: [] as Array<typeof person> }
  const gate = Promise.withResolvers<void>(), read = Promise.withResolvers<void>()
  const writes: Array<{ path: string; method: string; body: unknown }> = []
  let holdRead = false
  await p.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname
    if (url.origin !== f.origin) return r.abort()
    if (path === '/client/state') {
      const response = await r.fetch({ headers: { ...(await req.allHeaders()), 'x-vocorum-state': '' } }), s = await response.json()
      if (holdRead) await read.promise
      if (s.guilds && s.users && s.me && s.roles && s.members) {
        delete s.checkpoint
        s.me.id = state.viewer
        s.hub_owner = false
        s.users.push(person, ...state.joined)
        s.guilds.push({ id: second, name: 'Elsewhere', icon: null })
        for (const g of s.guilds) {
          g.owner_id = state.owner ? state.viewer : owner
          g.permissions = state.unknown ? undefined : String(state.allowed ? P.MANAGE_ROLES | P.MANAGE_GUILD : P.MANAGE_GUILD)
          s.roles[g.id] = state.roles
          s.members[g.id] = [{ user_id: state.viewer, roles: [manager.id] }, ...[person, ...state.joined].map(u => ({ user_id: u.id, roles: [] }))]
        }
      }
      return r.fulfill({ response, json: s })
    }
    if (req.method() === 'GET' || req.method() === 'HEAD') return r.continue()
    if (path === '/client/read' || path === '/client/telemetry') return r.fulfill({ json: {} })
    if (!path.startsWith('/client/guilds/')) return r.abort()
    writes.push({ path, method: req.method(), body: req.postData() ? req.postDataJSON() : null })
    await gate.promise
    if (state.refuse) return r.fulfill({ status: 409, json: { error: 'Previous member refused' } })
    return r.fulfill({ json: state.result })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
  const layer = p.getByRole('dialog', { name: 'Server settings' })
  const button = (name: string) => layer.getByRole('button', { name, exact: true })
  await button(page).click()
  const settle = () => p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  const refresh = async (pending = false) => {
    holdRead = pending
    const arrive = pending ? p.waitForRequest('**/client/state') : p.waitForResponse('**/client/state')
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
    await arrive
    await settle()
  }
  // A read of the state that no change of access asked for (a server appears): every role and
  // member comes back as a new object, changed or not, and no check is pending.
  const reload = async () => {
    const arrive = p.waitForResponse('**/client/state')
    f.hub.events.send('GUILD_CREATE', { id: second, name: 'Elsewhere', icon: null })
    await (await arrive).finished()
    await settle()
  }
  const finish = async () => {
    const reply = p.waitForResponse(r => r.request().method() !== 'GET' && r.url().includes('/client/guilds/'))
    gate.resolve()
    await (await reply).finished()
    await settle()
  }
  const menu = async (action: string) => {
    await layer.locator('.settings-channel', { hasText: 'Orchard' }).click({ button: 'right' })
    await p.getByRole('menuitem', { name: action, exact: true }).click()
  }
  // Remove is in the member's own menu.
  const remove = async () => {
    await button('More for Sample').click()
    await p.getByRole('menuitem', { name: 'Remove from Server', exact: true }).click()
  }
  const capture = async (name: string) => {
    await settle()
    if (stage) await p.screenshot({ path: `${shots}/${stage}-${theme}-${name}.png` })
  }
  const send = async (type: 'CREATE' | 'DELETE' | 'UPDATE', subject: typeof a) => {
    state.roles = state.roles.filter(r => r.id !== subject.id)
    if (type !== 'DELETE') state.roles.push(subject)
    f.hub.events.send(`GUILD_ROLE_${type}`, { guild_id: guild, role: subject, role_id: subject.id })
    await f.hub.events.flush()
    await settle()
  }
  const move = () => p.evaluate(id => localStorage.setItem(Object.keys(localStorage).find(k => k.startsWith('guild:'))!, id), second)
  return { p, guild, a, b, person, state, writes, button, layer, refresh, reload, menu, remove, finish, capture, send, move,
    sent: () => expect.poll(() => writes.length).toBe(1),
    close: async () => { read.resolve(); gate.resolve(); await p.context().close() } }
}

for (const theme of ['vocorum', 'dark']) {
  test.skipIf(!ready)(`a missing grant cannot enable a delegated role creation, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      x.state.unknown = true
      await x.refresh()
      const create = x.button('Create Role')
      if (await create.isVisible() && await create.isEnabled()) await create.click()
      await x.capture('unknown')
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`a normal role deletion removes just its confirmed row, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      x.state.result = { deleted: x.a.id }
      await x.menu('Delete')
      await x.p.getByRole('alertdialog').getByRole('button', { name: 'Delete role' }).click()
      await x.sent()
      await x.finish()
      await x.capture('deleted')
      expect(await x.button('Edit Orchard').count()).toBe(0)
      expect(await x.button('Edit Meadow').count()).toBe(1)
      expect(x.writes).toEqual([{ path: `/client/guilds/${x.guild}/roles/${x.a.id}`, method: 'DELETE', body: null }])
    } finally { await x.close() }
  })

  for (const change of ['member', 'role revision', 'owner', 'server', 'unchanged'] as const) {
    test.skipIf(!ready)(`membership guard: removal confirmation after ${change}, ${theme}`, async () => {
      const x = await scene(theme, 'Members')
      try {
        const row = x.layer.locator('.settings-member', { hasText: 'Sample' })
        const confirm = x.p.getByRole('alertdialog', { name: /^Remove/ })
        if (change === 'owner') { x.state.owner = true; await x.refresh() }
        await x.remove()
        await confirm.waitFor()
        if (change === 'member') {
          f.hub.events.send('GUILD_MEMBER_UPDATE', { guild_id: x.guild, user: x.person, roles: [x.b.id] })
          await x.button('Remove Meadow from Sample').waitFor()
        } else if (change === 'role revision') await x.send('UPDATE', { ...x.a, position: 4 })
        else if (change === 'owner') { x.state.owner = false; await x.refresh() }
        else if (change === 'server') { await x.move(); await x.refresh() }
        await x.capture(`confirm-${change}`)
        if (change !== 'unchanged') {
          expect(await confirm.count()).toBe(0)
          expect(x.writes).toEqual([])
          return
        }
        x.state.result = { removed: x.person.id }
        await confirm.getByRole('button', { name: 'Remove' }).click()
        await x.sent()
        expect(x.writes[0]?.path).toBe(`/client/guilds/${x.guild}/members/${x.person.id}`)
        await x.finish()
        expect(await row.count()).toBe(0)
      } finally { await x.close() }
    }, 30_000)
  }

  for (const action of ['change role', 'remove'] as const) {
    test.skipIf(!ready)(`membership guard: delayed ${action} refusal after replacement, ${theme}`, async () => {
      const x = await scene(theme, 'Members')
      try {
        const row = x.layer.locator('.settings-member', { hasText: 'Sample' })
        x.state.refuse = true
        if (action === 'change role') await x.layer.getByLabel('Add a role to Sample').selectOption(x.a.id)
        else {
          await x.remove()
          await x.p.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
        }
        await x.sent()
        f.hub.events.send('GUILD_MEMBER_UPDATE', { guild_id: x.guild, user: x.person, roles: [x.b.id] })
        await x.button('Remove Meadow from Sample').waitFor()
        await x.finish()
        expect(await row.getByText('Previous member refused').count()).toBe(0)
        expect(await x.p.getByRole('alertdialog').count()).toBe(0)
        expect(await x.button('Remove Meadow from Sample').count()).toBe(1)
      } finally { await x.close() }
    }, 30_000)
  }

  for (const change of ['role', 'current'] as const) {
    test.skipIf(!ready)(`membership guard: selected role after ${change} refusal, ${theme}`, async () => {
      const x = await scene(theme)
      try {
        x.state.refuse = true
        await x.button('Edit Orchard').click()
        await x.layer.getByLabel('Add a member to this role').selectOption(x.person.id)
        await x.sent()
        if (change === 'role') await x.send('UPDATE', { ...x.a, position: 4 })
        await x.finish()
        expect(await x.layer.getByText('Previous member refused').count()).toBe(change === 'role' ? 0 : 1)
      } finally { await x.close() }
    }, 30_000)
  }

  test.skipIf(!ready)(`membership guard: old removal success cannot remove a replacement, ${theme}`, async () => {
    const x = await scene(theme, 'Members')
    try {
      const row = x.layer.locator('.settings-member', { hasText: 'Sample' })
      x.state.result = { removed: x.person.id }
      await x.remove()
      await x.p.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
      await x.sent()
      f.hub.events.send('GUILD_MEMBER_UPDATE', { guild_id: x.guild, user: x.person, roles: [x.b.id] })
      await x.button('Remove Meadow from Sample').waitFor()
      await x.finish()
      expect(await row.count()).toBe(1)
      expect(await x.p.getByRole('alertdialog').count()).toBe(0)
    } finally { await x.close() }
  }, 30_000)

  test.skipIf(!ready)(`a member-role echo keeps the newer membership, ${theme}`, async () => {
    const x = await scene(theme, 'Members')
    try {
      x.state.result = { user_id: x.person.id, roles: [x.a.id] }
      await x.layer.getByLabel('Add a role to Sample').selectOption(x.a.id)
      await x.sent()
      f.hub.events.send('GUILD_MEMBER_UPDATE', { guild_id: x.guild, user: x.person, roles: [x.b.id] })
      await x.button('Remove Meadow from Sample').waitFor()
      await x.finish()
      await x.capture('member-echo')
      expect(await x.button('Remove Meadow from Sample').count()).toBe(1)
      expect(await x.button('Remove Orchard from Sample').count()).toBe(0)
    } finally { await x.close() }
  })

  for (const mode of ['normal', 'echo', 'viewer', 'revoked', 'other editor'] as const) test.skipIf(!ready)(`role Create receipt: ${mode}, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      const result = { ...x.b, id: snowflake(), name: 'new role', position: 3 }
      x.state.result = result
      await x.button('Create Role').click()
      await x.sent()
      if (mode === 'echo') await x.send('CREATE', result)
      if (mode === 'viewer') { x.state.viewer = snowflake(); await x.refresh() }
      if (mode === 'revoked') { x.state.allowed = false; await x.refresh() }
      if (mode === 'other editor') await x.button('Edit Meadow').click()
      await x.finish()
      if (mode === 'viewer') {
        await x.layer.waitFor({ state: 'detached' })
        await x.p.locator('.side-title').click()
        await x.p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
        await x.button('Roles').click()
      }
      await x.capture(`receipt-${mode.replace(' ', '-')}`)
      const editor = x.layer.getByRole('textbox', { name: 'Role name' })
      if (mode === 'viewer' || mode === 'revoked') {
        expect(await editor.count()).toBe(0)
        expect(await x.button('Edit new role').count()).toBe(0)
      } else expect(await editor.inputValue()).toBe(mode === 'other editor' ? 'Meadow' : 'new role')
      expect(x.writes).toEqual([{ path: `/client/guilds/${x.guild}/roles`, method: 'POST', body: { name: 'new role' } }])
    } finally { await x.close() }
  })

  for (const action of ['Create', 'Duplicate'] as const) test.skipIf(!ready)(`role ${action}: a later deletion wins over the creation receipt, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      const copy = { ...x.a, id: snowflake(), name: action === 'Create' ? 'new role' : x.a.name, position: 3 }
      x.state.result = copy
      if (action === 'Create') await x.button('Create Role').click()
      else await x.menu(action)
      await x.sent()
      await x.send('CREATE', copy)
      await x.send('DELETE', copy)
      await x.finish()
      await x.capture(`removed-${action}`)
      expect(await x.layer.locator('.settings-back').count()).toBe(0)
      expect(await x.button(`Edit ${copy.name}`).count()).toBe(action === 'Create' ? 0 : 1)
      expect(x.writes[0]?.path).toBe(`/client/guilds/${x.guild}/roles`)
    } finally { await x.close() }
  })

  for (const where of ['menu', 'editor'] as const) test.skipIf(!ready)(`role Delete ${where}: a new position cancels the confirmation, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      if (where === 'menu') await x.menu('Delete')
      else {
        await x.button('Edit Orchard').click()
        await x.layer.locator('.button.soft-danger', { hasText: 'Delete role' }).click()
      }
      const prompt = x.p.getByRole('alertdialog')
      await prompt.waitFor()
      await x.send('UPDATE', { ...x.a, position: 4 })
      await x.capture(`rank-${where}`)
      expect(await prompt.count()).toBe(0)
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`role Delete: late reply cannot erase a newer row or close the next editor, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      x.state.result = { deleted: x.a.id }
      await x.button('Edit Orchard').click()
      await x.layer.locator('.button.soft-danger', { hasText: 'Delete role' }).click()
      await x.p.getByRole('alertdialog').getByRole('button', { name: 'Delete role' }).click()
      await x.sent()
      await x.send('UPDATE', { ...x.a, name: 'Autumn', position: 4 })
      // The question waits for the hub. He does not have to.
      await x.p.keyboard.press('Escape')
      await x.layer.locator('.settings-back').click()
      await x.button('Edit Meadow').click()
      await x.finish()
      await x.capture('later-editor')
      expect(await x.layer.getByRole('textbox', { name: 'Role name' }).count()).toBe(1)
      await x.layer.locator('.settings-back').click()
      expect(await x.button('Edit Autumn').count()).toBe(1)
    } finally { await x.close() }
  })

  for (const page of ['Members', 'Roles']) test.skipIf(!ready)(`role controls in ${page} stop while grants are pending, ${theme}`, async () => {
    const x = await scene(theme, page)
    try {
      if (page === 'Roles') await x.menu('Delete')
      await x.refresh(true)
      await x.capture(`pending-${page}`)
      if (page === 'Members') {
        const select = x.layer.getByLabel('Add a role to Sample')
        if (await select.isVisible() && await select.isEnabled()) await select.selectOption(x.a.id)
      } else {
        expect.soft(await x.p.getByRole('alertdialog').count()).toBe(0)
        if (await x.button('Create Role').isEnabled()) await x.button('Create Role').click()
      }
      await x.capture(`guard-${page}`)
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  })

  for (const page of ['Roles', 'Members']) test.skipIf(!ready)(`role actions in ${page} cannot follow a different selected server, ${theme}`, async () => {
    const x = await scene(theme, page)
    try {
      await x.move()
      if (page === 'Roles') await x.button('Create Role').click()
      else await x.layer.getByLabel('Add a role to Sample').selectOption(x.a.id)
      await x.capture(`server-${page}`)
      expect(x.writes).toEqual([])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`member role response cannot grant a different role, ${theme}`, async () => {
    const x = await scene(theme, 'Members')
    try {
      x.state.result = { user_id: x.person.id, roles: [x.b.id] }
      await x.layer.getByLabel('Add a role to Sample').selectOption(x.a.id)
      await x.sent()
      await x.finish()
      await x.capture('receipt')
      expect(await x.button('Remove Meadow from Sample').count()).toBe(0)
      expect(x.writes).toEqual([{ method: 'PUT', path: `/client/guilds/${x.guild}/members/${x.person.id}/roles`, body: { roles: [x.a.id] } }])
    } finally { await x.close() }
  })

  test.skipIf(!ready)(`role editor keeps the draft through revocation without reviving Delete, ${theme}`, async () => {
    const x = await scene(theme)
    try {
      await x.button('Edit Orchard').click()
      await x.layer.locator('.button.soft-danger', { hasText: 'Delete role' }).click()
      await x.p.keyboard.press('Escape')
      const name = x.layer.getByRole('textbox', { name: 'Role name' })
      await name.fill('Winter notes')
      x.state.allowed = false
      await x.refresh()
      await x.capture('revoked')
      expect(await name.isDisabled()).toBe(true)
      x.state.allowed = true
      await x.refresh()
      expect(await name.inputValue()).toBe('Winter notes')
      expect(await x.p.getByRole('alertdialog').count()).toBe(0)
      expect(x.writes).toEqual([])
      await name.fill('Orchard')
    } finally { await x.close() }
  })
}

// Each write sends a whole set built from what is on screen. A second click before the first
// answers must not send a set without the first: it waits until the first has answered.
test.skipIf(!ready)('a second role added before the first answers cannot drop the first', async () => {
  const x = await scene('vocorum', 'Members')
  try {
    x.state.result = { user_id: x.person.id, roles: [x.a.id] }
    const add = x.layer.getByLabel('Add a role to Sample')
    await add.selectOption(x.a.id)
    await x.sent()
    if (await add.isEnabled()) await add.selectOption(x.b.id)
    await new Promise(r => setTimeout(r, 300))
    expect(x.writes.map(w => (w.body as { roles: string[] }).roles.includes(x.a.id))).toEqual(x.writes.map(() => true))
    await x.finish()
    await expect.poll(() => x.button('Remove Orchard from Sample').count()).toBe(1)
    expect(await add.isEnabled()).toBe(true)
  } finally { await x.close() }
}, 30_000)

test.skipIf(!ready)('a second permission switched before the first answers cannot drop the first', async () => {
  const x = await scene('vocorum')
  try {
    x.state.result = { ...x.a, permissions: String(P.MANAGE_ROLES) }
    await x.button('Edit Orchard').click()
    const roles = x.layer.getByRole('switch', { name: 'Manage roles' }), server = x.layer.getByRole('switch', { name: 'Manage server' })
    await roles.click()
    await x.sent()
    if (await server.isEnabled()) await server.click()
    await new Promise(r => setTimeout(r, 300))
    expect(x.writes.map(w => (BigInt((w.body as { permissions: string }).permissions) & P.MANAGE_ROLES) !== 0n)).toEqual(x.writes.map(() => true))
    await x.finish()
    await expect.poll(() => server.isEnabled()).toBe(true)
  } finally { await x.close() }
}, 30_000)

// What is open on a role stays open through a read of the state that brings the role back as it
// was: every read makes new objects, and a menu or a question that closed on that went away under
// his pointer (right after Duplicate, whose own reads land a moment later; on any reconnect).
// A role that did change, or went, still closes them. Each read here also changes something else
// on screen, so the test knows it has landed.
for (const where of ['menu', 'question', 'editor'] as const) test.skipIf(!ready)(`a read of the state leaves a role's ${where} open while the role is as it was, and closes it when it is not`, async () => {
  const x = await scene('vocorum')
  try {
    const item = x.p.getByRole('menuitem', { name: 'Delete', exact: true }), prompt = x.p.getByRole('alertdialog')
    const rename = (id: string, name: string) => { x.state.roles = x.state.roles.map(r => r.id === id ? { ...r, name } : r) }
    const joins = async (username: string) => {
      x.state.joined = [...x.state.joined, { id: snowflake(), username }]
      await x.reload()
      await x.layer.getByLabel('Add a member to this role').locator('option', { hasText: username }).waitFor({ state: 'attached' })
    }
    if (where === 'editor') {
      await x.button('Edit Orchard').click()
      await x.layer.locator('.button.soft-danger', { hasText: 'Delete role' }).click()
      await prompt.waitFor()
      await joins('Newcomer')
      expect(await prompt.count()).toBe(1)
      rename(x.a.id, 'Grove')
      await joins('Latecomer')
      await x.layer.getByRole('heading', { name: 'Grove' }).waitFor()
      expect(await prompt.count()).toBe(0)
    } else {
      await x.layer.locator('.settings-channel', { hasText: 'Orchard' }).click({ button: 'right' })
      await item.waitFor()
      if (where === 'question') { await item.click(); await prompt.waitFor() }
      const open = where === 'menu' ? item : prompt
      rename(x.b.id, 'Pasture')
      await x.reload()
      await x.button('Edit Pasture').waitFor()
      expect(await open.count()).toBe(1)
      rename(x.a.id, 'Grove')
      await x.reload()
      await x.button('Edit Grove').waitFor()
      expect(await open.count()).toBe(0)
    }
    expect(x.writes).toEqual([])
  } finally { await x.close() }
}, 30_000)

// And what stayed open still acts on that role.
test.skipIf(!ready)('a role Delete question that stayed open through a read deletes its role', async () => {
  const x = await scene('vocorum')
  try {
    x.state.result = { deleted: x.a.id }
    await x.menu('Delete')
    x.state.roles = x.state.roles.map(r => r.id === x.b.id ? { ...r, name: 'Pasture' } : r)
    await x.reload()
    await x.button('Edit Pasture').waitFor()
    await x.p.getByRole('alertdialog').getByRole('button', { name: 'Delete role' }).click()
    await x.sent()
    await x.finish()
    expect(await x.button('Edit Orchard').count()).toBe(0)
    expect(x.writes).toEqual([{ path: `/client/guilds/${x.guild}/roles/${x.a.id}`, method: 'DELETE', body: null }])
  } finally { await x.close() }
}, 30_000)
