// One source for a person's picture: every surface reads the picture's version from the hub's
// state, and a picture brought over from Discord after the person was (their bytes arriving after
// the hub already knew their hash) shows everywhere at once, where it used to stay without one in
// the places that asked too early until he set it again by hand.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ActivityType } from 'discord.js'
import { ownColour } from '../src/own-colour.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const SAM = '970000000000000001'
const BOT = '970000000000000077'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guildId = f.hub.options.config.guildId
  // Sam, mirrored from Discord with a picture whose bytes have not come yet.
  await f.hub.twin.mirrorUser({ id: SAM, username: 'sam', globalName: 'Sam', avatar: 'd1scordh4sh' })
  await f.hub.twin.mirrorMember({ guildId, userId: SAM })
  await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: SAM, content: 'Morning, Sam here.' })
  if (process.env['FOLD_SHOTS']) await f.hub.settings.setMirroredAvatar(SAM, PNG)
  // The demo machine's own Discord bot, with its picture, merged into the machine's row.
  await f.hub.twin.mirrorUser({ id: BOT, username: 'Workstation PC', avatar: 'b0th4sh', bot: true })
  await f.hub.twin.mirrorMember({ guildId, userId: BOT })
  await f.hub.settings.setMirroredAvatar(BOT, PNG)
  await f.hub.mirror.machineBot('workstation', { discord_user_id: BOT, name: 'Workstation PC' })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Each surface's picture of Sam: 'img' once it loaded, 'plain' while there is none.
