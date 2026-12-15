// Code by ~Xipzer
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, MODES, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

const TEXT = 'The tide came in over the flats while the terns worked the channel edge and the light went from.'

const lines = (p: import('playwright-core').Page) => p.evaluate((text) => {
  const para = [...document.querySelectorAll<HTMLElement>('.message .paragraph')].find((e) => e.textContent === text)!
  const ends = () => {
    const r = document.createRange()
    r.selectNodeContents(para)
    const byTop = new Map<number, number>()
    for (const q of r.getClientRects()) byTop.set(Math.round(q.top), Math.max(byTop.get(Math.round(q.top)) ?? 0, Math.round(q.right)))
    return [...byTop.values()]
  }
  const drawn = ends()
  para.style.textWrap = 'wrap'
  const plain = ends()
  para.style.textWrap = ''
  const body = para.closest('.message-body')!.getBoundingClientRect()
  return { drawn, plain, left: Math.round(body.left), right: Math.round(body.right), width: innerWidth, style: getComputedStyle(para).textWrapStyle }
}, TEXT)

for (const [mode, app] of MODES)
  test.skipIf(!behaviour)(`phone: a message's lines run to the end of the column (as ${mode})`, async () => {
    await f.demo.kimaki.send(TEXT)
    const p = await f.page('phone', {}, { touch: true, ...app })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.message .paragraph', { hasText: 'The tide came in' }).last().waitFor()
      const at = await lines(p)
      expect(at.left).toBe(68)
      expect(at.width - at.right).toBe(16)
      expect(at.drawn.length).toBeGreaterThan(1)
      expect(at.drawn).toEqual(at.plain)
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('computer: a message keeps its pretty wrap', async () => {
  await f.demo.kimaki.send(TEXT)
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.message .paragraph', { hasText: 'The tide came in' }).last().waitFor()
    expect((await lines(p)).style).toBe('pretty')
  } finally { await p.context().close() }
}, 60_000)
