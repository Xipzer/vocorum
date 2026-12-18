// Back from a role's editor comes back to the Roles list where he left it, his role's Edit focused.
import { expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { ready, startFold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

test.skipIf(!ready)('Back from a role editor keeps the list place and focuses that role', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    const guild = f.demo.website.guildId
    const roles = Array.from({ length: 40 }, (_, n) => ({ id: snowflake(), name: `Sample role ${n + 1}`, position: 40 - n, permissions: '0', color: 0, mentionable: false, hoist: false }))
    await rewriteState(p, s => ({ ...s, roles: { ...s.roles, [guild]: [...(s.roles?.[guild] ?? []).filter(r => r.id === guild), ...roles] } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server settings', exact: true }).click()
    const layer = p.getByRole('dialog', { name: 'Server settings' })
    await layer.getByRole('button', { name: 'Roles', exact: true }).click()
    const edit = layer.getByRole('button', { name: 'Edit Sample role 30', exact: true })
    await edit.scrollIntoViewIfNeeded()
    const content = layer.locator('.settings-main')
    const left = await content.evaluate(el => el.scrollTop)
    expect(left).toBeGreaterThan(200)
    await edit.click()
    await layer.locator('.settings-back').click()
    await edit.waitFor()
    await expect.poll(() => content.evaluate(el => el.scrollTop)).toBeCloseTo(left, -1)
    await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Edit Sample role 30')
  } finally { await f.stop() }
}, 40_000)
