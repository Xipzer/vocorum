// Machines > Usage on a fleet of three machines: a ChatGPT and a Claude
// login in use on each of two, keys saved beside them, one key out of credit and one login at its weekly limit.
// Each machine reports what it has and whether its own agents run on it (`active`), as a machine's bot does.
import type { Locator, Page } from 'playwright-core'
import { engine, type Fold } from './fold-kit.ts'

const H = 3_600_000
export type Seeded = { report: (machine: string, accounts: unknown[]) => Promise<Response> }

export function usageAccounts(now: number) {
  const weekly = (used: number, left: number) => [{ id: 'seven_day', label: 'Weekly limit', used, window: 168 * H, resets_at: now + left }]
  // The half hour keeps "6d 1h" while a test runs: what is left is cut, not rounded.
  const claude = (who: string, used: number, active: boolean) => ({ id: `claude:${who}`, provider: 'Claude', kind: 'plan', name: 'Ultra', account: `${who}@example.test`, status: 'ok', active, limits: weekly(used, 145.5 * H), threads: [], read_at: now })
  const out = { id: 'anthropic:key:iqaa', provider: 'Anthropic', kind: 'key', name: 'Anthropic 5', hint: '...IQAA', status: 'credit', since: now - 5 * H, active: false, limits: [], spend: { today: 0, month: 225.77 }, threads: [], read_at: now }
  const spare = { id: 'anthropic:key:rqaa', provider: 'Anthropic', kind: 'key', name: 'Anthropic', hint: '...RQAA', status: 'ok', active: false, limits: [], spend: { today: 0, month: 0 }, threads: [], read_at: now }
  const pro = { id: 'chatgpt:casey', provider: 'ChatGPT', kind: 'plan', name: 'Pro', account: 'casey@example.test', status: 'limited', until: now + 60 * H, active: true, limits: weekly(100, 60 * H), threads: [], read_at: now }
  const free = { id: 'chatgpt:blake', provider: 'ChatGPT', kind: 'plan', name: 'Free', account: 'blake@example.test', status: 'ok', active: true, limits: [{ id: 'month', label: '720 hour', used: 0, window: 720 * H, resets_at: now + 720 * H }], threads: [], read_at: now }
  return {
    alpha: [claude('blake', 0, true)],
    beta: [out, pro, claude('avery', 54, true), claude('blake', 0, false), spare],
    gamma: [claude('avery', 54, true), free],
  }
}

export async function seedUsage(f: Fold, now = Date.now()): Promise<Seeded> {
  const machines = ['alpha', 'beta', 'gamma'] as const
  const bots = Object.fromEntries(await Promise.all(machines.map(async (m) => [m, await f.hub.store.addBot(m)] as const)))
  await f.hub.reload()
  const report = (machine: string, accounts: unknown[]) =>
    fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bots[machine]!.clientId}:${bots[machine]!.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts }) })
  const all = usageAccounts(now)
  for (const m of machines) {
    const res = await report(m, all[m])
    if (res.status !== 200) throw new Error(`report ${m}: ${res.status} ${await res.text()}`)
  }
  return { report }
}

// A hold on a touch screen. Chromium is given the touch itself; WebKit, which has no such session, the
// contextmenu event a hold ends in there (as phone-notifications does).
export async function hold(p: Page, on: Locator) {
  if (engine !== 'chromium') return on.dispatchEvent('contextmenu')
  const box = (await on.boundingBox())!
  const c = await p.context().newCDPSession(p)
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 20, y: box.y + box.height / 2 }] })
  await p.waitForTimeout(700)
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
