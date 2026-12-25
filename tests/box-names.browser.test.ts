// A person or a channel in the message box, and in a message that is edited, is written as its name; the hub has the id.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const ids: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold({ motion: true })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${f.demo.website.id}`)
  for (const username of ['sam.one', 'sam.two']) {
    const id = await p.evaluate(async ([guild, name]) => (await (await fetch(`/client/guilds/${guild}/invites`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: name }) })).json()).user.id as string, [f.hub.options.config.guildId, username] as const)
    await f.hub.twin.prisma.user.update({ where: { id }, data: { globalName: 'Sam Stone' } })
    ids.push(id)
  }
  await p.context().close()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const box = (p: Page) => p.locator('.composer textarea').first()
const sent = (id: string) => f.hub.twin.prisma.message.findMany({ where: { channelId: id }, orderBy: { id: 'asc' } }).then((all) => all.map((m) => m.content))
const pick = async (p: Page, typed: string, row = 0) => {
  await p.keyboard.type(typed)
  await p.locator('.suggest [role=option]').nth(row).waitFor()
  for (let i = 0; i < row; i++) await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Enter')
}
const open = async (name: string) => {
  const { id } = await f.demo.kimaki.threads.create({ name })
  const p = await f.page('desktop')
  await f.go(p, `#/c/${id}`)
  await box(p).click()
  return { p, id }
}

test.skipIf(!behaviour)('a person picked with @ is their name in the box and in an edit, and their id on the hub', async () => {
  const { p, id } = await open('One name')
  try {
    await pick(p, 'ask @Sam')
    expect(await box(p).inputValue()).toBe('ask @Sam Stone ')
    await p.keyboard.type('about `@Sam Stone`, not a@Sam Stone')
    await p.keyboard.press('Enter')
    const words = `ask <@${ids[0]}> about \`@Sam Stone\`, not a@Sam Stone`
    await expect.poll(() => sent(id)).toEqual([words])
    // Only what the hub has answered for can be edited: until then its row is still sending.
    await p.locator('.message:not(.sending) .mention', { hasText: '@Sam Stone' }).waitFor()
    await p.keyboard.press('ArrowUp')
    const field = p.locator('.edit-box textarea')
    expect(await field.inputValue()).toBe('ask @Sam Stone about `@Sam Stone`, not a@Sam Stone')
    await p.keyboard.type(' today')
    await p.keyboard.press('Enter')
    await field.waitFor({ state: 'detached' })
    await expect.poll(() => sent(id)).toEqual([`${words} today`])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('two people of one name stay two people, in a draft and after a restart too', async () => {
  const { p, id } = await open('Two of a name')
  try {
    await pick(p, '@Sam')
    await pick(p, 'and @Sam', 1)
    const words = '@Sam Stone and @Sam Stone (2) '
    expect(await box(p).inputValue()).toBe(words)
    await p.reload()
    await expect.poll(() => box(p).inputValue()).toBe(words)
    await box(p).press('End')
    await p.keyboard.type('please')
    await p.keyboard.press('Enter')
    await expect.poll(() => sent(id)).toEqual([`<@${ids[0]}> and <@${ids[1]}> please`])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a channel, a copied mention and a quoted message come in by name; Undo takes a name out in one step', async () => {
  const { p, id } = await open('Ways in (a+b) - c/d?')
  const website = f.demo.website, name = `#${website.name}`
  try {
    await pick(p, `see #${website.name}`)
    expect(await box(p).inputValue()).toBe(`see ${name} `)
    await p.keyboard.press('ControlOrMeta+z')
    expect(await box(p).inputValue()).not.toContain(`${name} `)
    await box(p).fill('')
    await pick(p, '#Ways')
    await p.keyboard.type(`${name} ${name}-old `)
    await box(p).evaluate((el, text) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, `<@${ids[0]}>`)
    expect(await box(p).inputValue()).toBe(`#Ways in (a+b) - c/d? ${name} ${name}-old @Sam Stone`)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Enter')
    await expect.poll(() => sent(id)).toEqual([`<#${id}> <#${website.id}> ${name}-old <@${ids[0]}>`])
    const row = p.locator('.message', { hasText: '-old' }).last()
    await row.focus()
    await p.keyboard.press('q')
    await expect.poll(() => box(p).inputValue()).toBe(`> #Ways in (a+b) - c/d? ${name} ${name}-old @Sam Stone\n`)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a scheduled message has the id, and is edited by name', async () => {
  const { p, id } = await open('Later')
  try {
    await pick(p, 'remind @Sam')
    await p.getByRole('button', { name: 'Add to message' }).click()
    await p.getByRole('menuitem', { name: 'Schedule message' }).click()
    const asked = p.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/client/schedules'))
    await p.getByRole('menuitem', { name: /In 1 hour/ }).click()
    expect((await asked).postDataJSON()).toMatchObject({ channel_id: id, content: expect.stringMatching(new RegExp(`^remind <@${ids[0]}>`)) })
    await expect.poll(() => box(p).inputValue()).toBe('')
  } finally { await p.context().close() }
}, 60_000)
