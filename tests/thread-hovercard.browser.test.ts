// A thread row's hover card (ThreadCard.tsx, thread-card.css), as Discord's popouts: the name on two
// lines at most, the state as a chip in its row's own state colour, the agent's last step on one line
// with its tool's glyph, and a quiet footer with the model past a hairline. No address shows in it:
// a Discord link in the first name reads as the thread it points to, and a first name that only
// says the thread carries on from another is not shown. FOLD_SHOTS=before|after takes its stills,
// Windows app at 1440, in Vocorum and Dark.
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'
import type { ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, shots, stage, startFold, stills } from './fold-kit.ts'
import { listedThread } from './helpers.ts'

let f: Awaited<ReturnType<typeof startFold>>
const t: Record<string, ThreadChannel> = {}
const channelUrl = new URL('/channels', 'https://discord.com').href
const MODEL = '-# *using anthropic/claude-opus-5-5 high ⋅ build*'
const LONG = 'Move every saved board, its versions and the readers who follow them over to the new storage layout'

beforeAll(async () => {
  if (!behaviour && !stills) return
  f = await startFold()
  const make = async (name: string) => f.demo.kimaki.threads.create({ name })
  t['running'] = await make('Voice loop and ops')
  await t['running'].send(MODEL)
  await t['running'].send('-# ┣ shell _Restart the voice service and post the commit_')
  t['waiting'] = await make('Docs move')
  await t['waiting'].send(MODEL)
  await t['waiting'].send(`<@${f.owner}> **Question:** Should the docs move to the new site tonight, or wait for the review?`)
  t['done'] = await make('Parity sweep')
  await t['done'].send(MODEL)
  await t['done'].send('Done.')
  await t['done'].send('-# *main ⋅ 1m 12s ⋅ 14% ⋅ claude-opus-5-5#high*')
  // A first name with a Discord link: it reads as the linked thread's name.
  t['was'] = await make(`Latency notes from ${channelUrl}/${f.demo.kimaki.guild.id}/${t['running'].id}`)
  await t['was'].setName('Latency budget')
  await t['was'].send(MODEL)
  await t['was'].send('-# ┣ read _notes/latency.md_')
  // A first name that is only a continuation note, cut mid-address as Discord cuts names: not shown.
  t['continued'] = await make(`Continuing from the previous voice thread (${channelUrl}/${f.demo.kimaki.guild.id}/2049`)
  await t['continued'].setName('Voice loop, queue and ops')
  await t['continued'].send(MODEL)
  await t['continued'].send('-# ┣ shell _Reload the voice loop and say the commit_')
  t['long'] = await make(LONG)
  await t['long'].send(MODEL)
  await t['long'].send('-# ┣ edit _web/src/board-storage.ts_')
}, 90_000)
afterAll(async () => f?.stop())

// The themes share the step text. Report the demo agent's work for each window:
// by the second theme a step alone may have passed its 18-second activity window.
function reportWork() {
  const activity = f.hub.sessions.activity
  const epoch = activity.hello('workstation')
  const threads = ['running', 'was', 'continued', 'long'].map(key => ({ id: t[key]!.id, running: true, workers: false, waiting: false }))
  activity.report('workstation', { epoch, seq: 1, threads })
}

const card = (p: Page) => p.locator('.thread-peek')
async function hover(p: Page, key: string) {
  await p.mouse.move(900, 450)
  await card(p).waitFor({ state: 'detached' })
  const row = await listedThread(p, (await t[key]!.fetch()).name.slice(0, 24), { channel: 'kimaki' })
  await row.scrollIntoViewIfNeeded()
  await row.hover()
  await card(p).waitFor()
  await p.waitForTimeout(350)
  return row
}

