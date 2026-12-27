// A choice a bot offers has a name to read and a value it knows it by, and the two need not be alike ("Sunny wall" is
// bed-7). In the box stands the name, as in Discord, and the bot gets the value: at the run, with each question for the next
// option's choices, after a restart and by Retry.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const PLANT = {
  name: 'plant-bed',
  description: 'Plant a bed',
  options: [
    { type: 3, name: 'bed', description: 'Which bed', required: true, autocomplete: true },
    { type: 3, name: 'flower', description: 'What grows there', autocomplete: true },
    { type: 4, name: 'rows', description: 'How many rows', autocomplete: true },
    { type: 5, name: 'water', description: 'Water it after' },
    { type: 6, name: 'helper', description: 'Who helps' },
  ],
}
const BEDS = [{ name: 'Sunny wall', value: 'bed-7' }, { name: 'Shed', value: 'bed-2' }, { name: 'Shed', value: 'bed-3' }]
const FLOWERS: Record<string, Array<{ name: string; value: string }>> = {
  'bed-7': [{ name: 'Tulips - early ones', value: 'tulip' }, { name: 'Roses - red', value: 'rose' }],
  'bed-2': [{ name: 'Ferns', value: 'fern' }],
}
const ROWS = [{ name: 'Three rows', value: 3 }, { name: '5 long rows', value: 5 }]

let f: Fold
let ran: Array<Record<string, unknown>> = []
let answers = true
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.demo.bot.application!.commands.create(PLANT, f.hub.options.config.guildId)
  f.demo.bot.removeAllListeners('interactionCreate')
  f.demo.bot.on('interactionCreate', async (i) => {
    if (i.isAutocomplete()) {
      const { name, value } = i.options.getFocused(true)
      const all = name === 'bed' ? BEDS : name === 'rows' ? ROWS : FLOWERS[i.options.getString('bed') ?? ''] ?? []
      return void i.respond(all.filter((c) => c.name.toLowerCase().includes(String(value).toLowerCase())))
    }
    if (!i.isChatInputCommand()) return
    ran.push(Object.fromEntries(i.options.data.map((o) => [o.name, o.value])))
    if (answers) await i.reply('Planted.')
  })
}, 180_000)
beforeEach(() => { ran = []; answers = true })
afterAll(async () => { if (f) await f.stop() })

const DEVICES = [
  ['computer', { width: 1280, height: 800 }, {}],
  ['phone', { width: 440, height: 956 }, { touch: true, ios: true }],
] as const
type Device = (typeof DEVICES)[number]
const box = (p: Page) => p.locator('.composer textarea').first()
const chips = async (p: Page) => (await p.locator('.slash-ink').allTextContents()).map((s) => s.replace(/\s+/g, ' ').trim())
const choice = (p: Page, name?: string) => p.locator('.slash-choices .slash-item', name ? { hasText: name } : {})
const listed = (p: Page) => choice(p).evaluateAll((all) => all.map((el) => `${el.getAttribute('aria-selected') === 'true' ? '> ' : ''}${el.textContent}`))
const pill = (p: Page, name: string) => p.locator('.slash-pill', { hasText: name })
const send = async ([device]: Device, p: Page) => device === 'phone' ? p.getByRole('button', { name: 'Run command' }).tap() : p.keyboard.press('Enter')
async function start([, size, how]: Device, name: string) {
  const room = await f.demo.kimaki.threads.create({ name }), p = await f.page(size, { theme: 'dark' }, how)
  await f.go(p, `#/c/${room.id}`)
  await box(p).fill('/plant-bed')
  await p.locator('.slash-item.command').first().click()
  await expect.poll(() => chips(p)).toEqual(['bed:'])
  return p
}

