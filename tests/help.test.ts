// The topics of Help are one list (src/help/topics.ts), and the page, docs/help.md and an agent's answer say what it says.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { helpAddress, helpLink } from '../src/help/link.ts'
import { helpDoc, howTo } from '../src/help/say.ts'
import { forDevice, GROUPS, plainly, searchTopics, stepsOf, TOPICS, type Per } from '../src/help/topics.ts'

// The pictures and the ways are the page's own modules: what those ask of a page as they load, and no more.
const any: unknown = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? () => [][Symbol.iterator]() : key === 'length' ? 0 : any), apply: () => any, construct: () => any as object, set: () => true, deleteProperty: () => true })
for (const name of ['window', 'document', 'location', 'history', 'matchMedia', 'addEventListener', 'MutationObserver', 'ResizeObserver', 'HTMLElement', 'screen', 'visualViewport', 'indexedDB', 'caches']) vi.stubGlobal(name, any)
for (const name of ['localStorage', 'sessionStorage']) vi.stubGlobal(name, { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null })
// By name, so that the whole app is not type-checked once more with the tests.
const page = (name: string) => import(/* @vite-ignore */ `../web/src/help/${name}`)
const { SCENES } = await page('scenes.tsx') as { SCENES: Record<string, { beats: Per<Array<{ step: number }>> }> }, { NO_WALK, WALKS } = await page('walks.ts') as Record<'NO_WALK' | 'WALKS', Record<string, unknown>>
const icons = fs.readFileSync(path.join(import.meta.dirname, '../web/src/icons.tsx'), 'utf8')

const both = ['computer', 'touch'] as const
const beats = (id: string, d: (typeof both)[number]) => forDevice(SCENES[id]!.beats, d)
const all = (what: (t: (typeof TOPICS)[number]) => unknown) => TOPICS.filter((t) => what(t)).map((t) => t.id)

test('every topic is short: a title, one sentence, at most three steps, no text over 16 words', () => {
  const long = (s: string) => plainly(s).split(/\s+/).length > 16
  expect(all((t) => [t.title, t.says, t.needs ?? '', ...both.flatMap((d) => stepsOf(t, d))].some(long))).toEqual([])
  expect(all((t) => both.some((d) => !stepsOf(t, d).length || stepsOf(t, d).length > 3))).toEqual([])
  expect(new Set([...TOPICS, ...GROUPS].map((t) => t.id)).size).toBe(TOPICS.length + GROUPS.length)
  expect(all((t) => !new RegExp(`^  '?${t.icon}'?: `, 'm').test(icons))).toEqual([])
})

test('every topic has a picture, whose steps are the topic’s, and a way on the screen or the reason why not', () => {
  expect(all((t) => !SCENES[t.id])).toEqual([])
  expect(all((t) => both.some((d) => beats(t.id, d).some((b) => b.step >= stepsOf(t, d).length)))).toEqual([])
  expect(all((t) => Boolean(WALKS[t.id]) === Boolean(NO_WALK[t.id]))).toEqual([])
  for (const id of [...Object.keys(SCENES), ...Object.keys(NO_WALK)]) expect(TOPICS.some((t) => t.id === id), id).toBe(true)
})

test('docs/help.md is what the topics say (after a change: node scripts/help-doc.ts)', () => {
  expect(fs.readFileSync(path.join(import.meta.dirname, '../docs/help.md'), 'utf8')).toBe(helpDoc())
})

test('a question in his own words finds its topic, and what an agent answers with leads there', () => {
  const first = (words: string) => searchTopics(words)[0]?.id
  expect([first('stop'), first('lost phone'), first('theme'), first('send later tomorrow'), first('side question')]).toEqual(['stop', 'lost-phone', 'look', 'schedule', 'fork'])
  expect(searchTopics('how can I see how slow my computer is right now')).toEqual([])
  expect(searchTopics('how can I see how slow my computer is right now', undefined, true)[0]!.id).toBe('load')
  const said = howTo('how do I stop it', 'http://localhost:17100'), link = helpAddress('http://localhost:17100', 'stop')
  expect(said).toContain(`[Stop it](${link})`)
  expect(said).toContain('**Stop the Run**')
  expect(helpLink(link)).toBe('#/x/help/stop')
  expect(howTo('bananas', '')).toContain('no topic for “bananas”')
})

test('only the address of a topic is one, from whatever address of the hub', () => {
  expect(helpLink('https://hub.example/#/x/help')).toBe('#/x/help')
  expect(helpLink('https://hub.example:8443/#/x/help/add-phone')).toBe('#/x/help/add-phone')
  for (const other of ['https://hub.example/x/help/stop', 'https://hub.example/#/x/terminal', 'javascript:alert(1)//x/#/x/help/stop', 'https://hub.example/#/x/help/stop?x=1', 'https://hub.example/a/#/x/help/stop']) expect(helpLink(other), other).toBe(null)
})