// The chip is the row's own mark: it takes the thread's state colours, as the row it describes,
// so in every theme the two agree (not the card-edge map of jobs and blocks).
for (const theme of ['vocorum', 'dark']) test.skipIf(!behaviour)(`${theme}: the card: a clamped name, a state chip in its row's colour, one step line, a footer past a hairline, and no address anywhere`, async () => {
  reportWork()
  const p = await f.page('desktop', { theme, 'column:side': JSON.stringify({ width: 480, collapsed: false }) }, { windows: true })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  const look = () => card(p).evaluate((el) => {
    const q = (s: string) => el.querySelector<HTMLElement>(s)
    const chip = q('.thread-peek-chip')
    const dot = chip?.querySelector('i')
    const step = q('.thread-peek-step')
    const foot = q('.thread-peek-model')
    const probe = document.createElement('i')
    document.body.append(probe)
    const colour = (v: string) => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color }
    const muted = colour('--text-muted')
    probe.remove()
    const title = q('.thread-peek-title')!
    return {
      text: el.textContent ?? '',
      state: chip?.dataset['state'] ?? null,
      chip: chip?.textContent ?? null,
      dot: dot ? getComputedStyle(dot).backgroundColor : null,
      muted,
      step: step ? { text: step.textContent, glyph: Boolean(step.querySelector('svg')), oneLine: step.getBoundingClientRect().height <= 18, clipped: getComputedStyle(step.querySelector('.thread-peek-step-text')!).textOverflow } : null,
      foot: foot ? { line: getComputedStyle(foot).borderTopWidth, mark: foot.querySelector('.provider-mark')?.getAttribute('aria-label'), size: getComputedStyle(foot).fontSize, last: foot === el.lastElementChild } : null,
      titleLines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
      clamp: getComputedStyle(title).webkitLineClamp,
      was: q('.thread-peek-was')?.textContent ?? null,
    }
  })
  // The row's own state mark: its gutter pip, coloured by the thread's activity (list-gutter test).
  const rowDot = (row: Locator) => row.evaluate((el) => getComputedStyle(el, '::after').backgroundColor)
  const noAddress = (text: string) => expect(text).not.toMatch(/https?:|discord\.com|\/channels\//)

  // Moving straight across two rows without ever reading a card should not
  // briefly bring one up. A deliberate hover still works below.
  for (const key of ['running', 'waiting']) {
    await p.locator(`.sidebar .channel[data-nav="${t[key]!.id}"]`).hover()
  }
  expect(await card(p).count()).toBe(0)
  let row = await hover(p, 'running')
  let c = await look()
  expect(c.state).toBe('busy')
  expect(c.chip).toBe('Working')
  expect(c.dot).toBe(await rowDot(row))
  expect(c.step).toEqual({ text: 'shell Restart the voice service and post the commit', glyph: true, oneLine: true, clipped: 'ellipsis' })
  expect(c.foot).toEqual({ line: '1px', mark: 'Anthropic', size: '12px', last: true })
  noAddress(c.text)

  row = await hover(p, 'waiting')
  c = await look()
  expect([c.state, c.chip]).toEqual(['waiting', 'Waiting for you'])
  expect(c.dot).toBe(await rowDot(row))
  expect(c.step).toBeNull()
  // What it asks, without the "Question:" the chip already says.
  expect(c.text).toContain('Should the docs move to the new site tonight')
  expect(c.text).not.toContain('Question:')

  // A finished thread's row has no mark: its chip is the status dots' done, muted.
  await hover(p, 'done')
  c = await look()
  expect([c.state, c.chip, c.dot]).toEqual(['done', 'Done', c.muted])
  expect(c.step).toBeNull()

  // The linked thread's name stands where its address was.
  await hover(p, 'was')
  c = await look()
  expect(c.was).toBe('Was: Latency notes from #Voice loop and ops')
  noAddress(c.text)

  // A continuation note is not a name it had: no Was line, and no address.
  await hover(p, 'continued')
  c = await look()
  expect(c.was).toBeNull()
  noAddress(c.text)

  // A long name: two lines, then an ellipsis.
  await hover(p, 'long')
  c = await look()
  expect(c.clamp).toBe('2')
  expect(c.titleLines).toBe(2)
  expect(await card(p).evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth && el.scrollWidth <= el.clientWidth)).toBe(true)
  // Narrow the window while the pointer stays put. Keep the model and
  // reasoning in view and the channel list available for the next hover.
  await p.setViewportSize({ width: 768, height: 900 })
  const fits = (pop: Locator) => pop.evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.left >= document.querySelector('.sidebar')!.getBoundingClientRect().right &&
      box.right <= innerWidth && box.bottom <= innerHeight && el.scrollWidth <= el.clientWidth
  })
  // A chat reflow can dismiss the tooltip on scroll. Enter the same row
  // again to exercise the narrow layout even when that happened.
  await hover(p, 'long')
  expect(await fits(card(p))).toBe(true)
  await p.keyboard.press('Escape')
  await card(p).waitFor({ state: 'detached' })
  // Search opened before the card came up: the card stays away, and one Escape closes the search.
  await p.mouse.move(700, 450)
  await (await listedThread(p, LONG.slice(0, 24), { channel: 'kimaki' })).hover()
  await p.keyboard.press('Control+f')
  await p.locator('.search-panel').waitFor()
  await p.waitForTimeout(700)
  expect(await card(p).count()).toBe(0)
  await p.keyboard.press('Escape')
  await p.locator('.search-panel').waitFor({ state: 'detached' })
  await p.locator(`.sidebar .channel[data-nav="${f.demo.kimaki.id}"]`).hover()
  const active = p.getByRole('dialog', { name: 'More Active Threads' })
  expect(await fits(active)).toBe(true)
  await active.getByRole('button', { name: 'See All' }).click()
  await p.locator('.overlay').getByRole('dialog', { name: 'Threads' }).waitFor()
  await p.context().close()
})

test.skipIf(!stills)('stills of the hover card, Windows app at 1440, in Vocorum and Dark', async () => {
  fs.mkdirSync(shots, { recursive: true })
  for (const theme of ['vocorum', 'dark']) {
    reportWork()
    const p = await f.page('desktop', { theme }, { windows: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    for (const key of ['running', 'waiting', 'done', 'was', 'continued', 'long']) {
      await hover(p, key)
      const box = (await card(p).boundingBox())!
      const top = Math.max(0, Math.min(900 - 300, Math.round(box.y + box.height / 2 - 150)))
      await p.screenshot({ path: path.join(shots, `${stage}-hover-${key}-${theme}.png`), clip: { x: 0, y: top, width: 640, height: 300 } })
    }
    await p.context().close()
  }
}, 120_000)
