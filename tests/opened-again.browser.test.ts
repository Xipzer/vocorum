// What he opens again while it is still on its way out comes back as it was. The drawers of the message box, in windows so low
// that the chat's room says how tall they are: measured while they still took some of it, they came back lower.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { slower } from './flash-kit.ts'
import { behaviour, MODES, startFold, type Fold } from './fold-kit.ts'
import { settle } from './touch-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

/** What moves stands almost still for as long as `run` takes: a finger lands on what it was meant for. */
async function stopped<T>(p: Page, run: () => Promise<T>) {
  await p.evaluate(() => {
    const all = document.getAnimations().filter((a) => a.playState === 'running').map((a) => [a, a.playbackRate] as const)
    for (const [a, rate] of all) a.playbackRate = rate / 1000
    Object.assign(window, { onward: () => { for (const [a, rate] of all) a.playbackRate = rate } })
  })
  try { return await run() } finally { await p.evaluate(() => (window as unknown as { onward: () => void }).onward()) }
}

const LOW = { 'a small phone': { width: 375, height: 667 }, 'a phone on its side': { width: 956, height: 440 } }
for (const [mode, app] of MODES) test.skipIf(!behaviour)(`a drawer opened again on its way out is as tall as before, also where the chat has little room (as ${mode})`, async () => {
  const told: string[] = []
  for (const [where, size] of Object.entries(LOW)) {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, motion: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.website.id}`)
      await p.locator('.app > .chat .message').last().waitFor()
      await slower(p, 5)
      const button = { attach: p.locator('.app > .chat .composer .attach'), emoji: p.locator('.app > .chat .composer .emoji-button') }, sheet = p.locator('.attach-sheet')
      const stands = () => p.evaluate(() => Object.fromEntries(['.attach-sheet', '.composer-box', '.app > .chat .messages'].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return [s, r && [Math.round(r.top), Math.round(r.height)]] })))
      const rest = async () => { await settle(p); await p.waitForTimeout(150); await settle(p) }
      /** A tap on the chat, where nothing is that takes one, puts the drawer away. */
      const away = async () => {
        const at = await p.evaluate(() => {
          const r = document.querySelector('.app > .chat .messages')!.getBoundingClientRect(), x = r.right - 14
          for (let y = r.top + 6; y < r.bottom; y += 6) { const on = document.elementFromPoint(x, y); if (on?.closest('.messages') && !on.closest('a, button, [role=button], img')) return { x, y } }
          return null
        })
        await p.touchscreen.tap(at!.x, at!.y)
      }
      const open = async (kind: 'attach' | 'emoji') => { await button[kind].tap(); await sheet.waitFor(); await rest() }
      for (const [was, now] of [['attach', 'attach'], ['emoji', 'emoji'], ['attach', 'emoji'], ['emoji', 'attach']] as const) {
        await open(now)
        const right = await stands()
        await away()
        await sheet.waitFor({ state: 'detached' })
        await open(was)
        await away()
        await p.waitForFunction(() => document.querySelector('.attach-sheet.leaving') && document.getAnimations().some((a) => a.playState === 'running' && Number(a.effect?.getComputedTiming().progress) >= 0.15), null, { polling: 'raf', timeout: 5000 })
        const from = await stopped(p, async () => {
          const b = (await button[now].boundingBox())!, from = await stands()
          await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
          return from
        })
        await rest()
        const back = await stands()
        if (JSON.stringify(back) !== JSON.stringify(right)) told.push(`${where}, ${was} then ${now}: ${JSON.stringify(right)}, then ${JSON.stringify(back)} (pressed at ${JSON.stringify(from)})`)
        if (await sheet.count()) await away()
        await sheet.waitFor({ state: 'detached' })
      }
    } finally { await p.context().close() }
  }
  expect(told).toEqual([])
}, 180_000)