for (const device of DEVICES) test.skipIf(!behaviour)(`${device[0]}: a picked choice stands in the box by its name, and the bot gets what it stands for`, async () => {
  const p = await start(device, `Beds on a ${device[0]}`)
  try {
    await p.keyboard.type('sun')
    await expect.poll(() => listed(p)).toEqual(['Sunny wall'])
    await choice(p).first().click()
    await expect.poll(() => chips(p)).toEqual(['bed: Sunny wall'])
    // The next option's choices are those of that bed.
    await pill(p, 'flower').click()
    await expect.poll(() => listed(p)).toEqual(['Tulips - early ones', 'Roses - red'])
    await choice(p, 'Roses').click()
    await pill(p, 'rows').click()
    await choice(p, '5 long').click()
    await expect.poll(() => chips(p)).toEqual(['bed: Sunny wall', 'flower: Roses - red', 'rows: 5 long rows'])
    expect(await p.locator('.slash-backdrop [class^="tk-"]').count(), 'a name is not code').toBe(0)
    await send(device, p)
    await expect.poll(() => ran).toEqual([{ bed: 'bed-7', flower: 'rose', rows: 5 }])
    await expect.poll(() => box(p).inputValue()).toBe('')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('gone back into, an option lists all its choices again with the one in the box marked, for another to be picked', async () => {
  const p = await start(DEVICES[0], 'Another bed')
  try {
    await p.keyboard.type('sun')
    await expect.poll(() => listed(p)).toEqual(['Sunny wall'])
    await p.keyboard.press('Enter')
    await expect.poll(() => chips(p)).toEqual(['bed: Sunny wall'])
    expect(await choice(p).count()).toBe(0)
    await pill(p, 'bed').click()
    await expect.poll(() => listed(p)).toEqual(['> Sunny wall', 'Shed', 'Shed'])
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    await expect.poll(() => chips(p)).toEqual(['bed: Shed'])
    expect(ran).toEqual([])
    // Two of one name are two choices: his is marked, and goes.
    await pill(p, 'bed').click()
    await expect.poll(() => listed(p)).toEqual(['Sunny wall', 'Shed', '> Shed'])
    await p.keyboard.press('Enter')
    await expect.poll(() => ran).toEqual([{ bed: 'bed-3' }])
  } finally { await p.context().close() }
}, 60_000)

for (const how of ['sent after a restart', 'run again by Retry']) test.skipIf(!behaviour)(`what he picked is still what goes, ${how}`, async () => {
  const p = await start(DEVICES[0], `Beds ${how}`)
  try {
    await p.keyboard.type('shed')
    await expect.poll(() => listed(p)).toEqual(['Shed', 'Shed'])
    await choice(p).nth(1).click()
    await expect.poll(() => chips(p)).toEqual(['bed: Shed'])
    // A person is picked in the same way.
    await pill(p, 'helper').click()
    await choice(p).first().click()
    const helper = (await chips(p))[1]
    expect(helper).toMatch(/^helper: @./)
    if (how.includes('Retry')) {
      await p.route('**/client/commands', (r) => r.request().method() === 'POST' ? r.abort() : r.fallback())
      await p.keyboard.press('Enter')
      await p.locator('.slash-error').waitFor()
      await p.unroute('**/client/commands')
    }
    await p.reload()
    if (how.includes('Retry')) await p.locator('.command-unanswered').getByRole('button', { name: 'Retry' }).click()
    else {
      await expect.poll(() => chips(p)).toEqual(['bed: Shed', helper])
      await box(p).press('Enter')
    }
    await expect.poll(() => ran).toEqual([{ bed: 'bed-3', helper: expect.stringMatching(/^\d+$/) }])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('after no answer a choice picked and taken out again is not another run', async () => {
  const p = await start(DEVICES[0], 'A bed without an answer')
  try {
    answers = false
    const attempts: string[] = []
    p.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/client/commands') attempts.push(r.postDataJSON().attempt) })
    await p.keyboard.type('sun')
    await expect.poll(() => listed(p)).toEqual(['Sunny wall'])
    await p.keyboard.press('Enter')
    await expect.poll(() => chips(p)).toEqual(['bed: Sunny wall'])
    await p.keyboard.press('Enter')
    await p.locator('.slash-error').waitFor({ timeout: 10_000 })
    await pill(p, 'rows').click()
    await choice(p, 'Three').click()
    await expect.poll(() => chips(p)).toEqual(['bed: Sunny wall', 'rows: Three rows'])
    for (let i = 0; i < 'Three rows'.length + 2 && (await chips(p)).length > 1; i++) await p.keyboard.press('Backspace')
    await expect.poll(() => chips(p)).toEqual(['bed: Sunny wall'])
    await p.keyboard.press('Enter')
    await expect.poll(() => attempts.length).toBe(2)
    expect(attempts[1]).toBe(attempts[0])
    expect(ran).toEqual([{ bed: 'bed-7' }])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a yes or no half typed is neither', async () => {
  const p = await start(DEVICES[0], 'A bed with no water')
  try {
    await p.keyboard.type('sun')
    await expect.poll(() => listed(p)).toEqual(['Sunny wall'])
    await p.keyboard.press('Enter')
    await pill(p, 'water').click()
    await p.keyboard.type('tru')
    await p.keyboard.press('Enter')
    await expect.poll(() => p.locator('.slash-head-line').innerText()).toBe('Pick one from the list.')
    expect(ran).toEqual([])
    await p.keyboard.type('e')
    await p.keyboard.press('Enter')
    await expect.poll(() => ran).toEqual([{ bed: 'bed-7', water: true }])
  } finally { await p.context().close() }
}, 60_000)
