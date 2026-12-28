// "Skip the tips" under the first steps: one press turns the tips off for him everywhere, and nothing moves for it.
import { expect, test } from 'vitest'
import { behaviour, startEmptyFold, stepsOpen } from './fold-kit.ts'

for (const phone of [false, true]) test.skipIf(!behaviour)(`${phone ? 'phone' : 'desktop'}: the first steps end with Skip the tips; a refusal brings it back and says so`, async () => {
  const f = await startEmptyFold()
  await stepsOpen(f)
  try {
    const owner = f.hub.options.config.ownerUserId
    const general = await f.hub.twin.prisma.channel.findFirstOrThrow({ where: { guildId: f.hub.options.config.guildId, name: 'general', type: 0 } })
    const p = await f.page(phone ? 'phone' : 'desktop', {}, phone ? { ios: true } : {})
    await f.go(p, `#/c/${general.id}`)
    const skip = p.getByRole('button', { name: 'Skip the tips' })
    await skip.waitFor()
    if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/skip-${phone ? 'phone' : 'desktop'}.png` })
    const press = () => phone ? skip.tap() : skip.click()
    const places = () => p.locator('.welcome-step').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().top)))
    const before = await places()

    await p.route('**/client/tips', (r) => r.fulfill({ status: 503, json: { error: 'busy' } }), { times: 1 })
    await press()
    await p.locator('.welcome-steps [role=alert]').waitFor()
    expect(await skip.isVisible()).toBe(true)
    expect(await f.hub.store.tips(owner)).toEqual({})

    await press()
    await skip.waitFor({ state: 'hidden' })
    await expect.poll(() => f.hub.store.tips(owner)).toEqual({ off: 1 })
    await expect.poll(places).toEqual(before)

    await p.reload()
    await p.locator('.welcome-step').first().waitFor()
    expect(await p.getByText('Skip the tips').count()).toBe(0)
  } finally { await f.stop() }
}, 120_000)
