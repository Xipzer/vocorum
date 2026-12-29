// What a direct chat tells him while he is elsewhere in the app: its notice, its place on the rail and in Messages, muted and
// not, and what its bell offers.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { generateSnowflake } from 'discord-digital-twin/src/snowflake'
import { backToList, behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, kim = '', dm = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'dm-maker')
  kim = (await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'kim' } })).user.id
  dm = (await owner.json('/client/dms', { method: 'POST', json: { user_id: kim } })).id
}, 120_000)
afterAll(async () => { await f?.stop() })

const file = () => ({ id: generateSnowflake(), filename: 'boat.png', content_type: 'image/png', size: 3, url: `${f.hub.localUrl}/attachments/1/boat.png`, proxy_url: `${f.hub.localUrl}/attachments/1/boat.png` })
const says = (content: string, more: object = {}) =>
  f.hub.twin.mirrorMessage({ id: generateSnowflake(), channelId: dm, authorId: kim, content, timestamp: new Date(), ...more } as Parameters<typeof f.hub.twin.mirrorMessage>[0])
const mute = async (until: number | null) => { await f.hub.store.setNotificationSetting(f.owner, dm, { level: null, muted_until: until }); f.hub.events.send('NOTIFICATION_SETTINGS_UPDATE', { scope_id: dm, level: null, muted_until: until }, { userId: f.owner }) }

test.skipIf(!behaviour).each(['desktop', 'phone'] as const)('on a %s', async (size) => {
  const phone = size === 'phone', p = await f.page(size, { theme: 'dark' }, { touch: phone })
  const press = (name: string | RegExp) => { const b = p.getByRole('button', { name }).first(); return phone ? b.tap() : b.click() }
  const notice = p.locator('.notice'), rail = p.locator(`.rail-item[href="#/c/${dm}"]`), row = p.locator(`.dm-row[data-nav="${dm}"]`)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await says('', { attachments: [file(), file()] })
    await notice.getByText('Image and 1 more', { exact: true }).waitFor()
    // A finger has no X: it goes by itself.
    if (!phone) await p.locator('.notice-close').click()
    await expect.poll(() => notice.count(), { timeout: 15_000 }).toBe(0)

    if (phone) await backToList(p)
    await rail.waitFor()
    await mute(Date.now() + 3_600_000)
    await expect.poll(() => rail.count()).toBe(0)
    await says('while muted')
    // The rail's own button says nothing of it either.
    const home = p.locator('.rail-item[aria-label="Direct Messages"]').first()
    expect(await home.getAttribute('aria-description')).toBe(null)
    if (phone) {
      await home.tap()
      await row.getByText('while muted').waitFor()
      expect(await row.getAttribute('class')).toMatch(/\bmuted\b/)
      expect(await row.getAttribute('class')).not.toMatch(/\bunread\b/)
      expect(await row.locator('.badge').count()).toBe(0)
    }
    expect(await notice.count()).toBe(0)
    await mute(null)
    await rail.first().waitFor()

    // Every message there is to him: no levels, and no list of mentions.
    await f.go(p, `#/c/${dm}`)
    await p.locator('.chat').getByText('while muted').last().waitFor()
    if (!phone) {
      await press('Notification Settings')
      await p.locator('.sheet-item').first().waitFor()
      expect((await p.locator('.sheet-item').allInnerTexts()).map((t) => t.trim())).toEqual(['Mute Conversation', expect.stringMatching(/^Turn (On|Off) Notifications on This Device$/)])
    }

    f.hub.events.send('FRIENDS_CHANGED', { came: { name: 'Robin', channel: dm } }, { userId: f.owner })
    await p.getByText('Robin is connected with you now').waitFor()
  } finally { await p.context().close() }
}, 90_000)
