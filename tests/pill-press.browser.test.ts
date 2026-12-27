// A name in a block is a button: pressed, by a finger, the mouse or a key, it is filled as under the mouse, on every surface that
// has one, and no line is drawn under it. An address in words is a link, and is underlined. FOLD_ENGINE=webkit: the iPhone's engine.
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold, type Size } from './fold-kit.ts'

const check = test.skipIf(!ready)
let f: Fold, room: { id: string }, garden: { id: string }, crew = '', painters = '', first = ''
const bot = (channelId: string, content: string, options: object = {}) => f.hub.twin.simulateUserMessage({ channelId, userId: f.hub.options.config.botUserId, content, ...options })
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const guildId = f.hub.options.config.guildId
  crew = (await f.hub.twin.createRole({ guildId, name: 'Crew', mentionable: true })).id
  painters = (await f.hub.twin.createRole({ guildId, name: 'Painters', color: 0xff0000, mentionable: true })).id
  garden = await f.demo.website.threads.create({ name: 'Garden pages' })
  room = await f.demo.website.threads.create({ name: 'Checkout page' })
  const wrote = { embeds: [{ footer: { text: `kimaki-send-v2:${JSON.stringify({ requestId: 'ab12', options: { sourceThreadId: garden.id } })}` } }], extra: { writer: { machine: 'studio', thread: garden.id } } }
  first = (await bot(garden.id, 'The fern is out.')).id
  const names = `<@${f.hub.options.config.botUserId}>, <@&${crew}>, <@&${painters}>, <#${f.demo.website.id}>, <#${garden.id}> and ${f.hub.localUrl}/#/c/${garden.id}/${first}`
  await bot(room.id, `Plain: ${names}. See https://example.com/ferns today.`)
  await bot(room.id, `Calls <@${f.owner}>: ${names}.`)
  await bot(room.id, '', { embeds: [{ title: 'Card', description: `Embed: ${names}. See https://example.com/ferns today.` }] })
  await bot(room.id, 'Relayed words of another agent.', wrote)
  await bot(room.id, `<@${f.owner}> Head: which one?`, wrote)
}, 120_000)
afterAll(async () => { await f?.stop() })

