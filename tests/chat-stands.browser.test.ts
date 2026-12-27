// What stood still in a chat and yet moved at once, or stopped following: read frame by frame as it is drawn.
import type { Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { engine, ready, type Fold } from './fold-kit.ts'
import { foldsWithScenes, type Seed } from './scenes-kit.ts'

let f: Fold, s: Seed
beforeAll(async () => {
  if (ready) ({ f, s } = (await foldsWithScenes(1))[0]!)
  // The scenes hold the clock still, and whoever sends many messages would wait for it.
  vi.useRealTimers()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Frame = { at: number; x: number; y: number; end: number }
/** Reads a thing in each frame from now on, after what the page puts right as it hears of new sizes. */
const film = (p: Page, css: string) => p.evaluate((css) => {
  const w = window as unknown as { film: Frame[]; on: boolean }, began = performance.now()
  w.film = []
  w.on = true
  const next = () => requestAnimationFrame(() => { const drawn = new ResizeObserver(() => {
    drawn.disconnect()
    const r = document.querySelector(css)?.getBoundingClientRect(), list = document.querySelector('.app > .chat .chat-history')
    if (r) w.film.push({ at: Math.round(performance.now() - began), x: r.x, y: r.y, end: list ? list.scrollHeight - list.clientHeight - list.scrollTop : 0 })
    if (w.on) next()
  }); drawn.observe(document.documentElement) })
  next()
}, css)
const cut = (p: Page) => p.evaluate(() => { const w = window as unknown as { film: Frame[]; on: boolean }; w.on = false; return w.film })
/** The frames in which it moved more than 2 px at once: "at 120 ms: 0, -4". */
const steps = (frames: Frame[]) => frames.flatMap((a, n) => { const b = frames[n - 1]; return b && Math.hypot(a.x - b.x, a.y - b.y) > 2 ? [`at ${a.at} ms: ${Math.round(a.x - b.x)}, ${Math.round(a.y - b.y)}`] : [] })

async function chat(name: string) {
  const thread = await f.demo.kimaki.threads.create({ name }) as ThreadChannel
  for (let i = 0; i < 24; i++) await thread.send(`Entry ${i} of the harbour log.\n\nThe tide stood at mark ${i} and the wind had gone round to the west.`)
  const p = await f.page('desktop', {}, { motion: true })
  await f.go(p, `#/c/${thread.id}`)
  await p.locator('.chat-history .message').last().waitFor()
  const menu = async (id: string, item: string) => {
    await p.locator(`#m-${id} .markdown`).first().click({ button: 'right' })
    await p.getByRole('menuitem', { name: item, exact: true }).click()
  }
  return { p, thread, menu }
}

// The bar sets out at height 0: its own margin, which is less than none, took room from the box in its first frame.
test.skipIf(!ready)('Reply: the box he writes in stays where it is', async () => {
  const { p, thread, menu } = await chat('Finds, reply')
  try {
    const last = await thread.send('The soundings are in, sheet by sheet.')
    await p.locator(`#m-${last.id}`).waitFor()
    await p.waitForTimeout(1200)
    await film(p, '.app > .chat .composer textarea')
    await menu(last.id, 'Reply')
    await p.locator('.reply-bar').waitFor()
    await p.waitForTimeout(700)
    expect(steps(await cut(p))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// The room kept for a picture of no known size is wide, and the tile that says it failed is small.
test.skipIf(!ready)('a card whose picture is refused: its mark stays where it is', async () => {
  const { p, thread } = await chat('Finds, card')
  try {
    await p.route((u) => u.href.includes('pictures.example'), (r) => r.fulfill({ status: 415 }))
    await p.waitForTimeout(1200)
    await film(p, '.chat-history .preview-info-dot')
    const m = await thread.send({ embeds: [{ title: 'Deploy finished', image: { url: 'https://pictures.example/a.svg' }, footer: { text: 'ci' } }] })
    await p.locator(`#m-${m.id}`).waitFor()
    await p.waitForTimeout(1500)
    const frames = await cut(p)
    expect(frames.length, 'the card was seen').toBeGreaterThan(10)
    expect(steps(frames).filter((step) => !step.includes(': 0,'))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

// WebKit sets the list 2 px lower itself as the words go before their box comes. Within a moment of the press that counted as
// his hand, and the chat no longer followed its end: 39 px off with the box open, and what came next stayed out of view.
test.skipIf(!ready || engine !== 'webkit')('Edit at the end of a chat: it rests at its end, open and closed', async () => {
  const { p, thread } = await chat('Finds, edit')
  try {
    const own = await p.evaluate((id) => fetch(`/client/channels/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Sound it again at the pier, please.' }) }).then((r) => r.json()).then((m) => m.id as string), thread.id)
    await thread.send('One more entry.')
    await p.waitForTimeout(1500)
    const rests: string[] = []
    for (const what of ['open', 'closed']) {
      await film(p, `#m-${own}`)
      if (what === 'open') {
        await p.locator(`#m-${own}`).hover()
        await p.locator(`#m-${own} .message-actions`).getByRole('button', { name: /^Edit/ }).click()
      } else await p.keyboard.press('Escape')
      await p.waitForTimeout(1100)
      rests.push(`${what}: ${Math.round((await cut(p)).at(-1)!.end)} px off its end`)
    }
    // Another writes: it still comes into the view.
    await thread.send('A message from another, after that.\n\nWith a second line.')
    await p.waitForTimeout(1500)
    rests.push(`a new message: ${await p.locator('.app > .chat .chat-history').evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))} px off its end`)
    expect(rests).toEqual(['open: 0 px off its end', 'closed: 0 px off its end', 'a new message: 0 px off its end'])
  } finally { await p.context().close() }
}, 60_000)

// Asked for only once the chat stood there, the jobs came after the messages, and their cards took the place of the words.
test.skipIf(!ready)('a page that loads with a chat with jobs: what is above a card stays', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  try {
    // Any line; all jobs of the thread are the last to come.
    await p.route(/\/client\//, async (r) => { await new Promise((done) => setTimeout(done, r.request().url().endsWith('/jobs') ? 800 : 200)); await r.continue() })
    // The device has been told once what this person may see.
    await f.go(p, `#/c/${f.demo.thread.id}`)
    await p.locator('.chat-history .message').first().waitFor()
    await p.goto('about:blank')
    await f.go(p, `#/c/${s.jobs.id}`)
    await p.locator('.chat-history .message').first().waitFor()
    await film(p, '.chat-history .message')
    await p.locator('.job-card').first().waitFor()
    await p.waitForTimeout(1500)
    expect(steps(await cut(p))).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
