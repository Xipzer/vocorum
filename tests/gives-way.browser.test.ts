// What opens or grows in a chat gives way at its foot to what stands below it, and is cut there. A script finds the two
// together at any moment; what he sees of them is painted by the browser, and that can be of two moments: what is drawn by
// the page (a clip-path) stands still while the page is busy, what is moved goes on. So this looks at the frames.
import type { Message } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { neverOver } from './painted-frames.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const MILL = [{ title: 'The mill on the hill', description: Array.from({ length: 11 }, (_, i) => `Its sail ${i} is white as salt.`).join('\n') }]
const marks = (n: number) => Array.from({ length: n }, (_, i) => `Mark ${i + 1}: the lead touched sand at ${i + 3} fathoms.`)
type Case = { says: string[]; words: string; stands?: string; press?: string; turns?: (told: Message, on: boolean, p: Page) => Promise<unknown> }
const CASES: Record<string, Case> = {
  'a long block of code': { says: [`\`\`\`txt\n${marks(46).join('\n')}\n\`\`\``], words: 'pre', stands: '.codeblock-fold', press: '.codeblock-fold' },
  'a message of another agent': { says: [['-# » **Harbour office:** The soundings are in.', ...marks(14).map((one) => `-# ${one}`)].join('\n')], words: '.relay-text', press: '.relay-toggle' },
  'its long words that call him': { says: ['@me'], words: '.agent-words-text', stands: '.agent-words-fold', press: '.agent-words-fold' },
  'an agent\'s steps': { says: Array.from({ length: 16 }, (_, i) => `-# ┣ shell _Sound the harbour at mark ${i}_`), words: '.steps-list', press: 'button.steps' },
  'the preview of a link, which comes late': { says: ['The mill stands on the hill.'], words: '.embed-card', turns: (told, on) => told.edit({ embeds: on ? MILL : [] }) },
  'a preview, and a reaction while it is on its way': {
    says: ['The mill stands on the hill.'], words: '.embed-card', stands: '.reactions',
    turns: async (told, on, p) => {
      if (!on) { await told.reactions.cache.first()?.users.remove(f.demo.bot.user!.id); await p.waitForTimeout(600) }
      await told.edit({ embeds: on ? MILL : [] })
      if (on) { await p.locator('.embed-card').waitFor({ state: 'attached' }); await told.react('👍') }
    },
  },
}
for (const [what, { says, words, stands, press, turns }] of Object.entries(CASES)) test.skipIf(!behaviour)(`${what}: never painted over what stands below it`, async () => {
  const thread = await f.demo.kimaki.threads.create({ name: 'Sound the harbour' })
  for (let i = 0; i < 24; i++) await thread.send(`Line ${i}, said before.`)
  let told!: Message
  for (const one of says) told = await thread.send(one === '@me' ? `-# » **CLI:** <@${f.hub.options.config.ownerUserId}> The tide tables are drawn.\n${marks(14).map((one) => `\n${one}`).join('')}\n-# from demo · thread ${f.demo.thread.id}` : one)
  for (let i = 0; i < 24; i++) await thread.send(`Line ${i}, said after.`)
  const p = await f.page({ width: 393, height: 852 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${thread.id}`)
    await p.locator('.chat-history .message').last().waitFor({ state: 'attached' })
    await p.waitForTimeout(700)
    const row = `.message${press ? `:has(${press})` : `#m-${told.id}`}`
    const deep = (of: string) => `${of}, ${of} *`
    await p.addStyleTag({ content: `
      ${deep(`${row} ${words}`)} { color: #f00 !important; ${turns ? 'background: #f00 !important; border-color: #f00 !important' : ''} }
      ${stands ? `${deep(`${row} ${stands}`)},` : ''} ${deep(`${row} ~ .message`)} { color: #0f0 !important }` })
    // With what he presses in the middle of the view, there is room above and below.
    const middle = async () => {
      await p.evaluate(([row, press]) => {
        const at = document.querySelector(`${row} ${press ?? ''}`)!, pane = at.closest('.chat-history')!
        pane.scrollTop += at.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 2
      }, [row, press] as const)
      await p.waitForTimeout(400)
    }
    await neverOver(p, (await p.locator('.chat-history').boundingBox())!, (on) => (press ? p.locator(`${row} ${press}`).evaluate((el) => (el as HTMLElement).click()) : turns!(told, on, p)), { before: middle, there: !press })
  } finally { await p.context().close() }
}, 120_000)
