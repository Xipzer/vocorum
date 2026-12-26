// While an agent's AI cannot be reached, Kimaki posts a line for each failed try, in the provider's words. The chat has
// one plain line for them: each new try takes the place of the last, and it goes with the answer or the end of the run.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, saidRuns, startFold, type Fold } from './fold-kit.ts'
import { snowflake } from '../src/config.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

type Watched = { tops: number[]; stop: boolean }
/** Where a row stands in each frame from here on. */
const watch = (p: Page, selector: string) => p.evaluate((selector) => {
  const seen: Watched = { tops: [], stop: false }
  Object.assign(window, { seen })
  const look = () => {
    const el = [...document.querySelectorAll(`.app > .chat ${selector}`)].at(-1)
    if (el) seen.tops.push(Math.round(el.getBoundingClientRect().top))
    if (!seen.stop) requestAnimationFrame(look)
  }
  look()
}, selector)
const watched = async (p: Page) => {
  await p.waitForTimeout(700)
  return p.evaluate(() => { const { seen } = window as unknown as { seen: Watched }; seen.stop = true; return seen.tops })
}

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`the tries of a run are one plain line, gone when it is over, on a ${size}`, async () => {
  const p = await f.page(size, {}, { touch: size === 'phone', motion: true })
  try {
    const id = f.demo.website.id
    let seq = 0, at = BigInt(snowflake()), emit!: (t: string, d: object) => void
    const saysRun = await saidRuns(p)
    await p.routeWebSocket('**/client/events', (ws) => {
      emit = (t, d) => ws.send(JSON.stringify({ t, s: seq++, d: t === 'SESSION_STATE' ? saysRun(d as { id: string }) : d }))
      emit('HELLO', {})
    })
    await f.go(p, `#/c/${id}`)
    const works = (working: boolean) => emit('SESSION_STATE', { id, state: working ? 'busy' : 'idle', ...(working && { runStartedAt: Date.now() }), activity: { source: 'agent', working, workers: false } })
    const bot = { id: f.demo.kimaki.client.user.id, username: 'Workstation', bot: true }, me = { id: f.owner, username: 'Fixture' }
    const says = (content: string, author: object = bot) => {
      const message = { id: String(at += 1n << 22n), channel_id: id, type: 0, timestamp: new Date().toISOString(), author, content, attachments: [], embeds: [], mentions: [] }
      emit('MESSAGE_CREATE', message)
      return message.id
    }
    const again = (n: number, why = 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?') => says(`-# retrying in ${2 ** n}s (attempt ${n + 1}): ${why}`)
    const chat = p.locator('.app > .chat'), line = chat.locator('button.retries'), raw = chat.getByText('ECONNREFUSED')
    const lines = async () => (await line.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), soon = { timeout: 10_000 }
    const press = () => (size === 'phone' ? line.tap() : line.click())
    await chat.locator('.composer').waitFor()
    await chat.locator('[id^="m-"]').last().waitFor()
    await p.waitForTimeout(900)
    works(true)
    const asked = says('Which links are dead?', me)
    again(1)
    await expect.poll(lines, soon).toEqual(['No connection to the AI. Trying again'])
    expect(await raw.count()).toBe(0)
    await p.waitForTimeout(700)
    // The next try, and one that failed otherwise: the line stands where it stood.
    await watch(p, 'button.retries')
    again(2)
    await p.waitForTimeout(300)
    again(3, 'Provider request failed with HTTP 529: Overloaded')
    await expect.poll(lines, soon).toEqual(['The AI is busy. Trying again'])
    const places = await watched(p)
    expect(new Set(places).size, places.join(' ')).toBe(1)
    // shot: trying
    await press()
    await expect.poll(() => raw.count(), soon).toBeGreaterThan(0)
    expect(await chat.locator('.steps-list').innerText()).toContain('(attempt 4)')
    await p.waitForTimeout(500)
    // shot: open
    await press()
    await expect.poll(() => raw.count(), soon).toBe(0)
    await p.waitForTimeout(500)
    // Its answer takes the line away, and what stands above goes one way.
    await watch(p, `#m-${asked}`)
    const answer = says('Two of them: the pricing page and the old changelog.\nI changed both and ran the check once more.')
    await chat.locator(`#m-${answer}`).waitFor()
    expect(await line.count()).toBe(0)
    const tops = await watched(p), way = Math.sign(tops.at(-1)! - tops[0]!)
    expect(tops.filter((y, i) => i && (y - tops[i - 1]!) * way < -1), tops.join(' ')).toEqual([])
    // shot: answered
    // A try that comes through at once is never told of.
    await watch(p, 'button.retries')
    again(1)
    await p.waitForTimeout(500)
    says('The images are fine.')
    await p.waitForTimeout(2200)
    expect(await watched(p), 'frames with the line').toEqual([])
    // A run that ends without a word leaves no warning behind.
    again(1)
    await line.waitFor()
    works(false)
    await expect.poll(() => line.count(), soon).toBe(0)
    expect(await raw.count()).toBe(0)
    // One that failed for good has its error, and the tries before it in one line.
    works(true)
    says('And the images?', me)
    again(1)
    await expect.poll(lines, soon).toEqual(['No connection to the AI. Trying again'])
    again(2)
    says('-# ✗ ECONNREFUSED: Unable to connect. Is the computer able to access the url?')
    works(false)
    await expect.poll(lines, soon).toEqual(['Retried 2 times ECONNREFUSED: Unable to connect. Is the computer able to access the url?'])
    // shot: failed
  } finally { await p.context().close() }
}, 90_000)
