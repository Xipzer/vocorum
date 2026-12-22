// Colour in an agent's reply (Xipz, 22 Dec): counted results and names in code, read easily in every theme
// and on every ground a message can have. His own words, quiet lines and links keep the colour they had.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

const REPLY = '**Tests:** 63 passed in each engine, 2 failed and 0 failed on `main`.\nThe upload failed twice, see [the `log`](https://example.com/log).\n-# 4 passed on `side`'
let f: Fold
let thread = ''
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const t = await f.demo.kimaki.threads.create({ name: 'Counted results' })
  thread = t.id
  await f.hub.twin.simulateUserMessage({ channelId: t.id, userId: f.owner, content: '63 passed and 2 failed on `main`' })
  await t.send(REPLY)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

test.skipIf(!behaviour)('only an agent\'s counted results and names in code are coloured', async () => {
  // Vocorum's link is not the blue of a name in code; in Discord's themes the two are one colour.
  const p = await f.page('desktop', { theme: 'vocorum' })
  try {
    await f.go(p, `#/c/${thread}`)
    const reply = p.locator('.message[data-agent]').last()
    await reply.locator('.sem-pass').first().waitFor()
    const inks = (l: typeof reply) => l.evaluate((el) => {
      const probe = document.createElement('i'); document.body.append(probe)
      const names = Object.fromEntries(['ok', 'danger', 'info'].map((n) => { probe.style.color = `var(--${n}-text)`; return [getComputedStyle(probe).color, n] }))
      probe.remove()
      return [...el.querySelectorAll('.sem-pass, .sem-fail, .markdown code')].map((e) => `${e.textContent}: ${names[getComputedStyle(e).color] ?? 'as before'}`)
    })
    expect(await inks(reply)).toEqual(['63 passed: ok', '2 failed: danger', 'main: info', 'log: as before', '4 passed: as before', 'side: as before'])
    expect(await inks(p.locator('.message.you').last())).toEqual(['63 passed: as before', '2 failed: as before', 'main: as before'])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('they read at 4.5 to 1 in every theme and colour theme, on each ground of a message', async () => {
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await f.go(p, `#/c/${thread}`)
    await p.locator('.message[data-agent] .sem-pass').first().waitFor()
    const { read, poor } = await p.evaluate(() => {
      const root = document.documentElement
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const light = (layers: string[]) => {
        canvas.clearRect(0, 0, 1, 1)
        for (const c of layers) { canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1) }
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
      }
      const gradients = [...document.styleSheets].flatMap((s) => [...s.cssRules]).flatMap((r) => {
        const at = r instanceof CSSStyleRule && r.style.getPropertyValue('--theme-base') ? /data-theme-gradient=["']?([a-z-]+)/.exec(r.selectorText) : null
        return at ? [[(r as CSSStyleRule).style.getPropertyValue('--theme-base').trim(), at[1]!]] : []
      })
      const themes = [...['vocorum', 'dark', 'ash', 'onyx', 'light'].map((t) => [t]), ...gradients]
      const message = [...document.querySelectorAll<HTMLElement>('.message[data-agent]')].at(-1)!
      const kept = message.className, poor: string[] = []
      let read = 0
      const still = document.createElement('style'); still.textContent = '*{transition:none!important;animation:none!important}'; document.head.append(still)
      for (const [theme, gradient] of themes) {
        root.dataset['theme'] = theme!
        if (gradient) root.dataset['themeGradient'] = gradient; else delete root.dataset['themeGradient']
        for (const state of ['', 'mentioned', 'needs', 'replying', 'highlight', 'hover']) {
          message.className = state === 'hover' ? kept : `${kept} ${state}`
          message.style.background = state === 'hover' ? 'var(--fill-row-hover)' : ''
          for (const el of [message.querySelector('.sem-pass')!, message.querySelector('.sem-fail')!, message.querySelector('.markdown code')!]) {
            const under = ['white', getComputedStyle(root).getPropertyValue('--bg-1')]
            const layers: string[] = []
            for (let e: Element | null = el; e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor)
            const [a, b] = [light([...under, ...layers, getComputedStyle(el).color]), light([...under, ...layers])].sort((x, y) => y - x) as [number, number]
            const at = (a + 0.05) / (b + 0.05)
            read++
            if (at < 4.5) poor.push(`${theme} ${gradient ?? ''} ${state || 'plain'} ${el.textContent}: ${at.toFixed(2)}`)
          }
        }
      }
      return { read, poor }
    })
    expect(read).toBe((5 + 22) * 6 * 3)
    expect(poor).toEqual([])
  } finally { await p.context().close() }
}, 60_000)
