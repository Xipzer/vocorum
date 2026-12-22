// The thread owner and the first visible author can differ. Keep Today and
// Yesterday, and only draw an unread line for genuinely new messages.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { MODES, ready, shots, stage, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold, id: string
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const thread = await f.demo.kimaki.threads.create({ name: 'Weekend plans' })
  id = thread.id
  await thread.send('We could walk to the lake.')
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

for (const [mode, app] of MODES) for (const phone of [true, false]) {
  test.skipIf(!ready)(`${phone ? 'phone' : 'tablet'} as ${mode}: opening a thread identifies its owner and dates the first message`, async () => {
    for (const theme of stage ? ['vocorum', 'dark'] : ['dark']) {
      const p = await f.page(phone ? 'phone' : { width: 1376, height: 1032 }, { theme }, { touch: true, ...app })
      try {
        await rewriteState(p, s => ({ ...s, threads: s.threads.map(t => t.id === id ? { ...t, owner_id: f.owner } : t) }))
        await f.go(p, `#/c/${id}`)
        await p.locator('.message', { hasText: 'We could walk' }).waitFor()
        const start = p.locator('.channel-start')
        await start.waitFor()
        if (stage) await p.screenshot({ path: `${shots}/${stage}-${phone ? 'phone' : 'tablet'}-${app.ios ? 'app' : 'browser'}-${theme}.png` })
        if (stage === 'before') continue
        expect(await start.locator('h2').innerText()).toBe('Weekend plans')
        expect(await start.locator('p').innerText()).toContain('Started by owner')
        expect(await p.locator('.day-divider').first().innerText()).toMatch(/^(Today|Yesterday)\s*$/)
        expect(await p.locator('.new-divider').count()).toBe(0)
      } finally { await p.context().close() }
    }
  }, 60_000)
}
