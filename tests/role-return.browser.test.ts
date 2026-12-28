// Back from a role's editor comes back to the Roles list where he left it, his role's Edit focused.
import { expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { engine, ready, startFold } from './fold-kit.ts'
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
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).click()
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

test.skipIf(!ready)('on a phone a role\'s page comes over the list, and every way back leads to it where he left it', async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone'), guild = f.demo.website.guildId
    const roles = Array.from({ length: 40 }, (_, n) => ({ id: snowflake(), name: `Sample role ${n + 1}`, position: 40 - n, permissions: '0', color: 0, mentionable: false, hoist: false }))
    const held = roles.slice(0, 2).map((r) => r.id)
    await rewriteState(p, s => ({ ...s, roles: { ...s.roles, [guild]: [...(s.roles?.[guild] ?? []).filter(r => r.id === guild), ...roles] }, members: { ...s.members, [guild]: (s.members?.[guild] ?? []).map((m) => ({ ...m, roles: held })) } }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .menu').first().tap()
    await p.locator('.side-title').first().tap()
    await p.getByRole('menuitem', { name: 'Server Settings', exact: true }).tap()
    const layer = p.getByRole('dialog', { name: 'Server settings' }), page = layer.locator('.settings-push.page:not(.behind)'), over = layer.locator('.settings-behind > .behind')
    const open = (name: string) => layer.getByRole('button', { name, exact: true }).tap()
    await open('Roles')
    const edit = page.locator('.settings-item', { has: p.getByText('Sample role 30', { exact: true }) }), content = page.locator('.settings-content')
    await edit.scrollIntoViewIfNeeded()
    const left = await content.evaluate(el => el.scrollTop)
    expect(left).toBeGreaterThan(200)
    for (const way of engine === 'webkit' ? ['arrow', 'back'] as const : ['arrow', 'back', 'finger'] as const) {
      await edit.tap()
      await over.getByRole('heading', { name: 'Sample role 30' }).waitFor()
      // One way back, not two under each other.
      expect(await layer.getByRole('button', { name: /^(Back|Roles)$/ }).filter({ visible: true }).count()).toBe(1)
      if (way === 'arrow') await over.locator('.settings-phone-head button').first().tap()
      else if (way === 'back') await p.goBack()
      else {
        await layer.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
        const cdp = await p.context().newCDPSession(p), at = (x: number) => [{ x, y: 500 }]
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(5) })
        for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(5 + i * 40) })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      await over.waitFor({ state: 'detached' })
      expect(await page.locator('.settings-phone-head h1').innerText()).toBe('Roles')
      expect(await content.evaluate(el => el.scrollTop)).toBeCloseTo(left, -1)
    }
    await page.locator('.settings-phone-head button').first().tap()
    await page.waitFor({ state: 'detached' })
    await open('Members')
    await page.locator('.settings-item.opens').filter({ has: p.locator('.member-avatar') }).first().tap()
    // The X on a role takes a finger: half its room round it is its own.
    const x = over.getByRole('button', { name: /^Remove Sample role 1 from / }).first()
    await x.scrollIntoViewIfNeeded()
    const box = (await x.boundingBox())!, name = await x.getAttribute('aria-label')
    for (const [dx, dy] of [[-18, 0], [16, 0], [0, -18], [0, 18]] as const) expect(await p.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('button')?.getAttribute('aria-label'), [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy])).toBe(name)
    for (const one of [over, page]) {
      await one.locator('.settings-phone-head button').first().tap()
      await one.waitFor({ state: 'detached' })
    }
    await p.goBack()
    await expect.poll(() => layer.count()).toBe(0)
  } finally { await f.stop() }
}, 60_000)