const pictures = (p: Page) =>
  p.evaluate((id) => {
    const of = (el: Element | null) => (!el ? null : el.tagName === 'IMG' ? ((el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0 ? 'img' : 'loading') : 'plain')
    const message = [...document.querySelectorAll('.message')].find((m) => m.textContent?.includes('Morning, Sam here.'))
    const member = [...document.querySelectorAll('.members-panel .member')].find((m) => m.textContent?.includes('Sam'))
    return { message: of(message?.querySelector('.avatar') ?? null), member: of(member?.querySelector('.avatar') ?? null), id }
  }, SAM)

test.skipIf(!behaviour)('a picture from Discord that arrives after the person shows in the chat and the member list at once', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.message', { hasText: 'Morning, Sam here.' }).waitFor()
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  await p.locator('.members-panel .member', { hasText: 'Sam' }).waitFor()
  // Asked before the bytes came: none, in both places.
  await expect.poll(() => pictures(p).then((x) => [x.message, x.member])).toEqual(['plain', 'plain'])
  // The machine sends the bytes: both show the picture, with no reload and no reconnect.
  await f.hub.settings.setMirroredAvatar(SAM, PNG)
  await expect.poll(() => pictures(p).then((x) => [x.message, x.member]), { timeout: 5000 }).toEqual(['img', 'img'])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('every surface reads the version from the hub: a new picture shows in the chat and the member list alike', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.message', { hasText: 'Morning, Sam here.' }).waitFor()
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  await p.locator('.members-panel .member', { hasText: 'Sam' }).waitFor()
  await f.hub.twin.simulateUserUpdate({ userId: SAM, avatar: 'n3wh4sh' })
  const versions = () =>
    p.evaluate(() => {
      const v = (el: Element | null | undefined) => (el instanceof HTMLImageElement ? new URL(el.src.split('#').at(-1)!, location.href).searchParams.get('v') : null)
      const message = [...document.querySelectorAll('.message')].find((m) => m.textContent?.includes('Morning, Sam here.'))
      const member = [...document.querySelectorAll('.members-panel .member')].find((m) => m.textContent?.includes('Sam'))
      return [v(message?.querySelector('.avatar')), v(member?.querySelector('.avatar'))]
    })
  await expect.poll(versions, { timeout: 5000 }).toEqual(['n3wh4sh', 'n3wh4sh'])
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a machine and its Discord bot in one row keep the bot\'s picture and the machine\'s line', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  const row = p.locator('.members-panel .member', { hasText: 'Workstation PC' })
  await row.waitFor()
  expect(await row.count()).toBe(1)
  // The bot's own picture (the machine has no icon of its own here), on its row and its messages alike.
  const pictureOf = (l: ReturnType<Page['locator']>) => l.evaluate((el) => (el instanceof HTMLImageElement ? new URL(el.src.split('#').at(-1)!, location.href).pathname : el.textContent))
  await expect.poll(() => pictureOf(row.locator('.avatar'))).toBe(`/client/avatars/${BOT}`)
  await expect.poll(() => pictureOf(p.locator('.message', { hasText: 'Deployed' }).locator('.message-head .avatar'))).toBe(`/client/avatars/${BOT}`)
  // Its line stays: what the machine says it is doing, online.
  f.demo.bot.user!.setPresence({ activities: [{ type: ActivityType.Custom, name: 'Custom Status', state: 'Working in 5 threads' }] })
  await expect.poll(() => row.locator('.member-note').textContent(), { timeout: 5000 }).toBe('Working in 5 threads')
  expect(await row.locator('.presence').getAttribute('class')).toContain('online')
  f.demo.bot.user!.setPresence({ activities: [] })
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the member list with Sam and the machine, ${theme}`, async () => {
    const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    await p.locator('.members-panel .member', { hasText: 'Sam' }).waitFor()
    await p.waitForTimeout(600)
    await still(p, `members-${theme}`)
    await p.context().close()
  }, 60_000)

// His own is without a picture only when the hub says he has none: a picture that would not
// load once (the hub restarting under a deploy, a proxy's 502) loads again by itself, in the user
// panel and his messages at once, with no reconnect. A 404 is remembered and not asked again.
test.skipIf(!behaviour)('a picture that fails to load once comes back by itself; one the hub does not have stays away', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  const me = f.owner
  expect(await p.evaluate(async (png) => (await fetch('/client/me/avatar', { method: 'PUT', body: new Uint8Array(png) })).status, [...PNG])).toBe(200)
  // The next asks for his picture fail as a proxy does while the hub restarts.
  let failing = 2, asks = 0
  await p.route(`**/client/avatars/${me}*`, async (route) => {
    asks++
    if (failing > 0) { failing--; return route.fulfill({ status: 502, body: 'Bad gateway' }) }
    return route.fallback()
  })
  // Sam's picture is not on the hub at all (a 404).
  let samAsks = 0
  await p.route(`**/client/avatars/${SAM}*`, (route) => { samAsks++; return route.fulfill({ status: 404, body: 'No avatar' }) })
  // Nothing of either lies on the device.
  await p.addInitScript(() => void indexedDB.deleteDatabase('vocorum-faces'))
  await p.reload()
  await p.locator('.sidebar .channel').first().waitFor()
  const panel = p.locator('.user-panel-me .avatar')
  // None for a moment, then his picture, with no reconnect.
  await expect.poll(() => panel.evaluate((el) => el.tagName), { timeout: 10_000 }).toBe('IMG')
  await expect.poll(() => panel.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0), { timeout: 10_000 }).toBe(true)
  // Sam's: none, asked about once, not again and again.
  await p.unroute(`**/client/avatars/${me}*`)
  samAsks = 0
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  const sam = p.locator('.members-panel .member', { hasText: 'Sam' }).locator('.avatar')
  await expect.poll(() => sam.evaluate((el) => el.tagName)).toBe('SPAN')
  await p.waitForTimeout(3_000)
  expect(samAsks).toBeLessThanOrEqual(2)
  expect(asks).toBeGreaterThan(2)
  await p.context().close()
}, 60_000)

// The check of a failed picture has an end, against the hub itself (no stand-in answers): it reads
// the 404's status and lets the body go. Left unread, the request stayed open for as long as the
// page lived, and the page's network never came to rest (two review-defects tests waited on it).
test.skipIf(!behaviour)('a picture the hub does not have: one check, which ends, and the network comes to rest', async () => {
  const PAT = '970000000000000002'
  await f.hub.twin.mirrorUser({ id: PAT, username: 'pat', globalName: 'Pat', avatar: 'n0bytesyet' })
  await f.hub.twin.mirrorMember({ guildId: f.hub.options.config.guildId, userId: PAT })
  await f.hub.twin.simulateUserMessage({ channelId: f.demo.website.id, userId: PAT, content: 'Pat here, no picture.' })
  const p = await f.page()
  const checks = { made: 0, ended: 0 }
  const check = (r: { url(): string; resourceType(): string }) => r.url().includes(`/client/avatars/${PAT}`) && r.resourceType() === 'fetch'
  p.on('request', (r) => void (check(r) && checks.made++))
  p.on('requestfinished', (r) => void (check(r) && checks.ended++))
  p.on('requestfailed', (r) => void (check(r) && checks.ended++))
  await f.go(p, `#/c/${f.demo.website.id}`)
  const pat = p.locator('.message', { hasText: 'Pat here, no picture.' }).locator('.avatar')
  await expect.poll(() => pat.evaluate((el) => el.tagName)).toBe('SPAN')
  await p.waitForLoadState('networkidle', { timeout: 8_000 })
  expect(checks).toEqual({ made: 1, ended: 1 })
  // Shown again elsewhere (the member list), it is not asked about again.
  await p.getByRole('button', { name: 'Members', exact: true }).click()
  await expect.poll(() => p.locator('.members-panel .member', { hasText: 'Pat' }).locator('.avatar').evaluate((el) => el.tagName)).toBe('SPAN')
  await p.waitForTimeout(500)
  expect(checks).toEqual({ made: 1, ended: 1 })
  await p.context().close()
}, 60_000)

// The tries have an end too: a picture that will not load (not a 404: the hub has it, it never
// arrives) is tried again after 2, 5, 15 and 60 s, and then left, as a 404 is.
test.skipIf(!behaviour)('a picture that never loads is tried four more times, then left', async () => {
  const p = await f.page()
  await f.go(p, `#/c/${f.demo.website.id}`)
  const me = f.owner
  // None before it, which would stand meanwhile.
  expect(await p.evaluate(async () => (await fetch('/client/me/avatar', { method: 'DELETE' })).status)).toBe(200)
  // From here his picture never arrives. The page's clock stands still and moves only when the
  // test moves it, so the waits pass at once and nothing passes by itself.
  let asks = 0
  await p.route(`**/client/avatars/${me}*`, (route) => { asks++; return route.fulfill({ status: 502, body: 'Bad gateway' }) })
  await p.clock.install()
  await p.clock.pauseAt(Date.now() + 1_000)
  expect(await p.evaluate(async (png) => (await fetch('/client/me/avatar', { method: 'PUT', body: new Uint8Array(png) })).status, [...PNG, 0])).toBe(200)
  const panel = p.locator('.user-panel-me .avatar')
  await expect.poll(() => panel.evaluate((el) => el.tagName)).toBe('SPAN')
  // A try is over when his picture was asked for and checked, and nothing more follows.
  const tried = async () => {
    await expect.poll(() => asks).toBeGreaterThanOrEqual(2)
    for (let last = -1; last !== asks; ) { last = asks; await p.waitForTimeout(400) }
    return asks
  }
  let total = await tried()
  for (const wait of [2_000, 5_000, 15_000, 60_000]) {
    // Nothing until its wait is over; then one more try.
    await p.clock.fastForward(wait - 500)
    await p.waitForTimeout(300)
    expect(asks).toBe(total)
    asks = 0
    await p.clock.fastForward(1_000)
    total = await tried()
  }
  // The fourth try failed as well: it is left, however long he waits.
  await p.clock.fastForward(120_000)
  await p.waitForTimeout(500)
  expect(asks).toBe(total)
  expect(await panel.evaluate((el) => el.tagName)).toBe('SPAN')
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('a machine whose bot has no picture has one colour, in Server Settings as in the chat', async () => {
  const bare = '970000000000000078'
  await f.hub.twin.mirrorUser({ id: bare, username: 'Attic', avatar: null, bot: true })
  await f.hub.twin.mirrorMember({ guildId: f.hub.options.config.guildId, userId: bare })
  const p = await f.page()
  await rewriteState(p, (state) => ({ ...state, machine_bots: { ...state.machine_bots, attic: { discord_user_id: bare, name: 'Attic' } } }))
  expect(ownColour('attic')).not.toBe(ownColour(bare))
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').first().click()
  await p.getByRole('menuitem', { name: 'Server Settings' }).click()
  await p.locator('.settings-nav-item', { hasText: 'Members' }).click()
  const face = p.locator('.settings-member', { hasText: 'Attic' }).locator('.avatar.plain')
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(ownColour('attic').slice(at, at + 2), 16))
  await expect.poll(() => face.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(`rgb(${red}, ${green}, ${blue})`)
  await p.context().close()
}, 60_000)
