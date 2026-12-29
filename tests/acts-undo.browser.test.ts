// What Settings and a row's menu take away by one press (a picture, a tag, a role, permissions, a setting, a thread or a chat in
// his list, his status, his searches) comes back by one press as it was.
import { ChannelType, type ForumChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'
import { atRest, behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { png } from './panels-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const ask = (p: Page, method: string, path: string, body?: object) => p.evaluate(async ([m, to, json]) => {
  const r = await fetch(to, { method: m, ...(json ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) } : {}) })
  return r.status === 204 ? null : r.json()
}, [method, path, body] as const)
const press = (p: Page, on: Locator) => (p.viewportSize()!.width < 768 ? on.tap() : on.click())
const undo = async (p: Page, name = '') => {
  const it = p.getByRole('button', { name: 'Undo', exact: true })
  await it.waitFor()
  if (name && process.env['SHOTS_TO']) { await atRest(p); await p.screenshot({ path: `${process.env['SHOTS_TO']}/act-${name}-${engine}.png` }) }
  await press(p, it)
}
const open = async (size: 'desktop' | 'phone', at: string) => {
  const p = await f.page(size, {}, { touch: size === 'phone', ios: size === 'phone' })
  await f.go(p, at)
  return p
}
const settings = async (size: 'desktop' | 'phone', page: string) => {
  const p = await open(size, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') {
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    await p.locator('.settings-phone-row', { hasText: page }).first().tap()
  } else {
    await p.getByRole('button', { name: 'Settings', exact: true }).click()
    await p.getByRole('button', { name: 'User settings' }).click()
    await p.locator('.settings-nav-item', { hasText: page }).first().click()
  }
  return p
}
const bytes = (p: Page, url: string) => p.evaluate(async (to) => { const r = await fetch(to, { cache: 'no-store' }); return r.ok ? [...new Uint8Array(await r.arrayBuffer())].join() : null }, url)

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: his picture, taken off, is the same picture again`, async () => {
    const p = await settings(size, 'My Account')
    // Playwright's WebKit sends a Blob as an empty body where requests are watched: its bytes go instead.
    if (engine === 'webkit') await p.evaluate(() => { const real = window.fetch; window.fetch = async (to, how) => real(to, how?.body instanceof Blob ? { ...how, body: await how.body.arrayBuffer() } : how) })
    try {
      const edit = p.getByRole('button', { name: 'Change Avatar' })
      await edit.waitFor()
      expect(await p.evaluate(async (b) => (await fetch('/client/me/avatar', { method: 'PUT', body: new Uint8Array(b) })).status, [...png(64, 64, [10, 200, 90])])).toBe(200)
      const me = async () => (await ask(p, 'GET', '/client/state')).users.find((u: { id: string }) => u.id === f.owner)?.avatar ?? null
      await expect.poll(async () => (await me()) !== null).toBe(true)
      const was = await bytes(p, `/client/avatars/${f.owner}`)
      await press(p, edit)
      await press(p, size === 'phone' ? p.getByRole('button', { name: 'Remove', exact: true }) : p.getByRole('menuitem', { name: 'Remove Avatar' }))
      await expect.poll(me).toBe(null)
      await undo(p, `avatar-${size}`)
      await expect.poll(async () => (await me()) !== null).toBe(true)
      expect(await bytes(p, `/client/avatars/${f.owner}`)).toBe(was)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${size}: the wallpaper, taken off, is behind the chat again`, async () => {
    const p = await settings(size, 'Appearance')
    try {
      if (size === 'phone') await p.locator('.settings-item', { hasText: 'Wallpaper' }).tap()
      await p.getByLabel('Wallpaper picture').setInputFiles({ name: 'wall.png', mimeType: 'image/png', buffer: png(800, 600, [40, 60, 160]) })
      const on = () => p.evaluate(() => localStorage.getItem('chatWallpaper'))
      await expect.poll(on).toBe('on')
      await press(p, size === 'phone' ? p.getByRole('button', { name: 'Remove', exact: true }) : p.locator('.settings-item', { hasText: 'Wallpaper' }).getByRole('button', { name: 'Remove' }))
      await expect.poll(on).toBe(null)
      await undo(p, `wallpaper-${size}`)
      await expect.poll(on).toBe('on')
      await p.reload()
      await expect.poll(on).toBe('on')
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a forum\'s tag, removed, has its place and its posts again', async () => {
  const forum = (await f.demo.kimaki.guild.channels.create({ name: 'ideas', type: ChannelType.GuildForum })) as ForumChannel
  await forum.setAvailableTags([{ name: 'bug' }, { name: 'docs' }, { name: 'later' }])
  const docs = forum.availableTags.find((t) => t.name === 'docs')!.id
  await forum.threads.create({ name: 'Too bright at night', message: { content: 'x' }, appliedTags: [docs] })
  await f.hub.events.flush()
  const p = await open('desktop', `#/c/${forum.id}`)
  try {
    await p.locator(`.channel[data-nav="${forum.id}"]`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Channel' }).click()
    const tags = () => f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: forum.id } }).then((c) => JSON.parse(String(c.availableTags)).map((t: { id: string; name: string }) => `${t.name} ${t.id}`))
    const was = await tags()
    await p.getByRole('button', { name: 'Remove docs' }).click()
    await expect.poll(async () => (await tags()).length).toBe(2)
    await undo(p, 'tag')
    await expect.poll(tags).toEqual(was)
    await f.go(p, `#/c/${forum.id}`)
    await expect.poll(() => p.locator('.forum-post', { hasText: 'Too bright' }).locator('.forum-tag').allTextContents()).toEqual(['docs'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('permissions of a role in a channel, removed, are what they were', async () => {
  const guild = f.demo.website.guild, role = await guild.roles.create({ name: 'Readers' })
  const p = await open('desktop', `#/c/${f.demo.website.id}`)
  try {
    const kept = async () => { const o = (await ask(p, 'GET', '/client/state')).channels.find((c: { id: string }) => c.id === f.demo.website.id).permission_overwrites.find((x: { id: string }) => x.id === role.id); return o ? `${o.allow} ${o.deny}` : null }
    await ask(p, 'PUT', `/client/channels/${f.demo.website.id}/permissions/${role.id}`, { type: 0, allow: String(P.ATTACH_FILES), deny: String(P.SEND_MESSAGES) })
    const was = await kept()
    expect(was).toBe(`${P.ATTACH_FILES} ${P.SEND_MESSAGES}`)
    await p.locator(`.channel[data-nav="${f.demo.website.id}"]`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Channel' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Permissions$/ }).click()
    await p.locator('.settings-target', { hasText: 'Readers' }).click()
    await p.locator('.settings-overwrite-head', { hasText: 'Readers' }).getByRole('button', { name: 'Remove' }).click()
    await expect.poll(kept).toBe(null)
    await undo(p, 'permissions')
    await expect.poll(kept).toBe(was)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a thread closed from its row is open again and as old as it was', async () => {
  const p = await open('desktop', `#/c/${f.demo.website.id}`)
  try {
    const row = p.locator(`.channel[data-nav="${f.demo.thread.id}"]`), meta = () => f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: f.demo.thread.id } })
    await row.click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Close Thread' }).click()
    await expect.poll(async () => (await meta()).archived).toBe(true)
    await undo(p, 'thread')
    await expect.poll(async () => (await meta()).archived).toBe(false)
    expect((await meta()).archiveTimestamp).toBe(null)
    await row.waitFor()
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a closed thread, left, offers no way back the hub would refuse', async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Done long ago' })
  await f.hub.events.flush()
  const p = await open('desktop', `#/c/${thread.id}`)
  try {
    await ask(p, 'PATCH', `/client/channels/${thread.id}`, { archived: true })
    await p.getByRole('button', { name: 'More', exact: true }).click()
    await p.getByRole('menuitem', { name: 'Open Thread' }).waitFor()
    await p.getByRole('menuitem', { name: 'Leave Thread' }).click()
    await expect.poll(async () => (await ask(p, 'GET', '/client/state')).left_threads).toContain(thread.id)
    await p.waitForTimeout(500)
    expect(await p.getByRole('button', { name: 'Undo', exact: true }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a picture that does not arrive holds up taking it off for a moment only', async () => {
  const p = await settings('desktop', 'My Account')
  try {
    await p.getByRole('button', { name: 'Change Avatar' }).waitFor()
    await p.evaluate(async (b) => { await fetch('/client/me/avatar', { method: 'PUT', body: new Uint8Array(b) }) }, [...png(64, 64, [90, 20, 200])])
    const me = async () => (await ask(p, 'GET', '/client/state')).users.find((u: { id: string }) => u.id === f.owner)?.avatar ?? null
    await expect.poll(async () => (await me()) !== null).toBe(true)
    await p.getByRole('button', { name: 'Change Avatar' }).click()
    await p.route('**/client/avatars/**', () => {})
    await p.getByRole('menuitem', { name: 'Remove Avatar' }).click()
    await expect.poll(me, { timeout: 9_000 }).toBe(null)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a role taken from somebody by the cross on it is theirs again, beside what they have by then', async () => {
  const guild = f.demo.website.guild, [one, two, later] = await Promise.all(['Reviewer', 'Writer', 'Later'].map((name) => guild.roles.create({ name })))
  const id = snowflake()
  await f.hub.twin.prisma.user.create({ data: { id, username: 'avery', bot: false } })
  await f.hub.twin.prisma.guildMember.create({ data: { guildId: guild.id, userId: id, roles: JSON.stringify([one!.id, two!.id]) } })
  await f.hub.events.flush()
  const p = await open('desktop', `#/c/${f.demo.website.id}`)
  try {
    const roles = async () => [...(await ask(p, 'GET', '/client/state')).members[guild.id].find((m: { user_id: string }) => m.user_id === id).roles].sort()
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    await p.getByRole('dialog', { name: 'Server settings' }).getByRole('button', { name: 'Members', exact: true }).click()
    await p.getByRole('button', { name: 'Remove Reviewer from avery' }).click()
    await expect.poll(roles).toEqual([two!.id])
    await ask(p, 'PUT', `/client/guilds/${guild.id}/members/${id}/roles`, { roles: [two!.id, later!.id] })
    await expect.poll(() => p.locator('.settings-member', { hasText: 'avery' }).locator('.role-chip').count()).toBe(2)
    await undo(p, 'role')
    await expect.poll(roles).toEqual([one!.id, two!.id, later!.id].sort())
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the server\'s picture, his name\'s colour and a channel\'s own setting are what they were', async () => {
  const p = await open('desktop', `#/c/${f.demo.website.id}`), guild = f.demo.website.guildId
  try {
    if (engine === 'webkit') await p.evaluate(() => { const real = window.fetch; window.fetch = async (to, how) => real(to, how?.body instanceof Blob ? { ...how, body: await how.body.arrayBuffer() } : how) })
    const state = () => ask(p, 'GET', '/client/state')
    const icon = async () => (await state()).guilds.find((g: { id: string }) => g.id === guild)?.icon ?? null
    await p.evaluate(async ([to, b]) => { await fetch(to as string, { method: 'PUT', body: new Uint8Array(b as number[]) }) }, [`/client/guilds/${guild}/icon`, [...png(64, 64, [200, 90, 10])]] as const)
    expect(await icon()).not.toBe(null)
    const was = await bytes(p, `/client/guild-icons/${guild}`)
    await p.locator('.side-title').click()
    await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
    await p.getByRole('button', { name: 'Change Icon' }).click()
    await p.getByRole('menuitem', { name: 'Remove Icon' }).click()
    await expect.poll(icon).toBe(null)
    await undo(p, 'icon')
    await expect.poll(async () => (await icon()) !== null).toBe(true)
    expect(await bytes(p, `/client/guild-icons/${guild}`)).toBe(was)
    await p.keyboard.press('Escape')
  } finally { await p.context().close() }
  const q = await settings('desktop', 'My Account')
  try {
    const colour = async () => (await ask(q, 'GET', '/client/state')).users.find((u: { id: string }) => u.id === f.owner)?.color ?? null
    await ask(q, 'PATCH', '/client/me', { color: 0x3366cc })
    await expect.poll(colour).toBe(0x3366cc)
    await q.getByRole('button', { name: 'Reset', exact: true }).first().click()
    await expect.poll(colour).toBe(null)
    await undo(q)
    await expect.poll(colour).toBe(0x3366cc)
    const level = async () => (await ask(q, 'GET', '/client/state')).notifications.settings[f.demo.kimaki.id]?.level ?? null
    await ask(q, 'PUT', `/client/notifications/${f.demo.kimaki.id}`, { level: 'mentions', muted_until: null })
    await q.locator('.settings-nav-item', { hasText: /^Notifications$/ }).first().click()
    await q.getByRole('button', { name: 'Reset #kimaki' }).click()
    await expect.poll(level).toBe(null)
    await undo(q)
    await expect.poll(level).toBe('mentions')
  } finally { await q.context().close() }
}, 60_000)
