// names-by-sound.ts: names that a recogniser wrote as they sound are spelled as this hub spells them. The sentences are what
// Talk's own hearing made of made-up names, spoken by Kokoro in seven voices.

import { expect, test } from 'vitest'
import { namesBySound, spellNames, spellNamesInTurns, usually } from '../src/names-by-sound.ts'

const names = namesBySound(['Vendral Billing Manager', 'Tidemark', 'kelp-router', 'Quarrystone', 'copperjay', 'perrin-docs', 'Fennick', 'Moxley Tax Helper', 'Joaquin', 'Leandro', 'Basalt', 'Heronmini', 'Qwen', 'Kimaki', 'OpenCode', 'Tailscale', 'Night Watch', 'Tern', 'Backend'])
const right = (text: string) => spellNames(text, names)

test('a name written as it sounds is spelled as it is here, and the words around it stay', () => {
  for (const [heard, meant] of [
    ['Ask Vendril billing manager whether the pictures are ready', 'Ask Vendral Billing Manager whether the pictures are ready'],
    ['Is the Vendril channel still open?', 'Is the Vendral channel still open?'],
    ['Push the last change to tide mark, and run the tests again.', 'Push the last change to Tidemark, and run the tests again.'],
    ['Can you look at the kelp router channel', 'Can you look at the kelp-router channel'],
    ['I think Quara Stone is slower since yesterday', 'I think Quarrystone is slower since yesterday'],
    ['Push the last change to copper J and run the tests', 'Push the last change to copperjay and run the tests'],
    ["What are Fennec's tests doing", "What are Fennick's tests doing"],
    ['Tell Marksley tax help her to stop', 'Tell Moxley Tax Helper to stop'],
    ['Send a message to Jo Quinn and to Lendrow', 'Send a message to Joaquin and to Leandro'],
    ['Copy the folder from Bazalt to Heron Mini', 'Copy the folder from Basalt to Heronmini'],
    ['Is there a new version of QN out, or of Kamaki', 'Is there a new version of Qwen out, or of Kimaki'],
    ['Use open code over tail scale', 'Use OpenCode over Tailscale'],
  ] as const) expect(right(heard)).toBe(meant)
})

test('ordinary words stay, also where a name sounds the same; so does what is no speech', () => {
  for (const text of [
    'It is your turn, please turn the light on tonight, and watch the back end of it',
    'I can take half an hour, and then I open the code',
    'My colour is the colour of the rock, and Matthew and Paris said so',
    'See `kamaki` in /srv/fennec/kamaki.ts, https://example.com/fennec [Fennec 2] <#123>',
    '',
  ]) expect(right(text)).toBe(text)
  expect(spellNames('Ask Kamaki', namesBySound([]))).toBe('Ask Kamaki')
})

test('a version is not made up; short names, plain names and other forms of a word are not looked for', () => {
  const more = namesBySound(['Tamsin4', 'Tamsin4.2 (local)', 'fx', 'Max', 'Mini', 'Onboarding', 'project-34-quarn', 'Store', 'Remediate', 'open-source-prep', 'Vendral Coordinator', 'Vendral'])
  for (const [heard, meant] of [
    ['Is there a new Tamzin out? I like Tamzin4, and Tamzin 4.2.', 'Is there a new Tamsin out? I like Tamsin4, and Tamsin 4.2.'],
    ['Ask project 34 kwarn, not project kwarn', 'Ask project-34-quarn, not project quarn'],
    ['Run the open source prep on it', 'Run the open-source-prep on it'],
    ['Ask the Vendril coordinator, and the coordinator of Vendral', 'Ask the Vendral Coordinator, and the coordinator of Vendral'],
  ] as const) expect(spellNames(heard, more)).toBe(meant)
  for (const text of ['It is a matter of UX on my X and on Mac OS', 'It takes 10 min at most', 'Onboard him, etcetera, and it was remediated for 402,000', 'The Vendral coordinator said so']) expect(spellNames(text, more)).toBe(text)
})

test('another language than English is left as it is', () => {
  const more = namesBySound(['Mirelle', 'Ximena', 'Whisper', 'Quarrystone', 'Vendral'])
  for (const text of [
    '¿Puedes mirar el canal y decirme qué queda pendiente de la semana pasada?',
    'Dile que pare y que me espere hasta mañana por la tarde.',
    'Peux-tu regarder dans le salon et me dire ce qui reste à faire avant vendredi ?',
    'Kannst du bitte im Kanal nachsehen, ob die letzten Änderungen schon getestet sind?',
  ]) expect(spellNames(text, more)).toBe(text)
})

test('a long text is worked at in turns, and one without spaces does not hold the hub', async () => {
  const more = namesBySound(Array.from({ length: 200 }, (_, i) => `${'bdfgklmnprstvz'[i % 14]}${'aeiou'[i % 5]}rrel${'aeiou'[(i >> 2) % 5]}n${'dkt'[i % 3]} Quorv${i}ex`))
  const said = 'Ask the agent whether it has read what we wrote on Monday, '.repeat(400) + 'and open the quarrystone.'
  let turns = 0
  const beat = setInterval(() => turns++, 1)
  const at = performance.now()
  expect(await spellNamesInTurns(said, more)).toBe(spellNames(said, more))
  const took = performance.now() - at
  clearInterval(beat)
  expect(turns).toBeGreaterThan(took / 200)
  for (const text of ['a'.repeat(100_000), '['.repeat(100_000), 'ab-'.repeat(33_000), '<'.repeat(100_000), '`a'.repeat(50_000), '[a]a'.repeat(25_000)]) {
    const began = performance.now()
    expect(spellNames(text, more)).toBe(text)
    expect(performance.now() - began).toBeLessThan(2000)
  }
})

test('the list of ordinary words', () => {
  expect(['the', 'zoom', 'pictures', 'ponies', "don't", '42', 'matthew', 'fennec', 'zzzz'].map(usually)).toEqual(['word', 'word', 'word', 'word', 'word', 'word', 'name', null, null])
})
