import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, engine, startFold, type Fold } from './fold-kit.ts'
import { kimakiModel, seedThreads } from './kimaki-model-bot.ts'
import { openDashboardTab } from './dashboard-tab.ts'

let f: Fold, id: string
const runnable = behaviour && engine === 'chromium'
beforeAll(async () => {
  if (!runnable) return
  f = await startFold()
  await kimakiModel(f.demo)
  const [thread] = await seedThreads(f.demo, [{ name: 'Catalogue review', model: 'anthropic/claude-opus-5-5' }])
  id = thread!.id
}, 60_000)
afterAll(async () => { if (f) await f.stop() })

for (const theme of ['vocorum', 'dark']) for (const mode of ['desktop', 'phone', 'refresh', 'running', 'runs', 'slash']) {
  test.skipIf(!runnable)(`catalogue ${mode}, ${theme}`, async () => {
    const phone = mode === 'phone'
    const p = await f.page(phone ? 'phone' : 'desktop', { theme }, { ios: phone })
    const shots = process.env['HUB_SCREENSHOTS']
    const shot = async (tag: string) => { if (shots) await p.screenshot({ path: `${shots}/${theme}-${mode}-${tag}.png`, animations: 'disabled' }) }
    const session = { id, state: 'busy', title: 'Catalogue review', machine: 'desk', since: new Date().toISOString(), projectId: 'demo', project: 'Demo', model: { id: 'twin', provider: 'alpha', effort: 'high' } }
    const hold = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
    const queries: string[] = []
    let writes = 0, first = true
    const sources = () => [
      { name: 'Studio · Twin', value: 'alpha/twin', access: first ? 'plan' : 'api', released: 101 },
      { name: 'Studio · Twin', value: 'beta/twin', access: 'plan', released: 102 },
      { name: 'Studio · Local', value: 'alpha/local', access: 'unknown' },
      { name: 'Studio · Metered', value: 'alpha/paid', access: 'api' },
    ]
    p.setDefaultTimeout(3200)
    try {
      await p.route('**/client/commands', r => { writes++; return r.abort() })
      await p.route('**/client/overview*', r => r.fulfill({ json: { machines: [], sessions: [session], server_time_ms: Date.now() } }))
      await p.route('**/client/autocomplete', async r => {
        const { options, focused } = r.request().postDataJSON()
        const q = String(options[0]?.value ?? '')
        if (q === ':current:') return r.fulfill({ json: { choices: [] } })
        queries.push(q)
        if (q === 'late' || (mode === 'running' && !q)) { started.resolve(); await hold.promise }
        const choices = focused === 'variant' ? [{ name: 'Default', value: 'none' }]
          : q === 'archive' ? [{ name: 'Third · Archived', value: 'third/old' }]
          : q === 'late' ? [{ name: 'Third · Obsolete', value: 'third/old', access: 'plan' }] : sources()
        return r.fulfill({ json: { choices } }).catch(() => {})
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const picks = ['alpha/twin', 'beta/twin', 'alpha/twin', 'absent/ghost']
      await p.evaluate(values => localStorage.setItem(`model-picks:${localStorage.getItem('input:active')}`, JSON.stringify(values)), picks)
      const revoke = async () => {
        await p.route('**/client/state', async r => {
          const response = await r.fetch({ headers: { ...(await r.request().allHeaders()), 'x-vocorum-state': '' } })
          const state = await response.json()
          delete state.checkpoint
          state.commands = []
          state.guildCommands = {}
          await r.fulfill({ response, json: state })
        })
        const refreshed = p.waitForResponse('**/client/state')
        f.hub.events.send('ACCESS_CHANGED', { guild_id: f.demo.kimaki.guildId })
        await refreshed
      }
      if (mode === 'slash') {
        const box = p.locator('.composer textarea').first()
        await box.fill('/model')
        await p.locator('.slash-item').filter({ hasText: '/model' }).first().click()
        await p.locator('.slash-pill').filter({ hasText: /^model$/ }).click()
        const choices = p.locator('.slash-choices')
        await choices.waitFor()
        // Access said only where it is known: never a row of "Access unknown".
        expect.soft(await choices.innerText()).not.toContain('Access unknown')
        await shot('choices')
        return
      }
      if (mode.startsWith('run')) {
        const run = (await openDashboardTab(p, 'Running')).locator('.run-row').filter({ hasText: session.title }).first()
        await run.hover()
        await run.getByRole('button', { name: /^Change model/ }).click()
        if (mode === 'runs') {
          await p.getByRole('menuitemradio', { name: /Twin/ }).first().waitFor()
          await shot('options')
          const browse = p.getByText('Browse models', { exact: true })
          expect(await browse.count()).toBe(1)
          await browse.click()
          await p.getByRole('searchbox', { name: 'Search models' }).fill('archive')
          await p.getByRole('radio', { name: /Archived/ }).waitFor()
          await shot('older')
          return
        }
        await started.promise
        await revoke()
        hold.resolve()
        await p.waitForTimeout(240)
        await shot('invalidated')
        expect(await p.getByRole('menuitemradio', { name: /Twin/ }).count()).toBe(0)
        return
      }
      if (phone) await p.locator('.chat-header .menu').tap()
      const row = p.locator(`.channel-list [data-nav="${id}"]`)
      if (!await row.isVisible()) await p.locator('.channel-list .channel.older[aria-label*="#kimaki"]').click()
      const open = async () => {
        if (phone) {
          const cdp = await p.context().newCDPSession(p)
          await row.scrollIntoViewIfNeeded()
          const r = (await row.boundingBox())!
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] })
          await p.getByRole('menuitem', { name: /^Model/ }).waitFor()
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await cdp.detach()
          await p.getByRole('menuitem', { name: /^Model/ }).tap()
        } else {
          await row.click({ button: 'right' })
          await p.getByRole('menuitem', { name: /^Model/ }).hover()
        }
        await p.getByText('Browse models', { exact: true }).waitFor()
      }
      await open()
      if (mode === 'refresh') {
        const provider = p.getByRole('menuitem', { name: 'Studio (alpha)' })
        await provider.hover()
        await p.getByRole('menuitemradio', { name: /Twin.*Plan/ }).waitFor()
        first = false
        for (let i = 0; i < 3; i++) await p.keyboard.press('Escape')
        await open()
        await provider.hover()
        await p.getByRole('menuitemradio', { name: /Twin/ }).waitFor()
        await shot('new-route')
        expect.soft(await p.getByRole('menuitemradio', { name: /Twin/ }).innerText()).toContain('API key')
        expect.soft(queries.length).toBeGreaterThanOrEqual(2)
        await revoke()
        await expect.poll(() => p.getByRole('menuitemradio', { name: /Twin/ }).count()).toBe(0)
        return
      }
      await shot('groups')
      for (const name of ['Recently used', 'Frequently used', 'Studio (alpha)', 'Studio (beta)']) expect(await p.getByText(name, { exact: true }).count()).toBeGreaterThan(0)
      const category = p.getByRole('menuitem', { name: 'Recently used' })
      if (phone) await category.tap(); else await category.hover()
      const rows = p.getByRole('menuitemradio', { name: /Twin/ })
      await rows.first().waitFor()
      const recent = await rows.locator('.sheet-item-text').allInnerTexts()
      expect.soft(recent.join('\n')).not.toContain('Access unknown')
      await shot('recent')
      expect.soft(recent).toHaveLength(2)
      expect.soft(new Set(recent).size).toBe(2)
      if (phone) { await p.keyboard.press('Escape'); await open() }
      await p.getByText('Browse models', { exact: true }).click()
      const search = p.getByRole('searchbox', { name: 'Search models' })
      await p.locator('.bulk-model-row').first().waitFor()
      await shot('browse')
      const twins = await p.locator('.bulk-model-name').filter({ hasText: 'Twin' }).allInnerTexts()
      expect.soft(new Set(twins).size).toBe(2)
      expect.soft(await p.locator('.bulk-model-row').filter({ hasText: 'Local' }).innerText()).not.toContain('Access unknown')
      const filter = p.getByRole('combobox', { name: 'Model category' })
      await filter.selectOption({ label: 'Frequently used' })
      expect(await p.locator('.bulk-model-row').count()).toBe(1)
      await filter.selectOption({ label: 'Studio (alpha)' })
      expect(await p.locator('.bulk-model-row').count()).toBe(3)
      await search.fill('archive')
      const archived = p.getByRole('radio', { name: /Archived/ })
      await archived.waitFor()
      expect.soft(await archived.innerText()).not.toContain('Access unknown')
      await search.press('Enter')
      await search.fill('late')
      await started.promise
      if (phone) await revoke()
      else {
        f.hub.events.send('SESSION_STATE', { ...session, model: { ...session.model, provider: 'beta' } }, { channelId: id })
        await f.hub.events.flush()
      }
      hold.resolve()
      await p.waitForTimeout(280)
      await shot('delayed')
      expect(await p.getByText('Obsolete', { exact: true }).count()).toBe(0)
      expect(await search.count()).toBe(0)
      expect(await p.evaluate(() => JSON.parse(localStorage.getItem(`model-picks:${localStorage.getItem('input:active')}`)!))).toEqual(picks)
    } finally {
      hold.resolve()
      console.log(theme, mode, 'queries', queries.length, 'commands', writes)
      await p.context().close()
      expect(writes).toBe(0)
    }
  }, 18_000)
}
