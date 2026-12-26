// Server Settings are of the server whose name was pressed: on a new device, which has picked none and opens on some chat,
// and beside another window, which picks its own.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { snowflake } from '../src/config.ts'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const PICK = "Object.keys(localStorage).find((k) => k.startsWith('guild:'))"
for (const screen of ['desktop', 'phone'] as const) test.skipIf(!ready)(`Server Settings open for the server that is shown: ${screen}`, async () => {
  const phone = screen === 'phone', p = await f.page(screen, { theme: 'dark' })
  const second = snowflake()
  try {
    // The first chat of all is of the second server.
    await rewriteState(p, (s) => ({ ...s, guilds: [...s.guilds, { ...s.guilds[0]!, id: second, name: 'Studio', icon: null }],
      members: { ...s.members, [second]: Object.values(s.members)[0]! },
      channels: s.channels.map((c) => (c.id === s.channels.find((x) => x.type === 0)!.id ? { ...c, guild_id: second, parent_id: null } : c)) }))
    await f.go(p, '')
    const press = (l: ReturnType<typeof p.locator>) => (phone ? l.tap() : l.click())
    const settingsOf = async () => {
      if (phone && !(await p.locator('.sidebar.open').count())) await press(p.getByRole('button', { name: 'Channels' }).first())
      const title = p.locator('.sidebar .side-title')
      expect(await title.innerText()).toContain('Studio')
      await press(title)
      await press(p.locator('.sheet-item', { hasText: 'Server Settings' }))
      const layer = p.locator('.settings-layer')
      await layer.waitFor()
      const heading = await layer.locator('.settings-nav-head, .settings-phone-heading').first().innerText()
      await p.keyboard.press('Escape')
      await layer.waitFor({ state: 'detached' })
      return heading.toLowerCase()
    }
    expect(await settingsOf()).toContain('studio')
    // Another window goes to the first server.
    await p.evaluate(`localStorage.setItem(${PICK}, ${JSON.stringify(f.demo.kimaki.guildId)})`)
    expect(await settingsOf()).toContain('studio')
  } finally { await p.context().close() }
}, 60_000)
