import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { behaviour, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

// What he sends moves the chat once. The line under it ("Waiting for Studio") came with the hub's answer, a tenth of a
// second after the message, and lifted everything a second time.
let f: Awaited<ReturnType<typeof startFold>>
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const size of ['phone', 'desktop'] as const) test.skipIf(!behaviour)(`his own message is as tall on its way as it is once the hub has it: ${size}`, async () => {
  const p = await f.page(size)
  try {
    const id = f.demo.website.id
    // The hub's own line: a greeting made up here has the page read the chat again a second later, from a hub that was
    // never given what is sent below.
    const line = await pairedEvents(f, p), emit = (t: string, d: object) => line.send(JSON.stringify({ t, d }))
    await p.route('**/client/state*', async (route) => {
      const response = await route.fetch({ headers: { ...route.request().headers(), 'x-vocorum-state': '' } }), state = await response.json()
      await route.fulfill({ json: { ...state, features: [...new Set([...(state.features ?? []), 'delivery', 'delivery-state'])] } })
    })
    // Whether the hub keeps who a message waits for here.
    let answers = false
    const inbox = { state: 'committed', machine: 'Studio', revision: 1, at: Date.now() }
    await p.route(`**/client/channels/${id}/messages*`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const { content, nonce } = route.request().postDataJSON() as { content: string; nonce: string }
      await new Promise((done) => setTimeout(done, 400))
      await route.fulfill({ json: { id: snowflake(), channel_id: id, timestamp: new Date().toISOString(), edited_timestamp: null, type: 0, author: { id: f.owner, username: 'Fixture' }, content, nonce, attachments: [], embeds: [], mentions: [], ...(answers && { inbox }) } })
    })
    await f.go(p, `#/c/${id}`)
    const box = p.locator('.composer textarea'), rows = p.locator('.chat-history .message')
    await rows.last().waitFor()
    // Every look his newest message has from its first frame until the hub has it, and a little after.
    const send = async (words: string) => {
      await p.evaluate((words) => {
        const seen: Array<{ tall: number; line: string; sending: boolean }> = []
        Object.assign(window, { seen, watching: true })
        const look = () => {
          const row = [...document.querySelectorAll('.chat-history .message')].findLast((el) => el.textContent?.includes(words))
          if (row) {
            const now = { tall: Math.round(row.getBoundingClientRect().height), line: row.querySelector('.send-waiting')?.textContent ?? '', sending: row.classList.contains('sending') }
            if (JSON.stringify(now) !== JSON.stringify(seen.at(-1))) seen.push(now)
          }
          if ((window as unknown as { watching: boolean }).watching) requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }, words)
      await box.fill(words)
      await (size === 'phone' ? p.locator('.composer .send').click() : box.press('Enter'))
      await p.locator('.message:not(.sending)', { hasText: words }).waitFor()
      await p.waitForTimeout(100)
      return p.evaluate(() => { const w = window as unknown as { seen: Array<{ tall: number; line: string; sending: boolean }>; watching: boolean }; w.watching = false; return w.seen })
    }
    const steady = (seen: Awaited<ReturnType<typeof send>>, line: string) => {
      expect(seen.map((s) => s.sending), JSON.stringify(seen)).toEqual([true, false])
      expect(new Set(seen.map((s) => s.tall)).size, JSON.stringify(seen)).toBe(1)
      expect(seen.map((s) => s.line)).toEqual([line, line])
    }
    // A chat whose hub says nothing of an agent gets no line, not for a moment.
    steady(await send('First, with nobody there'), '')
    // The thread's agent takes messages: said from the first frame, also before the hub ever answered so here.
    answers = true
    await emit('SESSION_STATE', { id, state: 'idle', sendChoice: true, machine: 'Studio' })
    steady(await send('Then with Studio there'), 'Waiting for Studio')
    // An older machine offers no choice; that the last message had the line is enough.
    await emit('SESSION_STATE', { id, state: 'idle', machine: 'Studio' })
    steady(await send('And once more to it'), 'Waiting for Studio')
  } finally { await p.context().close() }
}, 60_000)
