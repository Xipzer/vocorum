// Stills of the accounts by machine (Accounts.tsx) on made-up accounts in a real shape: nine of them, three machines.
import { afterAll, beforeAll, test } from 'vitest'
import { startFold, still, stills, type Fold } from './fold-kit.ts'
const H = 3_600_000, now = Date.now()
let f: Fold
beforeAll(async () => {
  if (!stills) return
  f = await startFold()
  const login = (who: string, provider: string, name: string, used: number, left: number, active: boolean, more = {}) => ({ id: `${provider.toLowerCase()}:${who}`, provider, kind: 'plan', name, account: `${who}@example.test`, status: 'ok', active, limits: [{ id: 'seven_day', label: 'Weekly limit', used, window: 168 * H, resets_at: now + left * H }], threads: [], read_at: now, ...more })
  const key = (id: string, name: string, month: number, more = {}) => ({ id: `anthropic:key:${id}`, provider: 'Anthropic', kind: 'key', name, hint: `…${id.toUpperCase()}`, status: 'ok', active: false, limits: [], spend: { today: 0, month }, threads: [], read_at: now, ...more })
  const harbor = (on: boolean) => login('harborlightman', 'Claude', 'Claude Ultra', 8, 98, on), bellows = (on: boolean) => login('adrianbellow', 'Claude', 'Claude Ultra', 0, 87, on)
  const all: Record<string, unknown[]> = {
    laptop: [harbor(true)],
    tower: [harbor(true), bellows(false), login('cobaltmultiply', 'ChatGPT', 'ChatGPT Pro', 100, 141, true, { status: 'limited', until: now + 141 * H }),
      login('kestrelworks', 'Claude', 'Claude Ultra', 0, 98, false), login('marlowfields', 'Claude', 'Claude Ultra', 86, 40, false), login('oldstudio', 'ChatGPT', 'ChatGPT Plus', 0, 100, false, { status: 'login', limits: [] }),
      key('rqaa', 'Anthropic', 0), key('iqaa', 'Anthropic 5', 225.77, { status: 'credit' })],
    studio: [bellows(true), login('harborlightman', 'ChatGPT', 'ChatGPT Free', 0, 720, true)],
  }
  for (const m of Object.keys(all)) {
    const bot = await f.hub.store.addBot(m)
    await f.hub.reload()
    const res = await fetch(`${f.hub.localUrl}/hub/usage/plans`, { method: 'PUT', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ accounts: all[m] }) })
    if (!res.ok) throw new Error(await res.text())
  }
}, 120_000)
afterAll(async () => { await f?.stop() })
for (const theme of ['vocorum', 'dark', 'light'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: the accounts by machine, ${size}, ${theme}`, async () => {
    const p = await f.page(size, theme === 'vocorum' ? {} : { theme })
    // Made-up machine pictures.
    const faces: Record<string, [string, string]> = { laptop: ['#c2542d', 'M16 4a8 8 0 0 1 8 8v12l-3-2-2 2-3-2-3 2-2-2-3 2V12a8 8 0 0 1 8-8Z'], tower: ['#7153c6', 'M16 3L19 13L29 16L19 19L16 29L13 19L3 16L13 13Z'], studio: ['#097877', 'M3 23L12 8L17 16L21 11L29 23Z'] }
    await p.route('**/client/state*', async (r) => {
      const response = await r.fetch({ headers: { ...r.request().headers(), 'x-vocorum-state': '' } })
      const state = await response.json()
      if (state.users) state.machine_icons = Object.fromEntries(Object.keys(faces).map((m) => [m, { avatar: 'made-up', guild_icon: null }]))
      await r.fulfill({ json: state })
    })
    await p.route('**/client/machine-icons/*/avatar*', (r) => {
      const [bg, d] = faces[new URL(r.request().url()).pathname.split('/')[3]!]!
      return r.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${bg}"/><path d="${d}" fill="#fff"/></svg>` })
    })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.reload()
    if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
    const b = p.locator('.user-panel > .machines-button, .machines-button').first()
    await (size === 'phone' ? b.tap() : b.click())
    await p.getByRole('tab', { name: 'Usage' }).click()
    await p.locator('.machines-panel .db-account').first().waitFor()
    await p.waitForTimeout(400)
    await still(p, `usage-machine-${size}-${theme}`)
    const line = p.locator('.machines-panel .db-runs button').nth(1)
    await (size === 'phone' ? line.tap() : line.click())
    await p.locator('.sheet-layer .sheet-item').first().waitFor()
    await p.waitForTimeout(500)
    await still(p, `usage-menu-${size}-${theme}`)
    if (theme !== 'light') {
      await p.goBack()
      await p.locator('.sheet-layer').waitFor({ state: 'detached' })
      const spare = p.locator('.machines-panel .db-spare button').nth(2)
      await (size === 'phone' ? spare.tap() : spare.click())
      await p.locator('.db-account-facts').waitFor()
      await p.waitForTimeout(500)
      await still(p, `usage-facts-${size}-${theme}`)
    }
    if (size === 'desktop') {
      await p.keyboard.press('Escape')
      await f.go(p, '#/overview')
      await p.locator('.chat.overview .db-account').first().waitFor()
      await still(p, `usage-dashboard-${size}-${theme}`)
    }
    await p.context().close()
  }, 60_000)
