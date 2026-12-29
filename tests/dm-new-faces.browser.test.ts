// Whom to write to shows each person's picture, not one mark for all; and a forum's tags stay put as a post is begun.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { backToList, behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice, rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const owner = await pairedDevice(f.hub, 'maker')
  const { user } = await owner.json(`/client/guilds/${f.hub.options.config.guildId}/invites`, { method: 'POST', json: { username: 'robin' } })
  await owner.json('/client/dms', { method: 'POST', json: { user_id: user.id } })
}, 60_000)
afterAll(async () => { await f?.stop() })

for (const [size, across] of [['phone', 32], ['desktop', 24]] as const) test.skipIf(!behaviour)(`${size}: New message lists people by their picture`, async () => {
  const p = await f.page(size)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    if (size === 'phone') await backToList(p)
    await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    await p.getByRole('button', { name: /New message/i }).first().click()
    const face = p.locator('.sheet-item', { hasText: 'robin' }).locator('> .avatar')
    await face.waitFor()
    await expect.poll(async () => { const b = (await face.boundingBox())!; return [Math.round(b.width), Math.round(b.height)] }).toEqual([across, across])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('New message leaves out who is in no server of his any more: their chat can only be read', async () => {
  const p = await f.page('desktop')
  try {
    // The hub's answer for a chat with somebody who left: it can be seen and read, no more.
    await rewriteState(p, (s) => ({ ...s, private_channels: s.private_channels?.map((c) => ({ ...c, permissions: '66560' })) }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.rail-item[aria-label="Direct Messages"]').first().click()
    await p.getByRole('button', { name: /New message/i }).first().click()
    await p.getByText('Invite to Server').waitFor()
    expect(await p.getByRole('menuitem').filter({ hasText: 'robin' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('phone: a forum\'s tags stay where they are when New post opens the form', async () => {
  const p = await f.page('phone'), { id } = f.demo.website
  try {
    await rewriteState(p, (s) => ({ ...s, channels: s.channels.map((c) => c.id === id ? { ...c, type: 15, available_tags: [{ id: '301', name: 'Ideas' }] } : c) as typeof s.channels }))
    await p.reload()
    await f.go(p, `#/c/${id}`)
    const at = () => p.locator('.forum-bar .forum-tag').first().evaluate((el) => el.getBoundingClientRect().top)
    const post = p.getByRole('button', { name: 'New post' })
    await post.waitFor()
    const before = await at()
    await post.click()
    await p.getByLabel('Post title').waitFor()
    expect(await at()).toBe(before)
  } finally { await p.context().close() }
}, 60_000)
