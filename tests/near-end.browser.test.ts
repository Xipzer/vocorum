import { afterAll, beforeAll, expect, test } from 'vitest'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

// He stands a little above the newest message, and something over what he reads gets shorter by more than that. The browser
// fits the list to its new end, and that was taken for a scroll of his: the chat stayed at the end, up to 40 px off his place.
let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 60_000)
afterAll(async () => { await f?.stop() })

for (const up of [5, 40]) test.skipIf(!behaviour)(`${up} px above the newest message, what gets shorter over it moves nothing`, async () => {
  const p = await f.page({ width: 390, height: 844 }, {}, { touch: true, ios: true })
  try {
    const th = await f.demo.kimaki.threads.create({ name: `Near ${up}` })
    for (let i = 0; i < 14; i++) await th.send(`Line ${i}\nand more\nand more`)
    const m = await th.send('The one that changes'), last = await th.send('What he reads')
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${last.id}`).waitFor()
    await p.waitForTimeout(1200)
    const pane = p.locator('.app > .chat .chat-history')
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents([1, 2, 3].map((i) => new ButtonBuilder().setCustomId(`b${i}`).setLabel(`Choice ${i}`).setStyle(ButtonStyle.Primary)))
    for (const [name, taller, shorter] of [
      ['words', () => m.edit('The one that changes\nwith\nfour\nlines'), () => m.edit('The one that changes')],
      ['a card', () => m.edit({ embeds: [new EmbedBuilder().setTitle('Card').setDescription('Some words\nand more')] }), () => m.edit({ embeds: [] })],
      ['buttons', () => m.edit({ components: [buttons] }), () => m.edit({ components: [] })],
    ] as const) {
      const tall = () => pane.evaluate((el) => el.scrollHeight), before = await tall()
      await taller()
      await expect.poll(tall).toBeGreaterThan(before + 20)
      await p.waitForTimeout(700)
      await pane.evaluate(async (el, { up, id }) => {
        el.dispatchEvent(new Event('touchstart', { bubbles: true }))
        el.scrollTop = el.scrollHeight - el.clientHeight - up
        el.dispatchEvent(new Event('touchend', { bubbles: true }))
        await new Promise((done) => setTimeout(done, 700))
        const row = document.getElementById(`m-${id}`)!, top = row.getBoundingClientRect().top
        const w = window as unknown as { off: number; at: number; over: boolean }
        Object.assign(w, { off: 0, at: 0, over: false })
        // As it is painted: read once the frame has been laid out and put right.
        const line = new MessageChannel()
        line.port1.onmessage = () => {
          w.at = row.getBoundingClientRect().top - top
          w.off = Math.max(w.off, Math.abs(w.at))
          if (!w.over) next()
        }
        const next = () => requestAnimationFrame(() => line.port2.postMessage(0))
        next()
      }, { up, id: last.id })
      await shorter()
      await expect.poll(tall).toBeLessThanOrEqual(before + 1)
      await p.waitForTimeout(600)
      const { off, at } = await p.evaluate(() => { const w = window as unknown as { off: number; at: number; over: boolean }; w.over = true; return { off: w.off, at: w.at } })
      expect.soft(Math.abs(at), `${name}: at rest`).toBeLessThanOrEqual(1)
      expect.soft(off, `${name}: on the way`).toBeLessThanOrEqual(2)
    }
  } finally { await p.context().close() }
}, 60_000)

// The first code, and a step of an agent's, are laid out in two goes by WebKit: the list is shorter in between, and is fitted
// to that. It is taller again before anything is told.
for (const [name, size, how] of [
  ['a computer', { width: 1280, height: 800 }, {}],
  ['a phone', { width: 390, height: 844 }, { touch: true, ios: true }],
] as const) test.skipIf(!behaviour)(`${name}: 5 px above the newest message, code and steps out of view move nothing`, async () => {
  const p = await f.page(size, {}, how)
  try {
    const th = await f.demo.kimaki.threads.create({ name: `Over ${name}` })
    const m = await th.send('The one that changes')
    let last = m
    for (let i = 0; i < 22; i++) last = await th.send(`After ${i}\nand more\nand more`)
    await f.go(p, `#/c/${th.id}`)
    await p.locator(`#m-${last.id}`).waitFor()
    await p.waitForTimeout(1200)
    const pane = p.locator('.app > .chat .chat-history')
    for (const [what, act] of [
      ['code', () => m.edit('```ts\nconst a = 1\nconst b = 2\n```')],
      ['a step', () => th.send('-# ┣ shell _check 1_')],
      ['a second step', () => th.send('-# ┣ shell _check 2_')],
    ] as const) {
      const tall = await pane.evaluate(async (el, { touch, id }) => {
        el.dispatchEvent(touch ? new Event('touchstart', { bubbles: true }) : new WheelEvent('wheel', { deltaY: -5, bubbles: true }))
        el.scrollTop = el.scrollHeight - el.clientHeight - 5
        if (touch) el.dispatchEvent(new Event('touchend', { bubbles: true }))
        await new Promise((done) => setTimeout(done, 700))
        ;(window as unknown as { was: number }).was = document.getElementById(`m-${id}`)!.getBoundingClientRect().top
        return el.scrollHeight
      }, { touch: 'touch' in how, id: last.id })
      await act()
      await expect.poll(() => pane.evaluate((el) => el.scrollHeight)).toBeGreaterThan(tall + 10)
      await p.waitForTimeout(600)
      expect.soft(Math.abs(await p.evaluate((id) => document.getElementById(`m-${id}`)!.getBoundingClientRect().top - (window as unknown as { was: number }).was, last.id)), what).toBeLessThanOrEqual(1)
    }
  } finally { await p.context().close() }
}, 60_000)