const look = (l: Locator) => l.evaluate((e) => { const s = getComputedStyle(e); return [s.backgroundColor, s.color, s.textDecorationLine] })
/** What the theme's own words for a filled block are here, and a red role's. */
const filled = (p: Page) => p.evaluate(() => { const e = document.createElement('i'); e.style.cssText = 'background: var(--mention-hover-bg); color: var(--mention-hover-text)'; document.body.append(e); const s = getComputedStyle(e), v = [s.backgroundColor, s.color, 'none']; e.remove(); return v })
const SIZES = [['phone', 'phone'], ['tablet', { width: 1024, height: 1366 }], ['desktop', 'desktop']] as [string, Size][]
const RED = ['rgba(255, 0, 0, 0.3)', 'rgb(255, 0, 0)', 'none']
async function pressing(l: Locator, during: () => Promise<void>) {
  const p = l.page()
  await l.scrollIntoViewIfNeeded()
  // The middle of its first line: a pill wraps.
  const { x, y } = await l.evaluate((e) => { const r = e.getClientRects()[0]!; return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.waitForTimeout(80)
  try { await during() } finally {
    // Let go beside it: nothing is opened.
    await p.mouse.move(1, 1)
    await p.mouse.up()
  }
}

for (const [size, view] of SIZES) check(`${size}: every name in a block fills as it is pressed, and none is underlined`, async () => {
  const p = await f.page(view, {}, size === 'desktop' ? {} : { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${room.id}`)
    const pills = (words: string) => p.locator('.message', { hasText: words }).locator('.markdown .mention:not(.muted-mention)')
    await expect.poll(() => pills('Embed:').count()).toBe(6)
    const on = await filled(p)
    for (const [where, count] of [['Plain:', 6], ['Calls', 7], ['Embed:', 6]] as const) {
      expect(await pills(where).count(), where).toBe(count)
      for (const pill of await pills(where).all()) {
        const name = `${where} ${await pill.textContent()}`, rest = await look(pill), lit = await pill.evaluate((e) => e.classList.contains('role-mention')) ? RED : on
        expect(rest, name).not.toEqual(lit)
        await pressing(pill, async () => expect(await look(pill), name).toEqual(lit))
        await expect.poll(() => look(pill), { message: name }).toEqual(rest)
        if (size !== 'desktop') continue
        await pill.hover()
        await expect.poll(() => look(pill), { message: `${name}, under the mouse` }).toEqual(lit)
        await p.mouse.move(1, 1)
      }
    }
    // Who another agent's words are from: on its line, and in the head of what calls him.
    for (const from of ['.steps > .writer-thread', '.message-head > .writer-thread']) {
      const pill = p.locator(from).first()
      await pressing(pill, async () => expect(await look(pill), from).toEqual(on))
      expect(await look(pill), from).not.toEqual(on)
    }
    // An address is a link.
    for (const where of ['Plain:', 'Embed:']) {
      const link = p.locator('.message', { hasText: where }).getByRole('link', { name: 'https://example.com/ferns' })
      expect((await look(link))[2]).toBe('none')
      await pressing(link, async () => expect((await look(link))[2], where).toBe('underline'))
    }
  } finally { await p.context().close() }
}, 120_000)

for (const [size, view] of SIZES) check(`${size}: over a message, the block of the thread it is from stands in line with the BOT tag`, async () => {
  const p = await f.page(view, {}, size === 'desktop' ? {} : { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${room.id}`)
    const head = p.locator('.message-head', { has: p.locator('.writer-thread') }).first()
    for (const display of ['cozy', 'compact']) {
      await p.evaluate((to) => { document.documentElement.dataset['messages'] = to }, display)
      // From the tag's middle to the block's, and to its icon's and its words'.
      await expect.poll(() => head.evaluate((e) => {
        const middle = (one: Element) => { const r = one.getBoundingClientRect(); return r.top + r.height / 2 }, from = e.querySelector('.writer-thread')!
        return [from, ...from.children].map((one) => Math.round((middle(one) - middle(e.querySelector('.bot-tag')!)) * 100) / 100)
      }), { message: display }).toEqual([0, 0, 0])
    }
  } finally { await p.context().close() }
}, 60_000)

check('a list that is moved lights no name under the finger, and one held with a key is filled until the key is up', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${room.id}`)
    const pill = p.locator('.message', { hasText: 'Plain:' }).locator('.channel-chip').first(), on = await filled(p)
    await pill.waitFor()
    await p.evaluate(() => addEventListener('click', (e) => { e.preventDefault(); e.stopImmediatePropagation() }, true))
    await pill.focus()
    await p.keyboard.down('Enter')
    await expect.poll(() => look(pill)).toEqual(on)
    await p.keyboard.up('Enter')
    await expect.poll(() => look(pill)).not.toEqual(on)
    // It is not left lit where the key comes up elsewhere.
    await p.keyboard.down('Enter')
    await pill.evaluate((e) => (e as HTMLElement).blur())
    await expect.poll(() => look(pill)).not.toEqual(on)
    await p.keyboard.up('Enter')
  } finally { await p.context().close() }
  const phone = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(phone, `#/c/${room.id}`)
    const pill = phone.locator('.message', { hasText: 'Plain:' }).locator('.channel-chip').first(), on = await filled(phone)
    await pressing(pill, async () => {
      expect(await look(pill)).toEqual(on)
      await phone.evaluate(() => document.documentElement.setAttribute('data-moving', ''))
      await expect.poll(() => look(pill)).not.toEqual(on)
      await phone.evaluate(() => document.documentElement.removeAttribute('data-moving'))
    })
  } finally { await phone.context().close() }
}, 60_000)
