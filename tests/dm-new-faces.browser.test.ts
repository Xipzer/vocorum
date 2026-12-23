// Whom to write to shows each person's picture, not one mark for all; and a forum's tags stay put as a post is begun.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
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
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.rail-item[aria-label="Direct messages"]').first().click()
    await p.getByRole('button', { name: /New message/i }).first().click()
    const face = p.locator('.sheet-item', { hasText: 'robin' }).locator('> .avatar')
    await face.waitFor()
    await expect.poll(async () => { const b = (await face.boundingBox())!; return [Math.round(b.width), Math.round(b.height)] }).toEqual([across, across])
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
