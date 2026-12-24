// A channel carries one sign wherever it is named: a forum, a voice room, an announcement channel and a
// private one look the same in the quick switcher and the server's settings as in the channel list. In a
// message a mention shows its kind, without the lock.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator } from 'playwright-core'
import { ChannelType, PermissionFlagsBits } from 'discord.js'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold
const ids: Record<string, string> = {}

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const { guild, parentId } = f.demo.website
  for (const [name, type] of [['sign-forum', ChannelType.GuildForum], ['sign-voice', ChannelType.GuildVoice], ['sign-news', ChannelType.GuildAnnouncement], ['sign-open', ChannelType.GuildText]] as const)
    ids[name] = (await guild.channels.create({ name, type, parent: parentId! })).id
  ids['sign-closed'] = (await (await pairedDevice(f.hub, 'fixture')).json(`/client/guilds/${guild.id}/channels`, {
    method: 'POST', json: { name: 'sign-closed', type: 0, parent_id: parentId, permission_overwrites: [{ id: guild.id, type: 0, allow: '0', deny: String(PermissionFlagsBits.ViewChannel) }] },
  })).id
  await f.demo.website.send(`Look into ${Object.values(ids).map((id) => `<#${id}>`).join(' and ')} today.`)
  await f.hub.events.flush()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const sign = (row: Locator) => row.locator('svg').first().evaluate((el) => [...el.querySelectorAll('path')].map((d) => d.getAttribute('d')).join(' '))

test.skipIf(!ready)('a channel has the sign of its row in the list wherever it is named', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const listed: Record<string, string> = {}
    for (const [name, id] of Object.entries(ids)) {
      const row = p.locator(`.sidebar [data-nav="${id}"]`)
      await row.waitFor()
      // A computer's plain # is the row's own text.
      listed[name] = await row.locator('.hash').innerText() === '#' ? '' : await sign(row.locator('.hash'))
    }
    expect(new Set(Object.values(listed)).size).toBe(5)

    const mentions = p.locator('.message', { hasText: 'Look into' }).last().locator('.mention')
    expect(await mentions.count()).toBe(5)
    const said = await Promise.all(Object.keys(ids).map((_, i) => sign(mentions.nth(i))))
    listed['sign-open'] = said[3]!
    expect(said).toEqual([listed['sign-forum'], listed['sign-voice'], listed['sign-news'], listed['sign-open'], listed['sign-open']])
    expect(new Set(Object.values(listed)).size).toBe(5)

    await p.keyboard.press('Control+k')
    for (const name of Object.keys(ids)) {
      await p.locator('.switcher input').fill(name)
      const row = p.locator('.switcher [role=option]', { hasText: name }).first()
      await row.waitFor()
      expect(await sign(row), name).toBe(listed[name])
    }
    await p.keyboard.press('Escape')

    // The form a channel is made in shows the sign it will have, level with its word.
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Create Channel' }).click()
    const kinds = p.getByRole('radiogroup', { name: 'Channel Type' }).locator('.settings-radio-text > span')
    await kinds.first().waitFor()
    expect(await Promise.all([0, 1, 2, 3].map((i) => sign(kinds.nth(i))))).toEqual(['sign-open', 'sign-voice', 'sign-forum', 'sign-news'].map((name) => listed[name]))
    expect(await kinds.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))).toEqual([20, 20, 20, 20])
    if (process.env['SIGN_SHOTS']) await p.getByRole('dialog').screenshot({ path: `${process.env['SIGN_SHOTS']}/create.png` })
    await p.keyboard.press('Escape')
    await p.getByRole('dialog').waitFor({ state: 'detached' })

    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Channels$/ }).click()
    for (const name of Object.keys(ids)) {
      const row = p.locator('.settings-channel', { hasText: name })
      await row.waitFor()
      expect(await sign(row), name).toBe(listed[name])
    }
  } finally { await p.context().close() }
}, 60_000)
