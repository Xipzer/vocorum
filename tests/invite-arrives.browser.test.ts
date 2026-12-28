// Who is invited comes in with the code while the page that gave it stands open: it says so by itself, and the code goes.
import { expect, test } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { TestDevice } from './helpers.ts'

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`the invited person has joined, said at once in Members, ${size}`, async () => {
  const f = await startFold()
  try {
    const p = await f.page(size)
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
    await p.locator('.side-title').first().click()
    await p.getByRole('menuitem', { name: 'Invite to Server' }).click()
    await p.getByRole('textbox', { name: 'Username' }).fill('casey')
    await p.getByRole('button', { name: 'Create invite' }).click()
    // On a phone the form and its code are a page over the list.
    const card = p.locator('.settings-code'), row = p.locator(size === 'phone' ? '.settings-item' : '.settings-member', { hasText: 'casey' })
    const code = await card.locator('code').innerText()
    await expect.poll(() => row.textContent()).toContain('Not yet on Vocorum')
    const login = 'casey@example.test', user = (await f.hub.twin.prisma.user.findFirst({ where: { username: 'casey' } }))!
    await f.hub.store.setProfile(user.id, { tailscaleLogin: login })
    await f.hub.refreshLogins()
    await new TestDevice(f.hub, { 'tailscale-user-login': login }).pair(code)
    await p.getByRole('status').filter({ hasText: /^casey has joined\.$/ }).waitFor()
    expect(await card.count()).toBe(0)
    await expect.poll(() => row.textContent()).not.toContain('Not yet on Vocorum')
    expect(await row.getByRole('button', { name: 'Welcome' }).count()).toBe(0)
    // The next one starts anew.
    if (size === 'phone') await p.locator('.settings-behind > .behind').getByRole('button', { name: 'Back' }).tap()
    await p.getByRole('button', { name: 'Invite a person' }).last().click()
    await p.getByRole('textbox', { name: 'Username' }).waitFor()
    expect(await p.getByText('casey has joined.').count()).toBe(0)
  } finally { await f.stop() }
}, 60_000)
