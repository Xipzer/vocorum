// A send or edit the hub holds back as a secret (docs/secrets-vault.md) shows a bar over the box:
// Move to vault saves it by a guessed name for this thread's machine and sends the message with
// [secret: NAME] in its place; Send anyway sends it as it is; Cancel leaves the words in the box.
// The value is never shown, only a masked form. Edits get the same bar. FOLD_SHOTS takes the bar
// and its form in both themes, desktop and phone.

import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { machineLabel } from '../src/shown-name.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

let n = 0
const key = () => `sk-ant-api03-${'Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu'.slice(n % 5)}${String(++n).padStart(4, '0')}abcdEFGH`
async function chat(size: 'desktop' | 'phone' = 'desktop', theme: 'vocorum' | 'dark' = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  return p
}
const box = (p: Page) => p.locator('.composer textarea').first()
const bar = (p: Page) => p.locator('.secret-bar')
const latest = async () => (await f.hub.twin.prisma.message.findFirst({ where: { channelId: f.demo.kimaki.id }, orderBy: { id: 'desc' } }))?.content

test.skipIf(!behaviour)('Move to vault: the name guessed from the text, this thread’s machine on, Enter saves it and sends [secret: NAME]; the value never shows', async () => {
  const p = await chat()
  const value = key()
  await box(p).fill(`set this up please ANTHROPIC_KEY=${value}`)
  await box(p).press('Enter')
  await bar(p).waitFor()
  expect(await bar(p).locator('.secret-title').innerText()).toBe('This looks like a key or password')
  expect(await bar(p).getByRole('button').allTextContents()).toEqual(['Move to vault', 'Send anyway', 'Cancel'])
  expect(await bar(p).getByRole('button', { name: 'Move to vault' }).getAttribute('class')).toContain('success')
  // The words wait in the box meanwhile.
  expect(await box(p).inputValue()).toBe(`set this up please ANTHROPIC_KEY=${value}`)
  await bar(p).getByRole('button', { name: 'Move to vault' }).click()
  const name = bar(p).getByRole('textbox', { name: 'Name' })
  expect(await name.inputValue()).toBe('ANTHROPIC_KEY')
  expect(await bar(p).locator('.secret-mask').innerText()).toBe(`${value.slice(0, 4)}…${value.slice(-4)}`)
  expect(await bar(p).innerText()).not.toContain(value)
  const machines = await bar(p).locator('.secret-machine').allInnerTexts()
  expect(machines.length).toBeGreaterThan(0)
  expect(await bar(p).locator('.secret-machine input:checked').count()).toBe(1)
  await name.press('Enter')
  await expect.poll(() => bar(p).count()).toBe(0)
  await expect.poll(latest).toBe('set this up please ANTHROPIC_KEY=[secret: ANTHROPIC_KEY]')
  // The name in its place shows whole in the chat.
  await p.locator('.message').getByText('set this up please ANTHROPIC_KEY=[secret: ANTHROPIC_KEY]', { exact: true }).waitFor()
  const saved = await p.evaluate(async () => ((await (await fetch('/client/secrets')).json()) as { secrets: Array<{ name: string; machines: string[] }> }).secrets)
  expect(saved.find((s) => s.name === 'ANTHROPIC_KEY')?.machines.map(machineLabel)).toEqual([machines.find(Boolean)!.trim()])
  expect(await box(p).inputValue()).toBe('')
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`received text masks values before formatting ${theme} ${size}`, async () => {
  const p = await chat(size, theme)
  try {
    const value = key()
    const m = await f.demo.kimaki.send(`**Visible label**\n\`${value}\`\nAfter`)
    const row = p.locator(`#m-${m.id}`)
    await row.getByText('Visible label').waitFor()
    expect((await row.innerText()).includes(value)).toBe(false)
    expect(await row.locator('code').innerText()).toBe('••••••')
    expect((await row.innerText()).includes('After')).toBe(true)
  } finally { await p.context().close() }
})

test.skipIf(!behaviour)('Send anyway sends it as it is; Cancel leaves the words in the box and sends nothing', async () => {
  const p = await chat()
  const value = key()
  await box(p).fill(`token ${value}`)
  await box(p).press('Enter')
  await bar(p).getByRole('button', { name: 'Send anyway' }).click()
  await expect.poll(latest).toBe(`token ${value}`)
  expect(await box(p).inputValue()).toBe('')
  const other = key()
  await box(p).fill(`another ${other}`)
  await box(p).press('Enter')
  await bar(p).getByRole('button', { name: 'Cancel' }).click()
  expect(await bar(p).count()).toBe(0)
  expect(await box(p).inputValue()).toBe(`another ${other}`)
  expect(await latest()).toBe(`token ${value}`)
  await p.context().close()
}, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a key is asked about before anything leaves the box: further up the chat too, and with the line gone, ${size}`, async () => {
  const t = await f.demo.kimaki.threads.create({ name: `Harbour keys ${size}` }) as ThreadChannel
  for (let i = 0; i < 30; i++) await t.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i}.`)
  const p = await f.page(size)
  try {
    await f.go(p, `#/c/${t.id}`)
    const posts: string[] = [], pane = p.locator('.chat-history'), words = `use ANTHROPIC_KEY=${key()}`
    p.on('request', (r) => { if (r.method() === 'POST' && /\/messages/.test(r.url())) posts.push(r.postData() ?? '') })
    await p.locator('.chat-history .message').last().waitFor()
    await pane.evaluate((el) => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); el.scrollTop -= 700 })
    await box(p).fill(words)
    await p.waitForTimeout(300)
    await box(p).evaluate((el: HTMLTextAreaElement) => {
      const w = window as unknown as { held: string[] }; w.held = []
      const look = () => { w.held.push(el.value); requestAnimationFrame(look) }; look()
    })
    await p.context().setOffline(true)
    if (size === 'phone') await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click()
    else await box(p).press('Enter')
    await bar(p).waitFor()
    await p.waitForTimeout(500)
    expect(await p.evaluate(() => [...new Set((window as unknown as { held: string[] }).held)])).toEqual([words])
    expect(await pane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), 'still further up').toBeGreaterThan(400)
    // Send pressed again asks nothing new: the form he has open stays.
    await bar(p).getByRole('button', { name: 'Move to vault' }).click()
    if (size === 'desktop') await box(p).press('Enter')
    expect(await bar(p).getByRole('textbox', { name: 'Name' }).inputValue()).toBe('ANTHROPIC_KEY')
    await p.context().setOffline(false)
    expect(posts).toEqual([])
    await bar(p).getByRole('button', { name: 'Back' }).click()
    await bar(p).getByRole('button', { name: 'Send anyway' }).click()
    await expect.poll(() => box(p).inputValue()).toBe('')
    await expect.poll(async () => (await f.hub.twin.prisma.message.findFirst({ where: { channelId: t.id }, orderBy: { id: 'desc' } }))?.content).toBe(words)
    expect(await bar(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a key beside a file: the file stays in the box while he is asked, one more goes along, and a key moved to the vault is in nothing the device keeps', async () => {
  const p = await chat(), value = key(), file = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('tide 3.2 m') })
  try {
    const pick = (name: string) => p.locator('.composer > input[type=file]').setInputFiles(file(name))
    await pick('tide.txt')
    await box(p).fill(`@silent HARBOUR_TOKEN=${value}`)
    await box(p).press('Enter')
    await bar(p).waitFor()
    await expect.poll(() => p.locator('.composer-box .upload-tile').count()).toBe(1)
    await bar(p).getByRole('button', { name: 'Move to vault' }).click()
    await pick('wind.txt')
    await expect.poll(() => p.locator('.composer-box .upload-tile').count()).toBe(2)
    await p.route('**/client/channels/*/messages*', (r) => r.request().method() === 'POST' ? r.abort() : r.fallback())
    await p.route('**/client/channels/*/messages/when-uploaded', (r) => r.request().method() === 'POST' ? r.abort() : r.fallback())
    await bar(p).getByRole('textbox', { name: 'Name' }).press('Enter')
    await expect.poll(() => box(p).inputValue()).toBe('')
    expect(await p.evaluate((v) => JSON.stringify({ ...localStorage }).includes(v), value)).toBe(false)
    await p.unrouteAll()
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(latest, { timeout: 20_000 }).toBe('HARBOUR_TOKEN=[secret: HARBOUR_TOKEN]')
    const row = await f.hub.twin.prisma.message.findFirst({ where: { channelId: f.demo.kimaki.id }, orderBy: { id: 'desc' } })
    expect((JSON.parse(row!.attachments) as { filename: string }[]).map((x) => x.filename).sort()).toEqual(['tide.txt', 'wind.txt'])
    expect(row!.flags & 4096).toBe(4096)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('two keys, the second name taken: with another name both are saved and the message goes; a friend’s pass goes to the hub without being asked about', async () => {
  const p = await chat(), first = key(), second = key()
  try {
    await p.evaluate(async (value) => { await fetch('/client/secrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'TIDE_KEY', value, machines: [] }) }) }, key())
    await box(p).fill(`WIND_KEY=${first} and\nTIDE_KEY=${second}`)
    await box(p).press('Enter')
    await bar(p).getByRole('button', { name: 'Move to vault' }).click()
    await bar(p).getByRole('textbox', { name: 'Name 1' }).press('Enter')
    await bar(p).getByText('A secret named TIDE_KEY already exists. Pick another name.').waitFor()
    await bar(p).getByRole('textbox', { name: 'Name 2' }).fill('TIDE_KEY_NEW')
    await bar(p).getByRole('textbox', { name: 'Name 2' }).press('Enter')
    await expect.poll(latest).toBe('WIND_KEY=[secret: WIND_KEY] and\nTIDE_KEY=[secret: TIDE_KEY_NEW]')

    // By its words: the message before it is in the hub before a busy computer tells of its request.
    const asked = p.waitForRequest((r) => r.method() === 'POST' && /\/messages/.test(r.url()) && Boolean(r.postData()?.includes('Look here')))
    await box(p).fill(`Look here vocorum-pass:${'A'.repeat(60)}`)
    await box(p).press('Enter')
    expect((await asked).postDataJSON()).toMatchObject({ content: `Look here vocorum-pass:${'A'.repeat(60)}` })
    expect(await bar(p).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('beside a sidebar on a tablet the bar says what it is in one line, its buttons under it', async () => {
  const p = await f.page({ width: 820, height: 1180 })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await box(p).fill(`token ${key()}`)
  await box(p).press('Enter')
  const title = (await bar(p).locator('.secret-title').boundingBox())!
  const line = await bar(p).locator('.secret-title').evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  expect(title.height).toBeLessThan(line * 1.5)
  expect((await bar(p).locator('.secret-actions').boundingBox())!.y).toBeGreaterThanOrEqual(title.y + title.height)
  await p.context().close()
}, 60_000)

test.skipIf(!behaviour)('an edit held back gets the same bar, and Move to vault saves the edit with the name', async () => {
  const p = await chat()
  await box(p).fill('the deploy key goes here')
  await box(p).press('Enter')
  // The hub's own row, not the one shown while it sends: Up edits the last message the hub has, so
  // pressed before the answer it opens the message before this one.
  const row = p.locator('.message:not(.sending)', { hasText: 'the deploy key goes here' }).last()
  await row.waitFor()
  await box(p).press('ArrowUp')
  const edit = p.locator('.edit-box textarea')
  await edit.waitFor()
  const value = key()
  await edit.fill(`DEPLOY_TOKEN=${value}`)
  await edit.press('Enter')
  const held = p.locator('.edit-box .secret-bar')
  await held.waitFor()
  expect(await held.getByRole('button').allTextContents()).toEqual(['Move to vault', 'Save anyway', 'Cancel'])
  await held.getByRole('button', { name: 'Move to vault' }).click()
  expect(await held.getByRole('textbox', { name: 'Name' }).inputValue()).toBe('DEPLOY_TOKEN')
  await held.getByRole('textbox', { name: 'Name' }).press('Enter')
  await expect.poll(latest).toBe('DEPLOY_TOKEN=[secret: DEPLOY_TOKEN]')
  await expect.poll(() => p.locator('.edit-box').count()).toBe(0)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const)
    test.skipIf(!stills)(`stills: the bar and its form, ${size}, ${theme} theme`, async () => {
      const p = await chat(size, theme)
      await box(p).fill(`please use OPENAI_API_KEY=${key()}`)
      if (size === 'phone') await p.locator('.composer').getByRole('button', { name: 'Send', exact: true }).tap()
      else await box(p).press('Enter')
      await bar(p).waitFor()
      await still(p, `secret-bar-${size}-${theme}`)
      await bar(p).getByRole('button', { name: 'Move to vault' }).click()
      await bar(p).getByRole('textbox', { name: 'Name' }).waitFor()
      await still(p, `secret-form-${size}-${theme}`)
      await p.context().close()
    }, 90_000)
