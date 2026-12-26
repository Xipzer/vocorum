// Drive the real client with controlled activity edges, including a switch
// while the old channel's exit is still on screen.
import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, saidRuns, startFold, type Fold } from './fold-kit.ts'

let f: Fold
const people: string[] = []
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  const token = fs.readFileSync(f.hub.options.paths.adminToken, 'utf8').trim()
  for (const username of ['alex', 'robin', 'sam', 'kim']) {
    const res = await fetch(`${f.hub.localUrl}/admin/people`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ username, guilds: [f.demo.website.guildId] }) })
    people.push(((await res.json()) as { user: { id: string } }).user.id)
  }
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

for (const mode of ['desktop', 'phone app', 'reduced', 'app setting'] as const) {
  test.skipIf(!behaviour)(`activity moves only at the edges: ${mode}`, async () => {
    const phone = mode === 'phone app' || mode === 'app setting'
    const reduced = mode === 'reduced' || mode === 'app setting'
    const p = await f.page(phone ? 'phone' : 'desktop', mode === 'app setting' ? { 'reduce-motion': 'on' } : {}, { ios: phone })
    try {
      await p.emulateMedia({ reducedMotion: mode === 'reduced' ? 'reduce' : 'no-preference' })
      const id = f.demo.website.id
      let seq = 0, emit!: (t: string, d: object) => void
      const saysRun = await saidRuns(p)
      await p.routeWebSocket('**/client/events', ws => {
        emit = (t, d) => ws.send(JSON.stringify({ t, s: seq++, d: t === 'SESSION_STATE' ? saysRun(d as { id: string }) : d }))
        emit('HELLO', {})
      })
      await f.go(p, `#/c/${id}`)
      const slot = p.locator('.footer .status-line')
      await slot.waitFor({ state: 'attached' })
      const box = p.locator('.composer textarea').first()
      await box.fill('An unsent draft')
      await box.blur()
      const before = await box.boundingBox()
      // Remember distinct, finite motions, excluding the ambient dots. Hold
      // the last exit so a slow runner can still exercise a mid-flight switch.
      await slot.evaluate(el => {
        const seen = new Set<Animation>()
        Object.assign(window, { edges: seen })
        new MutationObserver(() => {
          for (const a of el.getAnimations({ subtree: true })) {
            // The app setting reduces ambient CSS animations to a single 0.01ms frame.
            const timing = a.effect?.getTiming()
            if (!timing || timing.iterations === Infinity || Number(timing.duration) < 1 || seen.has(a)) continue
            seen.add(a)
            if ('hold' in window && (a.effect as KeyframeEffect).target?.closest('[inert]')) a.pause()
          }
        }).observe(el, { childList: true, characterData: true, subtree: true })
      })
      const edges = () => p.evaluate(() => (window as unknown as { edges: Set<Animation> }).edges.size)
      const activity = (working: boolean) => emit('SESSION_STATE', { id, state: working ? 'busy' : 'idle', activity: { source: 'agent', working, workers: false } })
      const timer = slot.locator('.footer-line:not([inert]) .working-for')
      activity(true)
      await timer.waitFor()
      const entry = await edges()
      expect(entry > 0).toBe(!reduced)
      const initial = await timer.innerText()
      activity(true)
      emit('TYPING_START', { channel_id: id, user_id: f.demo.bot.user!.id })
      await expect.poll(() => timer.innerText()).not.toBe(initial)
      expect(await edges()).toBe(entry)
      expect(await box.boundingBox()).toEqual(before)

      // Scheduled comes when the run has been seen to end.
      const schedule = { id: '10001', kind: 'message', channel_id: id }
      emit('SCHEDULE_UPDATE', { ...schedule, status: 'pending' })
      activity(false)
      const link = slot.locator('.footer-line:not([inert]) .scheduled-link')
      await link.waitFor()
      expect(await slot.locator('.footer-line:not([inert])').textContent()).not.toContain('working')
      await link.click({ trial: true })
      expect((await edges()) > entry).toBe(!reduced)
      emit('SCHEDULE_UPDATE', { ...schedule, status: 'cancelled' })
      await link.waitFor({ state: 'detached' })

      emit('TYPING_START', { channel_id: id, user_id: people[0], expires_in_ms: 800 })
      await slot.getByText(/is typing/).waitFor()
      const typed = await edges()
      expect(typed > entry).toBe(!reduced)
      activity(true)
      await timer.waitFor()
      await expect.poll(() => slot.locator('.fades').count()).toBe(0)
      await slot.locator('[inert]').waitFor({ state: 'detached' })
      await p.evaluate(() => { Object.assign(window, { hold: true }) })
      const began = await edges(), started = await timer.innerText()
      expect(began > typed).toBe(!reduced)
      await expect.poll(() => timer.innerText()).not.toBe(started)
      expect(await edges()).toBe(began)
      activity(false)
      await slot.locator('.footer-line:not([inert])').waitFor({ state: 'detached' })
      expect((await edges()) > began).toBe(!reduced)
      if (reduced) expect(await slot.textContent()).toBe('')
      else {
        const exit = slot.locator('[inert][aria-hidden=true]')
        expect(await exit.textContent()).toContain('is working')
        expect(await exit.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none')
      }
      expect(await box.inputValue()).toBe('An unsent draft')
      await p.evaluate(other => { location.hash = `#/c/${other}` }, f.demo.kimaki.id)
      await p.locator('.chat-header .sub-topic').waitFor()
      expect(await slot.textContent()).toBe('')
    } finally { await p.context().close() }
  }, 30_000)
}

// A person who types while the agent works was named as working too ("Studio, alex is working"), and two who
// typed were "alex, robin is typing" (R100).
test.skipIf(!behaviour)('who types and who works are said apart, and he is never told of himself', async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const p = await f.page(size, {}, { ios: size === 'phone' })
    try {
      const id = f.demo.website.id
      let seq = 0, emit!: (t: string, d: object) => void
      const saysRun = await saidRuns(p)
      await p.routeWebSocket('**/client/events', ws => {
        emit = (t, d) => ws.send(JSON.stringify({ t, s: seq++, d: t === 'SESSION_STATE' ? saysRun(d as { id: string }) : d }))
        emit('HELLO', {})
      })
      await f.go(p, `#/c/${id}`)
      const slot = p.locator('.footer .status-line')
      await slot.waitFor({ state: 'attached' })
      const says = () => slot.locator('.footer-line:not([inert]) .num').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim()))
      const types = (who: string, ms = 10_000) => emit('TYPING_START', { channel_id: id, user_id: who, expires_in_ms: ms })
      const works = (working: boolean) => emit('SESSION_STATE', { id, state: working ? 'busy' : 'idle', activity: { source: 'agent', working, workers: false } })
      types(f.owner)
      await p.waitForTimeout(300)
      expect(await says()).toEqual([])
      types(people[0]!)
      await expect.poll(says).toEqual(['alex is typing'])
      types(people[1]!)
      await expect.poll(says).toEqual(['alex and robin are typing'])
      works(true)
      await expect.poll(says).toEqual([expect.stringMatching(/^\S.* is working · \d+s · alex and robin are typing$/)])
      types(f.demo.bot.user!.id)
      await p.waitForTimeout(300)
      expect(await says()).toEqual([expect.stringMatching(/^[^,]+ is working · \d+s · alex and robin are typing$/)])
      types(people[2]!); types(people[3]!)
      await expect.poll(says).toEqual([expect.stringMatching(/ is working · \d+s · Several people are typing$/)])
      const line = await slot.boundingBox(), box = await p.locator('.composer textarea').first().boundingBox()
      expect(line!.y + line!.height).toBeLessThanOrEqual(box!.y)
      if (process.env['HUB_SCREENSHOTS']) await p.locator('.app > .chat .footer').screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/typing-${size}.png` })
      works(false)
      await expect.poll(says).toEqual(['Several people are typing'])
    } finally { await p.context().close() }
  }
}, 60_000)
