import { afterAll, beforeAll, expect, test } from 'vitest'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

// A colour choice saves immediately, even if a previous choice is still
// being answered. Only a new choice can use a restored role grant.
for (const step of ['closed', 'mounted', 'refusal', 'fresh choice', 'other server', 'ordinary read', 'global'] as const) {
  test.skipIf(!behaviour)(`queued role colour: ${step}`, async () => {
    const p = await f.page('desktop', { theme: step === 'mounted' || step === 'refusal' ? 'dark' : 'vocorum' })
    const guild = f.demo.website.guildId, other = snowflake(), owner = snowflake()
    const role = { id: snowflake(), name: 'Orchard', position: 1, color: 0xff0000, permissions: '0', hoist: false, mentionable: false }
    const manager = { ...role, id: snowflake(), name: 'Manager', position: 4 }
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    const picker = layer.getByRole('group', { name: 'Role colour' })
    const pick = (name: string) => picker.getByRole('button', { name, exact: true })
    const hex = picker.getByLabel('Role colour: hex')
    const open = async () => {
      await p.locator('.side-title').click()
      await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
      await layer.getByRole('button', { name: 'Roles', exact: true }).click()
      await layer.getByRole('button', { name: 'Edit Orchard' }).click()
      await picker.waitFor()
    }
    const close = async () => {
      await p.keyboard.press('Escape')
      await p.locator('.settings-layer').waitFor({ state: 'detached' })
    }
    const held = Promise.withResolvers<void>()
    const writes: Array<{ path: string; body: unknown }> = []
    const path = `/client/guilds/${guild}/roles/${role.id}`
    const write = (color: number) => ({ path, body: { color } })
    const first = write(0x9b59b6), next = write(0x1abc9c), fresh = write(0x3498db)
    const control = step === 'other server' || step === 'ordinary read'
    let phase = 'Original'
    const refresh = async (label: string) => {
      phase = label
      const response = p.waitForResponse('**/client/state')
      if (label === 'Revoked' && step !== 'ordinary read') {
        f.hub.events.send('ACCESS_CHANGED', step === 'global' ? {} : { guild_id: step === 'other server' ? other : guild })
      } else f.hub.events.send('GUILD_CREATE', { id: other })
      const data = await (await response).json()
      expect(data.guilds[0].permissions).toBe(String(label === 'Revoked' && !control ? P.MANAGE_GUILD : P.MANAGE_GUILD | P.MANAGE_ROLES))
      await expect.poll(() => p.locator('.user-panel-me .user-panel-line').innerText()).toContain(label)
    }
    try {
      await rewriteState(p, s => {
        s.hub_owner = false
        Object.assign(s.users.find(u => u.id === s.me.id)!, { global_name: phase })
        const server = { id: guild, name: 'Example', icon: null, owner_id: owner, permissions: String(P.MANAGE_GUILD | P.MANAGE_ROLES) }
        const garden = { ...server, id: other, name: 'Garden' }
        if (phase === 'Revoked' && step !== 'ordinary read') {
          const affected = step === 'other server' ? garden : server
          affected.permissions = String(P.MANAGE_GUILD)
        }
        s.guild = server
        s.guilds = [server, garden]
        const everyone = s.roles[guild]!.find(r => r.id === guild)!
        s.roles[guild] = [manager, role].map(row => ({
          ...row, managed: false, flags: everyone.flags,
          colors: { primary_color: row.color, secondary_color: null, tertiary_color: null },
        }))
        s.members[guild] = [{ user_id: s.me.id, nick: null, joined_at: '2026-12-13T10:00:00Z', roles: [manager.id] }]
        return s
      })
      await p.route('**/client/guilds/*/roles/*', async r => {
        const req = r.request(), body = req.postDataJSON()
        const count = writes.push({ path: new URL(req.url()).pathname, body })
        if (count === 1) {
          await held.promise
          if (step === 'refusal') return r.fulfill({ status: 403, json: { error: 'Choice refused' } })
        }
        await r.fulfill({ json: { ...role, ...body } })
      })
      await f.go(p, `#/c/${f.demo.website.id}`)
      await open()
      await pick('#9b59b6').click()
      await expect.poll(() => writes).toEqual([first])
      await pick('#1abc9c').click()
      expect(await hex.inputValue()).toBe('1abc9c')
      if (step !== 'mounted') await close()
      await refresh('Revoked')
      if (step === 'mounted') expect(await pick('#1abc9c').isDisabled()).toBe(true)
      await refresh('Restored')
      if (step === 'fresh choice') {
        await open()
        await pick('#3498db').click()
      }
      expect(writes).toEqual([first])
      const done = p.waitForResponse(`**${path}`)
      held.resolve()
      await (await done).finished()
      await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (!control && step !== 'fresh choice') {
        expect(writes).toEqual([first])
        if (step !== 'mounted') await open()
        await expect.poll(() => picker.getAttribute('aria-busy')).toBe('false')
        expect(await hex.inputValue()).toBe('ff0000')
        expect(writes).toEqual([first])
        await pick('#1abc9c').click()
      }
      await expect.poll(() => writes).toEqual([first, step === 'fresh choice' ? fresh : next])
      if (control) await open()
      await expect.poll(() => picker.getAttribute('aria-busy')).toBe('false')
      await expect.poll(() => hex.inputValue()).toBe(step === 'fresh choice' ? '3498db' : '1abc9c')
      expect(await picker.getByRole('alert').count()).toBe(0)
      expect(writes).toHaveLength(2)
    } finally {
      held.resolve()
      await p.unrouteAll({ behavior: 'wait' })
      await p.context().close()
    }
  }, 30_000)
}
