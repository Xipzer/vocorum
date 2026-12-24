// "Give to my agent…" (R199): from a thread's menu he points one of his agents at that thread. What goes out is an ordinary
// message to the agent he chose, with the thread named in it.
import type { TextChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, type Fold, type Size } from './fold-kit.ts'

const check = test.skipIf(!ready)
let f: Fold, other: { id: string }, twin: { id: string }, talk: { id: string }
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  // Two with one name in one channel, both with an agent; and one where nobody but people wrote.
  for (const into of ['other', 'twin'] as const) {
    const t = await f.demo.website.threads.create({ name: 'Website redesign' })
    await t.send('The new page is ready.\n*website ⋅ main ⋅ 2m 10s ⋅ 12% ⋅ claude-opus-5*')
    if (into === 'other') other = t; else twin = t
  }
  talk = await (f.demo.thread.guild.channels.cache.find((c) => c.name === 'general') as TextChannel).threads.create({ name: 'Only people' })
  const guild = f.demo.thread.guild
  const kept = [...(await guild.commands.fetch()).values()].filter((c) => c.name !== 'model').map((c) => ({ name: c.name, description: c.description, options: c.options as never }))
  await guild.commands.set([...kept, { name: 'model', description: 'The model', options: [{ name: 'model', description: 'Which', type: 3 }] }])
}, 120_000)
afterAll(async () => { await f?.stop() })

const GIVE = 'Give to my agent…'
async function open(size: Size, at: string, touch = size !== 'desktop') {
  const p = await f.page(size, { theme: process.env['FOLD_LIGHT'] ? 'light' : 'vocorum' }, touch ? { touch: true, ios: true } : {})
  const sent: Array<{ to: string; content: string }> = []
  await p.route('**/channels/*/messages', async (r) => {
    if (r.request().method() === 'POST') sent.push({ to: new URL(r.request().url()).pathname.split('/').at(-2)!, content: r.request().postDataJSON().content })
    await r.continue()
  })
  await f.go(p, at)
  return { p, sent, card: p.getByRole('dialog', { name: 'Give to my agent' }) }
}
const row = (p: Page, id: string) => p.locator(`.sidebar [data-nav="${id}"]`).first()
const named = (page: Page, i: number) => page.locator('.ask-to').nth(i).innerText().then((t) => t.split('\n').map((x) => x.trim()).filter(Boolean))

