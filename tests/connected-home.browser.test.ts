import { expect, test } from 'vitest'
import { initHub } from '../src/config.ts'
import { behaviour, startFold } from './fold-kit.ts'
import { pairedDevice, startTestHub } from './helpers.ts'
import { hubGap } from './hub-gap.ts'

test('the first steps go with the second device, not with the first agent', async () => {
  const t = await startTestHub()
  try {
    const phone = await pairedDevice(t.hub, 'phone')
    const steps = async () => ((await phone.json('/client/state')) as { first_steps?: boolean }).first_steps
    expect(await steps()).toBe(true)
    // This computer's own browser, on a hub open to it, is no device he signed in.
    await t.hub.store.createDevice('This computer', null, 'web', true)
    expect(await steps()).toBe(true)
    const second = await pairedDevice(t.hub, 'laptop')
    expect(await steps()).toBe(false)
    expect(((await second.json('/client/state')) as { first_steps?: boolean }).first_steps).toBe(false)
  } finally { await t.hub.stop() }
})

for (const phone of [false, true]) {
  test.skipIf(!behaviour)(`connected Home on ${phone ? 'phone' : 'desktop'}: one-off help with and without project support`, async () => {
    const f = await startFold()
    try {
      const { hub, demo } = f
      const { paths, config } = hub.options
      const home = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: config.guildId, name: 'general', type: 0 } })
      const garden = await hub.store.addGuild('Garden')
      initHub(paths, { generalAgent: { channelId: home.id, machine: 'workstation' } })
      await hub.reload()
      // Leave the second disposable server empty. Keep Home and the machine intact.
      const initial = await hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: garden.id, type: 0 } })
      await hub.twin.prisma.channel.delete({ where: { id: initial.id } })
      const p = await f.page(phone ? 'phone' : 'desktop', { theme: phone ? 'dark' : 'vocorum' }, phone ? { ios: true } : { windows: true })
      // What else this computer could do is not asked here (extras.browser.test.ts).
      await p.route('**/client/{talk/setup,setup/extras}', (r) => r.fulfill({ status: 404, json: {} }))
      const here = `#/c/${home.id}`, gap = await hubGap(f, p, true)
      await f.go(p, here)
      const box = p.locator('.composer textarea')
      await box.fill('Still a draft')
      const start = p.locator('.channel-start')
      const help = start.locator('.start-project p')
      const create = start.locator('.start-project button')
      await start.waitFor()
      // The first agent took a minute; what he does after it is still there, until his second device.
      await expect.poll(() => start.locator('.welcome-step b').allInnerTexts()).toEqual([phone ? 'Add a device' : 'Add your phone', 'Move from Discord', 'Your name and picture', 'Invite people'])
      expect(await start.innerText()).not.toContain('Ask your agent in #general')
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/steps-${phone ? 'phone' : 'desktop'}.png` })
      // Whoever skips the steps is told in the invite. Both lead to his own page, and go once he has a name.
      const step = start.locator('.welcome-step', { hasText: 'Your name and picture' }), told = p.locator('.settings-item-note', { hasText: 'They will see you as "owner".' }).getByRole('button', { name: 'Add your name' })
      const page = p.locator('.settings-layer').getByText('Display Name').filter({ visible: true }).first(), invite = start.locator('.welcome-step', { hasText: 'Invite people' })
      const close = () => expect.poll(async () => { if (await p.locator('.settings-layer').count()) await p.goBack(); return p.locator('.settings-layer').count() }).toBe(0)
      await step.click()
      await page.waitFor()
      await close()
      await invite.click()
      await told.waitFor()
      if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/invite-${phone ? 'phone' : 'desktop'}.png` })
      await told.click()
      await page.waitFor()
      await close()
      // A picture alone does for the step; who is invited still reads "owner".
      await hub.twin.prisma.user.update({ where: { id: config.ownerUserId }, data: { avatar: 'a'.repeat(32) } })
      // The step back out of Settings is over first: it would take the reload with it.
      await p.waitForTimeout(500)
      await p.reload()
      await invite.waitFor()
      expect(await step.count()).toBe(0)
      await invite.click()
      await told.waitFor()
      await close()
      // From this device: a second one ends the first steps, as soon as the app reads its state again.
      expect(await p.evaluate(() => fetch('/client/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ global_name: 'Sam' }) }).then((r) => r.status))).toBe(200)
      await expect.poll(() => step.count()).toBe(0)
      await invite.click()
      await p.getByRole('textbox', { name: 'Username' }).waitFor()
      expect(await told.count()).toBe(0)
      await close()
      await expect.poll(() => help.allTextContents()).toEqual([expect.stringMatching(/one-off.*project/i)])
      expect(await create.count()).toBe(0)
      if (!phone) {
        expect(await hub.twin.prisma.channel.count({ where: { guildId: garden.id } })).toBe(0)
        await p.locator('.rail button[aria-label^="Garden"]').click()
        const link = p.locator('.welcome > p').getByRole('button', { name: '#general' })
        await link.waitFor()
        expect(await p.locator('.welcome > p').innerText()).toBe('Ask your agent in #general.')
        await link.click()
        await expect.poll(() => new URL(p.url()).hash).toBe(here)
        await expect.poll(() => box.inputValue()).toBe('Still a draft')
      }
      const hello = await fetch(hub.localUrl + '/hub/hello', {
        method: 'POST', headers: { authorization: `Bot ${demo.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify({ features: ['projects'] }),
      })
      expect(hello.status).toBe(200)
      const publish = async () => hub.events.send('MACHINES_UPDATE', await hub.sessions.machines(), { hubOwner: true })
      await publish()
      await create.waitFor()
      expect(await help.allTextContents()).toEqual([expect.stringMatching(/one-off.*start a new project/i)])
      expect(await gap.restart('.start-project'), 'it went or changed as the hub restarted').toHaveLength(1)
      await demo.bot.destroy()
      await expect.poll(() => hub.machineProjects.available('workstation')).toBe(false)
      await publish()
      await create.waitFor({ state: 'detached' })
      expect(await help.count()).toBe(0)
      await pairedDevice(hub, 'tablet')
      await p.reload()
      await start.waitFor()
      await expect.poll(() => start.locator('.welcome-step').count()).toBe(0)
      expect(await box.inputValue()).toBe('Still a draft')
      expect(new URL(p.url()).hash).toBe(here)
    } finally { await f.stop() }
  }, 45_000)
}
