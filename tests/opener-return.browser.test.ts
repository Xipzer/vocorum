// Focus goes back to what opened a layer, also when the list behind drew that control again as a
// new node while the layer was open (a member given a hoisted role moves to its group).
import { expect, test } from 'vitest'
import { engine, ready, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

test.skipIf(!ready)('a profile opened from a member row that moved returns focus to that row', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    // WebKit's socket to the test hub goes through the paired route, so hub events reach the page.
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Members' }).first().click()
    // His own row: a machine stays under Online, a person moves to a hoisted role's group.
    const name = 'owner'
    const row = p.locator('.panel-body button.member', { hasText: name })
    await row.click()
    await p.locator('.profile-card, [role=dialog]').first().waitFor()
    const before = await row.elementHandle()
    // As the hub relays a new hoisted role and his taking it.
    const guild_id = f.demo.kimaki.guildId
    f.hub.events.send('GUILD_ROLE_CREATE', { guild_id, role: { id: '900000000000000001', name: 'Crew', hoist: true, position: 5, color: 0, permissions: '0', managed: false, mentionable: false } })
    f.hub.events.send('GUILD_MEMBER_UPDATE', { guild_id, user: { id: f.owner }, roles: ['900000000000000001'] })
    await p.locator('.panel-section', { hasText: 'Crew' }).waitFor()
    await expect.poll(() => before!.evaluate(el => el.isConnected)).toBe(false)
    await p.keyboard.press('Escape')
    await expect.poll(() => p.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('button.member')?.textContent ?? document.activeElement?.tagName)).toContain(name)
  } finally { await f.stop() }
}, 40_000)
