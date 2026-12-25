import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'
import { wholeState } from './helpers.ts'

test.skipIf(!ready)('real marked hits and filter-only excerpts resolve live tags once across access changes', async () => {
  const f = await startFold()
  try {
    const c = f.demo.website
    const body = '\\@here \\<@71> `<#72>` <@71> <#72>'
    const hidden = ['FIXTURE', 'PASSWORD'].join('_') + '=' + 'sample'.repeat(4)
    const hit = await c.send(`Grove ${body}\n${hidden}`)
    const code = await c.send('`Grove <@71> **example**` \\<#72> <@!71> <#72>')
    const adjacent = await c.send('``**Grove** raw_value <@!71>`` \\*literal\\*')
    const fieldName = 'Search messages'
    for (const theme of ['dark', 'vocorum']) {
      const p = await f.page({ width: 1280, height: 800 }, { theme }, { windows: true })
      let access: string | null = 'First'
      // Only the local directory is varied. Search, masking, ranking and
      // snippet generation all run on the disposable hub.
      await p.route('**/client/state*', async route => {
        if (new URL(route.request().url()).pathname !== '/client/state') return route.continue()
        const response = await wholeState(route)
        const state = await response.json()
        if (access && state.channels) {
          state.users.push({ id: '71', username: `${access}User`, bot: false })
          state.channels.push({ id: '72', guild_id: c.guildId, name: `${access}Room`, type: 0 })
        }
        await route.fulfill({ response, json: state })
      })
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Separate draft')
      await p.keyboard.press('Control+Shift+f')
      const field = p.getByRole('textbox', { name: fieldName })
      const first = p.locator(`[data-result="${hit.id}"] .snippet`)
      const second = p.locator(`[data-result="${code.id}"] .snippet`)
      const third = p.locator(`[data-result="${adjacent.id}"] .snippet`)
      const shots = process.env['HUB_SCREENSHOTS']
      for (const next of ['First', null, 'New']) {
        if (next !== 'First') {
          access = next
          const state = p.waitForResponse(r => new URL(r.url()).pathname === '/client/state')
          f.hub.events.send('ACCESS_CHANGED', { guild_id: c.guildId }, { guildId: c.guildId })
          await (await state).finished()
          await expect.poll(() => p.locator('.sidebar [data-nav="72"]').count()).toBe(access ? 1 : 0)
        }
        const names = access ? `@${access}User #${access}Room` : '@someone #channel'
        for (const [kind, query] of [['marked', 'Grove'], ['fallback', 'in:website ']] as const) {
          await field.fill(query)
          // What the last words found stays until these are answered.
          await p.locator('.search-body:not([aria-busy]) .result').first().waitFor()
          await first.waitFor()
          await second.waitFor()
          expect.soft((await first.innerText()).replace(/\s+/g, ' ')).toMatch(new RegExp(`^Grove @here <@71> <#72> ${names} FIXTURE_?PASSWORD=••••••$`))
          expect.soft(await second.innerText()).toBe(`Grove <@71> **example** <#72> ${names}`)
          expect.soft(await third.innerText()).toBe('**Grove** raw_value <@!71> *literal*')
          for (const row of [first, second, third]) expect.soft(await row.locator('mark').allTextContents()).toEqual(kind === 'marked' ? ['Grove'] : [])
          expect(await draft.inputValue()).toBe('Separate draft')
          if (shots) await p.screenshot({ path: `${shots}/${theme}-${access ?? 'revoked'}-${kind}.png` })
        }
      }
      await p.context().close()
    }
  } finally { await f.stop() }
}, 45_000)
