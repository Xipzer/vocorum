import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { matchesHomeIcons } from './apps-e2e/ios-icons.ts'

// The native app reports its generated IDS, independently of the picker read by the checker.
const source = readFileSync(new URL('../apps/desktop/src-tauri/src/app_icons_list.rs', import.meta.url), 'utf8')
const choices: string[] = JSON.parse(/^pub const IDS: .*? = &(\[.*\]);$/m.exec(source)![1]!)
const report = {
  info: { features: ['app-icon'] },
  icons: { scope: 'home', current: choices[0], choices },
  iconBad: { error: 'UNKNOWN_ICON: this app was not built with that icon.' },
}

test('fresh Home Screen choices match the picker in order and refuse an unknown ID', () => {
  expect(matchesHomeIcons(report, 'fresh')).toBe(true)
  const wrongOrder = [choices[0], choices[2], choices[1], ...choices.slice(3)]
  for (const changes of [
    { choices: wrongOrder }, { choices: choices.slice(0, -1) }, { choices: [...choices, choices[0]] },
    { current: choices[1] }, { scope: 'running' }, { choices: null },
  ]) expect(matchesHomeIcons({ ...report, icons: { ...report.icons, ...changes } }, 'fresh')).toBe(false)
  for (const error of [undefined, 'it was set', 'timeout', 'NOT_UNKNOWN_ICON: unrelated']) {
    expect(matchesHomeIcons({ ...report, iconBad: { error } }, 'fresh')).toBe(false)
  }
  expect(matchesHomeIcons({ ...report, info: {} }, 'fresh')).toBe(false)
})

test('a retained Onyx selection is distinct from the fresh default and retired aliases', () => {
  const prior = { retained: 'onyx' }
  const onyx = { ...report, icons: { ...report.icons, current: prior.retained } }
  expect(matchesHomeIcons(onyx, prior)).toBe(true)
  expect(matchesHomeIcons(onyx, 'fresh')).toBe(false)
  expect(matchesHomeIcons(report, prior)).toBe(false)
  expect(matchesHomeIcons({ ...report, icons: { ...report.icons, current: 'onyx-satin' } }, prior)).toBe(false)
  const aliases = new URL('../web/src/app-icons-retired.json', import.meta.url)
  const retired = existsSync(aliases) ? JSON.parse(readFileSync(aliases, 'utf8')) : {}
  for (const id of Object.keys(retired)) {
    expect(choices).not.toContain(id)
    expect(matchesHomeIcons({ ...report, icons: { ...report.icons, choices: [...choices, id] } }, 'fresh')).toBe(false)
  }
})
