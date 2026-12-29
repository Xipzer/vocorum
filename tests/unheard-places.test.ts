// An agent nobody hears of (web/src/unheard.ts) is shown as that in every place that shows what an agent does. Each of them
// is named here, with how it says it. A place that comes later is not, and this says so: it is added, and with it the answer.
import fs from 'node:fs'
import { expect, test } from 'vitest'

const src = new URL('../web/src/', import.meta.url)
const read = (name: string) => fs.readFileSync(new URL(name, src), 'utf8')
const code = (name: string) => read(name).replace(/^import .*$/gm, '').replace(/^\s*(\/\/|\/?\*).*$/gm, '')

/** By file, one line for each time it asks shownState for the state to show. */
const SHOWS: Record<string, string[]> = {
  'AgentCards.tsx': ['an agent\'s page: its title is the pearl, under it when it was last heard of', 'whom it works with: the dot and the word'],
  'App.tsx': ['a thread\'s row: the mark and the name', 'the pop-up of linked sessions: the dot', 'a linked row: the mark and the name', 'a channel that is one conversation: the mark and the name'],
  'Chat.tsx': ['a thread\'s card in the chat: the dot, which says itself what it means', 'the line over the message box: a dot and the words, and which computer is out of reach'],
  'NeedCard.tsx': ['a card of what waits or failed: the dot'],
  'Overview.tsx': ['a row of what failed or ended: the dot', 'a row under "In the background": the dot, and no number of what goes on'],
  'Panels.tsx': ['linked sessions: the dot; the line in the pearl, under a heading of its own', 'the same: whether it stands under "In the background"', 'a card in Threads: the edge and the line, and no running time'],
  'Running.tsx': ['a run: the dot and the line, and no running time'],
  'Settings.tsx': ['a thread\'s facts: in words'],
  'Switcher.tsx': ['a chat to go to: the dot'],
  'ThreadCard.tsx': ['the card beside a row: the dot and the word, and when it was last heard of instead of a running time'],
  'Today.tsx': ['a line under "Working now": the dot and the words, and no running time', 'the heading over them'],
  'give-to-agent.tsx': ['"It was working": plain, in a sentence'],
  'vocorum-commands.tsx': ['/links: the dot and the word'],
}
/** The words alone, from doesNow: among others in a line under a name. */
const NAMES = ['AskAgent.tsx', 'give-to-agent.tsx']
const HOME = ['background.ts', 'state-words.ts', 'unheard.ts', 'Unheard.tsx']

const files = fs.readdirSync(src).filter((name) => /\.tsx?$/.test(name) && !HOME.includes(name))
const uses = (what: RegExp) => Object.fromEntries(files.map((name) => [name, code(name).match(what)?.length ?? 0] as const).filter(([, n]) => n))

test('every place that shows what an agent does is known, and says how it shows one nobody hears of', () => {
  expect(uses(/\bshownState\(/g)).toEqual(Object.fromEntries(Object.entries(SHOWS).map(([name, places]) => [name, places.length])))
  expect(Object.keys(uses(/\bdoesNow\(/g))).toEqual(NAMES)
})

test('no place has a word for a state without asking which one to show', () => {
  // A heading or a choice names one state itself (STATE_WORDS.waiting); the word for whatever an agent does goes by shownState.
  expect(Object.keys(uses(/\bSTATE_WORDS\[|\bstateWord\(/g)).filter((name) => !SHOWS[name])).toEqual([])
})

test('wherever a working agent has a sign, one nobody hears of has its own', () => {
  const sheets = [...fs.readdirSync(src).filter((n) => n.endsWith('.css')), ...fs.readdirSync(new URL('styles/', src)).map((n) => `styles/${n}`)].map(read).join('\n')
  const signs = new Set([...sheets.matchAll(/(?:\.st(?=\.busy\b)|\.[a-z-]+\[data-[a-z-]+=(?='busy'\]))/g)].map(([sign]) => sign))
  expect([...signs].sort()).toEqual(['.channel[data-thread-activity=', '.panel-thread[data-edge=', '.st', '.thread-peek-chip[data-state='])
  const own = read('unheard.css')
  for (const sign of ['.st.unheard', ".channel[data-thread-activity='unheard']", ".panel-thread[data-edge='unheard']"]) expect(own, sign).toContain(sign)
  // The chip of the card beside a row has its dot from the words (Said, dot).
  expect(own).toContain('.pearl-words[data-dot]::before')
})
