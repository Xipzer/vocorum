// MENU-011 (U:MEN0026): a menu item that copies an id is Discord's Developer Mode item. Every menu
// takes it through idItems (web/src/developer.ts), so none lists it with Developer Mode off.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const src = new URL('../web/src/', import.meta.url)

test('every Copy ... ID menu item is listed only in Developer Mode', async () => {
  const loose: string[] = []
  for (const name of readdirSync(src)) {
    if (!/\.tsx?$/.test(name)) continue
    readFileSync(new URL(name, src), 'utf8').split('\n').forEach((line, i) => {
      if (/label:\s*W\.copy\w*Id\b/.test(line) && !/\bidItems\(\{\s*label:\s*W\.copy\w*Id\b/.test(line)) loose.push(`${name}:${i + 1}`)
    })
  }
  expect(loose).toEqual([])

  const store = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } })
  const { idItems, setDeveloperMode } = await import('../web/src/developer.ts')
  expect(idItems('copy')).toEqual([])
  setDeveloperMode(true)
  expect(idItems('copy')).toEqual(['copy'])
})