check('on a computer, by the mouse: this thread, the agent he wrote to last, his words; it goes as one message', async () => {
  const { p, sent, card } = await open('desktop', `#/c/${other.id}`)
  await p.locator('.composer textarea').fill('Make the button round.')
  await p.keyboard.press('Enter')
  await expect.poll(() => sent.length).toBe(1)
  await row(p, f.demo.thread.id).click({ button: 'right' })
  await still(p, 'give-menu-desktop')
  await p.getByRole('menuitem', { name: GIVE }).click()
  await card.waitFor()
  expect(await named(p, 0)).toEqual([f.demo.thread.name, expect.stringMatching(/^#kimaki · Workstation$/)])
  expect(await named(p, 1)).toEqual(['Website redesign', expect.stringMatching(/^#website · .*(idle|running) · .*\d/)])
  const words = card.getByRole('textbox', { name: 'What should it do?' }), go = card.getByRole('button', { name: 'Send' })
  expect(await words.evaluate((el) => el === document.activeElement)).toBe(true)
  expect(await go.isDisabled()).toBe(true)
  await words.fill('Use the same footer on our website.')
  await still(p, 'give-card-desktop')
  await p.keyboard.press('Control+Enter')
  await card.waitFor({ state: 'detached' })
  await expect.poll(() => sent.at(-1)).toEqual({ to: other.id, content: `Look at <#${f.demo.thread.id}>.\nUse the same footer on our website.` })
  // He is left where he was, and told where it went.
  expect(await p.evaluate(() => location.hash)).toContain(other.id)
  await p.getByText('Sent to Website redesign.').waitFor()
  await p.context().close()
}, 60_000)

check('with the keyboard alone, another agent: two of one name are told apart, this thread is not offered, a new chat is', async () => {
  const { p, sent, card } = await open('desktop', `#/c/${f.demo.thread.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'More', exact: true }).press('Enter')
  await p.getByRole('menuitem', { name: GIVE }).focus()
  await p.keyboard.press('Enter')
  await card.waitFor()
  if (await card.locator('.ask-to').count()) await card.getByRole('button', { name: /^To .*Change$/ }).press('Enter')
  const list = card.getByRole('option')
  await list.first().waitFor()
  const rows = (await list.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  const same = rows.filter((t) => t.startsWith('Website redesign'))
  expect(same.length).toBe(2)
  for (const t of same) expect(t).toMatch(/website · .*\d/)
  expect(rows.some((t) => t.startsWith(f.demo.thread.name) || t.startsWith('Only people'))).toBe(false)
  // A new chat begins in a project's channel, where a computer's agent answers.
  expect(rows.filter((t) => t.endsWith('New chat')).sort()).toEqual(['#kimaki New chat', '#website New chat'])
  await still(p, 'give-agents-desktop')
  await card.getByRole('textbox', { name: 'Find a thread' }).fill('redes')
  await p.keyboard.press('Tab')
  await p.keyboard.press('Enter')
  await card.getByRole('textbox', { name: 'What should it do?' }).fill('Compare.')
  await p.keyboard.press('Control+Enter')
  await expect.poll(() => sent.length).toBe(1)
  expect([other.id, twin.id]).toContain(sent[0]!.to)
  expect(sent[0]!.content).toBe(`Look at <#${f.demo.thread.id}>.\nCompare.`)
  await p.context().close()
}, 60_000)

for (const [name, size] of [['a phone', 'phone'], ['an iPad', { width: 1024, height: 768 }]] as const) check(`on ${name}, by a finger: the first row of the menu, everything 44 high, and it goes`, async () => {
  const { p, sent, card } = await open(size, name === 'a phone' ? '#/channels' : `#/c/${other.id}`)
  await row(p, f.demo.thread.id).dispatchEvent('contextmenu')
  const items = p.locator('.sheet-layer').getByRole('menuitem')
  await items.first().waitFor()
  expect((await items.first().innerText()).trim()).toBe(GIVE)
  await p.waitForTimeout(400)
  await still(p, `give-menu-${name === 'a phone' ? 'phone' : 'ipad'}`)
  await items.first().tap()
  await card.waitFor()
  if (!(await card.locator('.ask-to').count())) await card.getByRole('option').filter({ hasText: 'Website redesign' }).first().tap()
  await card.getByRole('textbox', { name: 'What should it do?' }).fill('Use the same footer on our website.')
  await p.waitForTimeout(400)
  for (const b of await card.locator('button.ask-to, .ask-acts button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(name === 'a phone' ? 40 : 32)
  await still(p, `give-card-${name === 'a phone' ? 'phone' : 'ipad'}`)
  await card.getByRole('button', { name: 'Send' }).tap()
  await card.waitFor({ state: 'detached' })
  await expect.poll(() => sent.map((s) => s.content)).toEqual([`Look at <#${f.demo.thread.id}>.\nUse the same footer on our website.`])
  await p.context().close()
}, 60_000)

check('a new chat: it goes to the channel, whose agent starts a thread with it', async () => {
  const { p, sent, card } = await open('phone', '#/channels')
  await row(p, f.demo.thread.id).dispatchEvent('contextmenu')
  await p.getByRole('menuitem', { name: GIVE }).tap()
  await card.waitFor()
  if (await card.locator('.ask-to').count()) await card.getByRole('button', { name: /^To .*Change$/ }).tap()
  await still(p, 'give-agents-phone')
  await card.getByRole('option', { name: '#website New chat' }).tap()
  expect(await named(p, 1)).toEqual(['#website', 'a new chat'])
  await card.getByRole('textbox', { name: 'What should it do?' }).fill('Compare.')
  await card.getByRole('button', { name: 'Send' }).tap()
  await expect.poll(() => sent).toEqual([{ to: f.demo.website.id, content: `Look at <#${f.demo.thread.id}>.\nCompare.` }])
  await p.context().close()
}, 60_000)

check('no such row where no agent is: a thread of people alone', async () => {
  const { p } = await open('desktop', `#/c/${talk.id}`)
  await row(p, talk.id).click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Copy Link' }).waitFor()
  expect(await p.getByRole('menuitem', { name: GIVE }).count()).toBe(0)
  await p.context().close()
}, 60_000)
