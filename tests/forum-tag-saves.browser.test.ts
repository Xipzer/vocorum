// A forum's tags in its settings, when a save is refused, cannot reach the hub or is slow: a new
// tag's name and emoji stay in the form until the hub has them, and a second change made while the
// first is still being saved does not undo it (each save sends the forum's whole list of tags).
// Both engines (FOLD_ENGINE=webkit).

import { ChannelType, type ForumChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const check = test.skipIf(!behaviour)
let f: Fold
beforeAll(async () => {
  if (behaviour) f = await startFold()
}, 60_000)
afterAll(async () => {
  await f?.stop()
})

type Answer = 'pass' | 'refuse' | 'drop'
async function settings(name: string, answer: (n: number) => Answer | Promise<Answer>) {
  const guild = f.demo.kimaki.guild
  const forum = (await guild.channels.create({ name, type: ChannelType.GuildForum })) as ForumChannel
  await forum.setAvailableTags([{ name: 'bug' }, { name: 'docs' }])
  const p = await f.page('desktop')
  const sent: string[][] = []
  await p.route(`**/client/channels/${forum.id}/settings`, async (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback()
    sent.push((r.request().postDataJSON().available_tags as Array<{ name: string }>).map((t) => t.name))
    const act = await answer(sent.length)
    if (act === 'refuse') return r.fulfill({ status: 403, json: { error: 'You cannot change these tags.' } })
    if (act === 'drop') return r.abort()
    return r.fallback()
  })
  await f.go(p, `#/c/${forum.id}`)
  await p.locator(`[data-nav="${forum.id}"]`).hover()
  await p.locator(`[data-nav="${forum.id}"] .row-gear`).click()
  const dialog = p.getByRole('dialog', { name: 'Channel settings' })
  const saved = async () => {
    const row = await f.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: forum.id } })
    return (JSON.parse(String(row.availableTags)) as Array<{ id: string; name: string; moderated: boolean; emoji_name: string | null }>)
  }
  const names = async () => (await saved()).map((t) => t.name)
  return { p, sent, dialog, saved, names, tag: dialog.getByRole('textbox', { name: 'Tag name', exact: true }), field: dialog.getByRole('textbox', { name: 'New tag name' }) }
}

for (const failure of ['refuse', 'drop'] as const) {
  check(`a new tag the hub did not save (${failure}) stays in the form with its emoji`, async () => {
    const s = await settings(`tags-${failure}`, (n) => (n === 1 ? failure : 'pass'))
    try {
      const emoji = s.dialog.getByRole('button', { name: 'Emoji for the new tag' })
      await emoji.click()
      await s.p.getByRole('textbox', { name: 'Search emoji' }).fill('bug')
      await s.p.locator('.emoji-picker .emoji-cell').first().click()
      const chosen = emoji.locator('.emoji, .emoji-text')
      await expect.poll(() => chosen.count()).toBe(1)
      await s.field.fill('question')
      await s.field.press('Enter')
      await s.dialog.getByText(failure === 'refuse' ? 'You cannot change these tags.' : "Can't reach the hub", { exact: false }).waitFor()
      expect(await s.field.inputValue()).toBe('question')
      expect(await chosen.count()).toBe(1)
      expect(await s.names()).toEqual(['bug', 'docs'])

      await s.field.press('Enter')
      await expect.poll(s.names).toEqual(['bug', 'docs', 'question'])
      expect((await s.saved())[2]!.emoji_name).toBeTruthy()
      await expect.poll(() => s.field.inputValue()).toBe('')
      expect(s.sent).toHaveLength(2)
    } finally {
      await s.p.context().close()
    }
  }, 60_000)
}

check('a second change made while the first is being saved keeps both', async () => {
  const gate = Promise.withResolvers<void>()
  const s = await settings('tags-overlap', (n) => (n === 1 ? gate.promise.then(() => 'pass') : 'pass'))
  try {
    await s.tag.first().fill('defect')
    await s.tag.first().press('Enter')
    await expect.poll(() => s.sent.length).toBe(1)
    await s.dialog.getByRole('switch', { name: 'Only moderators apply docs' }).click()
    // Long enough for a second save sent at once to reach the hub first.
    await s.p.waitForTimeout(400)
    gate.resolve()
    await expect.poll(async () => (await s.saved()).map((t) => [t.name, t.moderated])).toEqual([['defect', false], ['docs', true]])
    await s.p.waitForTimeout(400)
    expect((await s.saved()).map((t) => [t.name, t.moderated])).toEqual([['defect', false], ['docs', true]])
    expect(s.sent).toHaveLength(2)
  } finally {
    gate.resolve()
    await s.p.context().close()
  }
}, 60_000)

check('a refused change does not hold back or undo the next one', async () => {
  const gate = Promise.withResolvers<void>()
  const s = await settings('tags-after-refusal', (n) => (n === 1 ? gate.promise.then(() => 'refuse') : 'pass'))
  try {
    await s.tag.first().fill('defect')
    await s.tag.first().press('Enter')
    await expect.poll(() => s.sent.length).toBe(1)
    await s.field.fill('question')
    await s.field.press('Enter')
    gate.resolve()
    await expect.poll(s.names).toEqual(['bug', 'docs', 'question'])
    // What he typed over the first tag is still there to save again.
    expect(await s.tag.first().inputValue()).toBe('defect')
    await s.dialog.getByText('You cannot change these tags.').waitFor()
  } finally {
    gate.resolve()
    await s.p.context().close()
  }
}, 60_000)
