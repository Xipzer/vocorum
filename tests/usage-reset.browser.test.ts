// A limit past its reset has no old number in Machines > Usage, whether or not its machine reports again: one that is
// asleep would leave the account "Near limit" until it wakes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, still, stills, type Fold } from './fold-kit.ts'

const H = 3_600_000
let f: Fold, report: (accounts: unknown[]) => Promise<Response>
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const bot = await f.hub.store.addBot('beta')
  await f.hub.reload()
  report = (accounts) => fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts }) })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const login = (who: string, resets_at: number, more = {}) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Max', account: `${who}@example.test`, status: 'ok', active: false,
  limits: [{ id: 'five_hour', label: '5-hour limit', used: 96, window: 5 * H, resets_at }], threads: [], read_at: Date.now(), ...more })

test.skipIf(!ready)('a limit that reset while its machine slept shows when it was read, and one that resets on the page changes there', async () => {
  const soon = Date.now() + 15_000
  expect((await report([login('slept', Date.now() - 3 * H, { read_at: Date.now() - 4 * H }), login('watched', soon, { active: true, status: 'limited', until: soon, limited_by: { limit: 'five_hour' } })])).status).toBe(200)
  const p = await f.page('desktop', {})
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-panel > .machines-button').click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    const card = (who: string) => p.locator('.machines-panel .db-acct').filter({ hasText: `${who}@example.test` })
    const reads = (who: string) => card(who).evaluate((el) => ({ state: el.querySelector('.db-acct-state')?.textContent ?? '', used: el.querySelector('.db-limit-num')?.textContent, when: el.querySelector('.db-limit-when')?.textContent }))
    await card('slept').waitFor()
    expect(await reads('slept')).toEqual({ state: '', used: undefined, when: 'Reset · read 4h ago' })
    expect(await reads('watched')).toMatchObject({ used: '96%', state: expect.stringContaining('Back') })
    await expect.poll(() => reads('watched'), { timeout: 20_000, interval: 250 }).toEqual({ state: '', used: undefined, when: 'Reset · read 1m ago' })
    // On one line, inside its card.
    expect(await card('slept').locator('.db-limit-when').evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 24)).toBe(true)
    expect(Date.now()).toBeGreaterThanOrEqual(soon)
    expect(Date.now() - soon).toBeLessThan(5000)
  } finally { await p.context().close() }
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: limits that reset since they were read, ${size}, ${theme}`, async () => {
    const week = { id: 'week', label: 'Weekly limit', used: 61, window: 168 * H, resets_at: Date.now() + 50 * H }
    const with_ = (l: ReturnType<typeof login>) => ({ ...l, limits: [...l.limits, week] })
    expect((await report([with_(login('studio', Date.now() + 2 * H, { active: true })), with_(login('attic', Date.now() - 3 * H, { read_at: Date.now() - 4 * H })), with_(login('garden', Date.now() - 60 * H, { read_at: Date.now() - 75 * H }))])).status).toBe(200)
    const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {})
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    if (size === 'phone') await p.getByRole('button', { name: 'Channels' }).first().click()
    await p.locator('.user-panel > .machines-button').click()
    await p.getByRole('tab', { name: 'Usage' }).click()
    await p.locator('.db-acct').nth(2).waitFor()
    await still(p, `usage-reset-${size}-${theme}`)
    await p.context().close()
  }, 60_000)
