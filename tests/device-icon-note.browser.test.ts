// An installed app offers only the icons its build carries, so On device can list fewer than the
// set (the iPhone app 0.2.89 carries six). Then one
// muted line under the grid says more come with the next app update; no button, no link. Never in
// a browser, never In app, never from an app that carries them all (or more). ICON_NOTE_SHOTS=1
// keeps a still of each beside the run's traces.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import icons from '../web/src/app-icons.json' with { type: 'json' }

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LINE = 'More icons come with the next app update.'
const ids = icons.map(i => i.id), own = icons.filter(i => !('only' in i)).map(i => i.id)
const six = ['vocorum', 'pink', 'blurple', 'cyan', 'paper', 'onyx']
const SHELLS = {
  'six-choice iOS app': six,
  'iOS app from before the glass one': own,
  'iOS app with every icon': ids,
  'iOS app with every icon and a newer one': [...ids, 'future'],
  browser: null,
} as const

const picker = async (p: Page) => {
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).or(p.locator('.profile-dock button')).click()
  await p.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: /Appearance/ }).first().click()
  const group = p.getByRole('radiogroup', { name: 'App icon' })
  await group.waitFor()
  return group
}
const location = (p: Page, name: 'In app' | 'On device') => p.getByRole('radiogroup', { name: 'Icon location' }).getByRole('radio', { name }).click()
const choices = (p: Page) => p.locator('input[name="app-icon"]').evaluateAll(inputs => inputs.map(i => (i as HTMLInputElement).value))

for (const [shell, supported] of Object.entries(SHELLS))
  test.skipIf(!behaviour)(`${shell}: On device says more icons are coming only when the app lacks one that every place has`, async () => {
    const app = supported !== null
    const p = await f.page('phone', { theme: 'dark' }, app ? { touch: true, ios: [...IOS_APP_FEATURES, 'app-icon'] } : { touch: true })
    try {
      if (app) {
        await p.exposeFunction('iconCommand', async (cmd: string, id: string) => cmd === 'app_icons' ? { current: 'onyx', choices: supported, scope: 'home' } : { current: id })
        await p.addInitScript(`(() => {
          const bridge = window.__TAURI_INTERNALS__, base = bridge.invoke
          bridge.invoke = (cmd, args) => cmd === 'app_icons' || cmd === 'set_app_icon'
            ? window.iconCommand(cmd, args?.id) : base(cmd, args)
        })()`)
      }
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      const group = await picker(p)
      const box = group.locator('..')
      const line = box.getByText(LINE, { exact: true })
      // In app is the whole set wherever it runs: no line.
      expect(await line.count()).toBe(0)
      await location(p, 'On device')
      const offered = supported === null ? own : ids.filter(id => supported.includes(id))
      await expect.poll(() => choices(p)).toEqual(offered)
      const fewer = app && own.some(id => !offered.includes(id))
      expect(await line.count(), shell).toBe(fewer ? 1 : 0)
      if (fewer) {
        // Under the grid, in the muted note colour, and nothing to press.
        const where = await line.evaluate((el) => {
          const grid = el.parentElement!.querySelector('[role="radiogroup"][aria-label="App icon"]')!
          const probe = document.createElement('i')
          probe.style.color = 'var(--text-muted)'
          el.parentElement!.append(probe)
          const muted = getComputedStyle(probe).color
          probe.remove()
          return { below: el.getBoundingClientRect().top >= grid.getBoundingClientRect().bottom, after: grid.nextElementSibling === el, muted: getComputedStyle(el).color === muted, controls: el.querySelectorAll('a, button, input').length }
        })
        expect(where).toEqual({ below: true, after: true, muted: true, controls: 0 })
      }
      if (process.env['ICON_NOTE_SHOTS']) await box.screenshot({ path: `${process.env['DEVICE_TRACES']}/${shell}.png` })
      await location(p, 'In app')
      expect(await line.count()).toBe(0)
    } finally { await p.context().close() }
  }, 60_000)
