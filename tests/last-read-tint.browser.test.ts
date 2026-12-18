// Opening a chat with new messages, the last message he had read (just above the New messages line) is tinted
// for a moment, as on Discord's iPhone app: the tint is on at once, held about a second, and fades out by
// about 1.4 s. The first new message and the rest are not tinted. A computer, and a phone as a browser and as the app.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message, TextChannel } from 'discord.js'
import type { Page } from 'playwright-core'
import { pairedDevice, type TestDevice } from './helpers.ts'
import { behaviour, MODES, startFold, type AppMode, type Fold } from './fold-kit.ts'

let f: Fold
let reader: TestDevice
let made = 0

beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  reader = await pairedDevice(f.hub, 'reader')
}, 240_000)
afterAll(async () => { if (behaviour) await f.stop() })

// FILM_STILLS=<folder>: the moment after opening, and after the fade, in each theme.
const stills = process.env['FILM_STILLS']

// A read place only moves forward: each window has a channel of its own, read up to its fourth message.
async function unread() {
  const channel = (await f.demo.kimaki.guild.channels.create({ name: `last-read-${made++}`, parent: f.demo.kimaki.parentId })) as TextChannel
  const sent: Message[] = []
  for (let i = 0; i < 8; i++) sent.push(await channel.send(`Line ${i}`))
  await reader.json('/client/read', { method: 'PUT', json: { read: { [channel.id]: sent[3]!.id } } })
  return { channel, read: sent[3]!, first: sent[4]! }
}

// The rows whose tint is running, and how far through it is (a finished one is no longer listed).
const tints = (p: Page) => p.evaluate(() => document.getAnimations().flatMap((a) => {
  const effect = a.effect as KeyframeEffect
  if ((a as CSSAnimation).animationName !== 'last-read' || effect.pseudoElement !== '::after' || !effect.target) return []
  const el = effect.target
  return [{ ids: [el, ...el.querySelectorAll('[id^="m-"]')].map((n) => n.id).filter(Boolean), state: a.playState, at: Number(a.currentTime), colour: getComputedStyle(el, '::after').backgroundColor, opacity: Number(getComputedStyle(el, '::after').opacity) }]
}))
// What the last read row's tint shows now.
const shown = (p: Page, id: string) => p.evaluate((id) => {
  for (let el: Element | null = document.getElementById(`m-${id}`); el; el = el.parentElement) if (getComputedStyle(el, '::after').animationName === 'last-read') return Number(getComputedStyle(el, '::after').opacity)
  return null
}, id)

const windows: Array<[string, 'desktop' | 'phone', AppMode]> = [['a computer', 'desktop', {}], ...MODES.map(([name, mode]) => [`a phone as ${name}`, 'phone', mode] as [string, 'phone', AppMode])]

for (const [name, size, mode] of windows)
  test.skipIf(!behaviour)(`${name}: the last read message is tinted for a moment above the New messages line`, async () => {
    for (const theme of stills ? ['', 'dark'] : ['']) {
      const { channel, read, first } = await unread()
      const p = await f.page(size, theme ? { theme } : {}, size === 'phone' ? { touch: true, ...mode } : {})
      try {
        await f.go(p, `#/c/${channel.id}`)
        await p.locator('.app > .chat .new-divider').waitFor()
        const on = await tints(p)
        expect(on).toHaveLength(1)
        expect(on[0]!.ids).toContain(`m-${read.id}`)
        expect(on[0]!.ids).not.toContain(`m-${first.id}`)
        expect(on[0]!.state).toBe('running')
        if (on[0]!.at < 900) expect(on[0]!.opacity).toBeGreaterThan(0.95)
        expect(on[0]!.colour).not.toBe('rgba(0, 0, 0, 0)')
        if (stills) await p.screenshot({ path: `${stills}/x097-${size}${mode.ios ? '-app' : ''}-${theme || 'vocorum'}-on.png` })
        // Gone by 1.42 s after it began.
        await p.waitForTimeout(Math.max(0, 1500 - on[0]!.at))
        expect(await tints(p)).toHaveLength(0)
        expect(await shown(p, read.id)).toBe(0)
        if (stills) await p.screenshot({ path: `${stills}/x097-${size}${mode.ios ? '-app' : ''}-${theme || 'vocorum'}-off.png` })
      } finally {
        await p.context().close()
      }
    }
  }, 120_000)
