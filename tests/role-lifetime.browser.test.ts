import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import { snowflake } from '../src/config.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// The server pushes role changes independently of replies to the editor.
// Delay the first PATCH and intercept all writes, including the second move.
async function editor(theme: string, older = false) {
  const p = await f.page('desktop', { theme })
  const guild = f.demo.website.guildId
  const role = (name: string, position: number) => ({ id: snowflake(), name, position, permissions: '0', color: 0, hoist: false, mentionable: false })
  const a = role('Orchard', 5), b = role('Garden', 4)
  let roles = [a, b]
  let revoked = false
  const writes: Array<{id: string; body: unknown}> = []
  const reply = Promise.withResolvers<typeof a>()
  const positions = Promise.withResolvers<Array<typeof a>>()
  const route = `**/client/guilds/${guild}/roles/*`
  await rewriteState(p, s => ({ ...s, roles: { ...s.roles, [guild]: roles },
    ...(older && { features: s.features?.filter(name => name !== 'role-positions') }),
    guilds: s.guilds?.map(g => g.id === guild && revoked ? { ...g, permissions: '0' } : g),
  }))
  await p.route(route, async r => {
    const id = r.request().url().split('/').pop()!
    const body = r.request().postDataJSON()
    writes.push({ id, body })
    const json = id === a.id ? await reply.promise : { ...b, ...body }
    await r.fulfill({ json })
  })
  // A move of several roles at once: one request with every move in it.
  await p.route(`**/client/guilds/${guild}/roles`, async r => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    writes.push({ id: 'positions', body: r.request().postDataJSON() })
    await r.fulfill({ json: await positions.promise })
  })
  await f.go(p, `#/c/${f.demo.website.id}`)
  const draft = p.locator('.composer textarea').first()
  await draft.fill('Keep planting notes')
  await p.locator('.side-title').click()
  await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
  const settings = p.getByRole('dialog', { name: 'Server settings' })
  await settings.getByRole('button', { name: 'Roles', exact: true }).click()
  const button = (name: string) => settings.getByRole('button', { name, exact: true })
  const first = async () => { await expect.poll(() => writes.length).toBe(1) }
  const finish = async (result: typeof a) => {
    const done = p.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(`/roles/${a.id}`))
    reply.resolve(result)
    await (await done).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await draft.inputValue()).toBe('Keep planting notes')
  }
  const moved = async (list: Array<typeof a>) => {
    const done = p.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(`/guilds/${guild}/roles`))
    positions.resolve(list)
    await (await done).finished()
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await draft.inputValue()).toBe('Keep planting notes')
  }
  const update = (r: typeof a) => {
    roles = roles.map(old => old.id === r.id ? r : old)
    f.hub.events.send('GUILD_ROLE_UPDATE', { guild_id: guild, role: r })
  }
  const remove = (id: string) => {
    roles = roles.filter(r => r.id !== id)
    f.hub.events.send('GUILD_ROLE_DELETE', { guild_id: guild, role_id: id })
  }
  const refresh = (deny: boolean) => {
    revoked = deny
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guild })
  }
  const close = async () => { reply.resolve(a); positions.resolve([a, b]); await p.context().close() }
  return { p, a, b, button, first, finish, moved, close, writes, update, remove, refresh, settings }
}

for (const theme of ['vocorum', 'dark']) {
  for (const change of ['removed', 'newer'] as const) test.skipIf(!behaviour)(`a delayed role edit cannot replace a ${change} role, ${theme}`, async () => {
    const { a, button, first, finish, close, update, remove, writes, settings } = await editor(theme)
    try {
      await button('Edit Orchard').click()
      const toggle = settings.getByRole('switch', { name: 'Show members separately', exact: true })
      await toggle.click()
      await first()
      if (change === 'removed') {
        remove(a.id)
        await button('Edit Garden').waitFor()
      } else {
        update({ ...a, name: 'Winter', position: 6 })
        await settings.getByRole('heading', { name: 'Winter', exact: true }).waitFor()
      }
      await finish({ ...a, hoist: true })
      expect(writes).toEqual([{ id: a.id, body: { hoist: true } }])
      expect(await settings.getByRole('heading', { name: 'Orchard', exact: true }).count()).toBe(0)
      if (change === 'removed') expect(await button('Edit Garden').isVisible()).toBe(true)
      else expect(await toggle.getAttribute('aria-checked')).toBe('false')
    } finally { await close() }
  })

  // One request moves both roles: whatever happens while it is out, the hub never holds half a swap.
  for (const change of ['none', 'echo', 'closed', 'replaced', 'revoked', 'wrong receipt'] as const) test.skipIf(!behaviour)(`role order: ${change} during the move, ${theme}`, async () => {
    const { p, a, b, button, first, moved: answer, close, update, writes, settings, refresh } = await editor(theme)
    try {
      await button('Move Orchard down').click()
      await first()
      const moved = { ...a, position: b.position }
      if (change === 'closed') {
        await p.keyboard.press('Escape')
        await settings.waitFor({ state: 'detached' })
      } else if (change === 'replaced') {
        update({ ...b, name: 'Winter', position: 8 })
        await button('Edit Winter').waitFor()
      } else if (change === 'echo') {
        // The hub moved both before it answered: both echoes, and a read, can come first.
        update(moved)
        update({ ...b, position: a.position })
        await expect.poll(() => settings.locator('.settings-channel .settings-label').allTextContents()).toEqual(['Garden', 'Orchard'])
        refresh(false)
      } else if (change === 'revoked') {
        refresh(true)
        await button('Move Orchard down').waitFor({ state: 'detached' })
      }
      await answer(change === 'wrong receipt' ? [a, b] : [moved, { ...b, position: a.position }])
      if (change === 'none' || change === 'echo') {
        await expect.poll(() => button('Move Garden down').isEnabled()).toBe(true)
        expect(await button('Move Garden up').isDisabled()).toBe(true)
      }
      expect(writes).toEqual([{ id: 'positions', body: [{ id: a.id, position: b.position }, { id: b.id, position: a.position }] }])
      if (change === 'replaced') expect(await button('Edit Winter').isVisible()).toBe(true)
    } finally { await close() }
  })
}

// A hub from before role-positions still gets the two single moves.
test.skipIf(!behaviour)('role order on an older hub: two single moves', async () => {
  const { a, b, button, first, finish, close, writes } = await editor('vocorum', true)
  try {
    await button('Move Orchard down').click()
    await first()
    await finish({ ...a, position: b.position })
    await expect.poll(() => writes.length).toBe(2)
    expect(writes).toEqual([{ id: a.id, body: { position: b.position } }, { id: b.id, body: { position: a.position } }])
  } finally { await close() }
})
