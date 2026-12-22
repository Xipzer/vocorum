// A server's name in the rail says who is in a call there, as Discord's tooltip does: their pictures under it, at most
// five, or four and the rest as a number, and they follow while it is up. A server with no call has its name alone.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { memberDevice, rewriteState } from './helpers.ts'

let f: Fold
const people: string[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 8; i++) people.push((await memberDevice(f.hub, `guest${i}`)).userId)
}, 120_000)
afterAll(async () => { await f?.stop() })

test.skipIf(!behaviour)('the tooltip of a server shows who is in a call in it', async () => {
  const club = await f.hub.store.addGuild('Quiet club')
  await f.hub.reload()
  const home = f.hub.options.config.guildId, p = await f.page('desktop')
  let here = 2
  await rewriteState(p, (s) => ({ ...s, voice_states: people.slice(0, here).map((user_id) => ({ user_id, guild_id: home, channel_id: f.demo.kimaki.id, session_id: user_id, self_mute: false, self_deaf: false })) }))
  const tile = (id: string) => p.locator(`.rail [data-server="${id}"]`), call = p.locator('.tip .tip-call')
  const reread = async () => { const answer = p.waitForResponse('**/client/state'); f.hub.events.send('GUILD_CREATE', { id: club.id, name: club.name, icon: null }, { guildId: club.id }); await answer }
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await tile(home).hover()
    await expect.poll(() => call.locator('.avatar').count()).toBe(2)
    expect(await tile(home).getAttribute('aria-label')).toContain('in a call: guest0, guest1')
    if (process.env['RAIL_CALL_STILL']) { await p.waitForTimeout(400); await p.screenshot({ path: `${process.env['RAIL_CALL_STILL']}-2.png`, clip: { x: 0, y: 0, width: 420, height: 220 } }) }
    here = 8
    await reread()
    await expect.poll(() => call.innerText()).toContain('+4')
    expect(await call.locator('.avatar').count()).toBe(4)
    expect(await call.evaluate((el) => el.scrollWidth <= el.clientWidth && el.querySelector('svg')!.clientWidth === 16)).toBe(true)
    const box = (await p.locator('.tip').boundingBox())!, r = (await tile(home).boundingBox())!
    expect(box.x).toBeGreaterThan(r.x + r.width / 2)
    expect(Math.abs(box.y + box.height / 2 - r.y - r.height / 2)).toBeLessThanOrEqual(2)
    if (process.env['RAIL_CALL_STILL']) await p.screenshot({ path: `${process.env['RAIL_CALL_STILL']}-8.png`, clip: { x: 0, y: 0, width: 420, height: 220 } })
    here = 0
    await reread()
    await expect.poll(() => call.count()).toBe(0)
    expect(await p.locator('.tip').innerText()).toBe(f.hub.options.config.guildName)
    here = 2
    await reread()
    await tile(club.id).hover()
    await expect.poll(() => p.locator('.tip').innerText()).toBe('Quiet club')
    expect(await call.count()).toBe(0)
  } finally { await p.context().close() }
}, 45_000)
