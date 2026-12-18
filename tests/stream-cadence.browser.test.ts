import { expect, test } from 'vitest'
import { ready, startFold, still, stills } from './fold-kit.ts'

// Feed the same edit sequence at the app bridge, so network jitter does not hide
// work done on the phone. A real edit supplies the event shape for this thread.
test.skipIf(!ready)('live text in a long chat does not redraw old tool groups on each edit', async () => {
  const f = await startFold()
  try {
    const thread = await f.demo.kimaki.threads.create({ name: 'Streaming report' })
    for (let i = 0; i < 22; i++) {
      await thread.send(`Checking the report section ${i}.`)
      await thread.send(`-# ┣ shell _Check section ${i}_`)
    }
    const answer = await thread.send('Starting')
    for (const theme of stills ? ['vocorum', 'dark'] : ['vocorum']) {
      const p = await f.page('phone', { theme }, { ios: true })
      await p.addInitScript(id => {
        class Stream extends WebSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols)
            this.addEventListener('message', e => {
              const event = JSON.parse(e.data)
              if (event.t === 'MESSAGE_UPDATE' && event.d.id === id) {
                Object.assign(window, { emitText: (content: string) => this.dispatchEvent(new MessageEvent('message', {
                  data: JSON.stringify({ t: event.t, d: { ...event.d, content } }),
                })) })
              }
            })
          }
        }
        window.WebSocket = Stream
      }, answer.id)
      await f.go(p, `#/c/${thread.id}`)
      await p.locator(`#m-${answer.id}`).waitFor()
      await answer.edit(`Ready ${theme}`)
      await p.waitForFunction(() => 'emitText' in window)
      const metrics = await p.context().newCDPSession(p)
      await metrics.send('Performance.enable')
      const costs = async () => {
        const values = (await metrics.send('Performance.getMetrics')).metrics
        return (name: string) => values.find(v => v.name === name)?.value ?? 0
      }
      for (const pinned of [true, false]) {
      if (!pinned) {
        await p.locator('.chat-history').hover()
        await p.mouse.wheel(0, -550)
        await p.waitForFunction(() => { const el = document.querySelector('.chat-history')!; return el.scrollHeight - el.clientHeight - el.scrollTop > 200 })
      }
      const before = await costs()
      const result = await p.evaluate(async id => {
        const app = window as unknown as { emitText: (s: string) => void; perfLog: () => { draws: Record<string, number> } }
        const history = document.querySelector('.chat-history')!
        const row = document.getElementById(`m-${id}`)!
        const steps = () => app.perfLog().draws['steps'] ?? 0
        const start = steps()
        const changes: number[] = [], arrivals: number[] = [], frames: number[] = []
        const top = history.scrollTop
        let last = row.textContent, text = '', running = true
        const tick = () => {
          const now = performance.now()
          frames.push(now)
          if (row.textContent !== last) { changes.push(now); last = row.textContent! }
          if (running) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        for (let i = 0; i < 36; i++) {
          text += `Section ${i} passed. `
          arrivals.push(performance.now())
          app.emitText(text.trim())
          await new Promise(r => setTimeout(r, 32))
        }
        running = false
        await new Promise(requestAnimationFrame)
        const pauses = (xs: number[]) => xs.slice(1).filter((t, i) => t - xs[i]! > 65).length
        return { edits: arrivals.length, changedFrames: changes.length, frames: frames.length, first: changes[0]! - arrivals[0]!, inputPauses: pauses(arrivals), outputPauses: pauses(changes), stepDraws: steps() - start, initial: start, exact: row.textContent!.includes(text.trim()), bottom: history.scrollHeight - history.scrollTop - history.clientHeight, moved: history.scrollTop - top }
      }, answer.id)
      const after = await costs()
      const ms = (name: string) => Math.round((after(name) - before(name)) * 1000)
      await still(p, `stream-${theme}-${pinned ? 'end' : 'back'}`)
      if (stills) console.log(JSON.stringify({ theme, pinned, ...result, layoutMs: ms('LayoutDuration'), scriptMs: ms('ScriptDuration') }))
      expect(result.initial).toBeGreaterThan(10)
      expect(result.exact).toBe(true)
      if (!pinned) expect(result.bottom).toBeGreaterThan(200)
      if (!stills) expect(result.stepDraws).toBeLessThan(36)
      }
      await p.close()
    }
  } finally { await f.stop() }
}, 90_000)
