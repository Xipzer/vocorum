// What failed has two forms and no third: the red pill that pops up (ErrorPill.tsx on a page, store.fail over a message box) and,
// for what stays until something is done about it, the red row (ErrorRow.tsx), which is the text chat's alone. On a page, in
// Settings and in a dialog it is always the pill, which FormError draws; what lasts there is grey words where it stands.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../web/src')
const all = fs.readdirSync(root, { recursive: true }) as string[]
const files = all.filter((f) => /\.tsx?$/.test(f))
const uses = (what: RegExp) => Object.fromEntries(files.map((f) => [f, [...fs.readFileSync(path.join(root, f), 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '').matchAll(what)].length] as const).filter(([, n]) => n))

// Each is part of a chat. One that is not does not get in here: it takes FormError.
const IN_CHAT = {
  'Chat.tsx': 'messages', 'SlashCommand.tsx': 'a command', 'Media.tsx': 'a poll', 'SecretAsk.tsx': 'an agent asks for a secret',
  'Composer.tsx': 'in the message box', 'SecretGuard.tsx': 'in the message box', 'MessageSelection.tsx': 'in place of the message box',
  'dock/DockPage.tsx': 'in the message box of a docked chat', 'ErrorRow.tsx': 'the part',
}

test('the red row is drawn in the text chat and nowhere else', () => {
  // By its part, under another name, or by its class.
  expect(Object.keys(uses(/<ErrorRow\b|\bErrorRow\s+as\b|["'`]error-row["'` $]/g)).sort()).toEqual(Object.keys(IN_CHAT).sort())
})

test('no other card gets a red edge', () => {
  expect(uses(/data-edge=[^\n>]*'failed'|data-edge="failed"|\bEDGE = .*'failed'/g)).toEqual({
    // The state of a card, beside waiting and done: a job, a message sent later, a routine, a request.
    'JobCard.tsx': 1, 'Panels.tsx': 3,
    // The row itself, across a message box: that one's edge is the cards' straight bar.
    'ErrorRow.tsx': 1,
  })
})

// The part, and what is no message of an error: a mark on what he fills in, a zone, a light.
const RED_EDGES = {
  'error-row.css: .message:is(.failed.needs, :has(.error-row:not(.strip))), .message .error-row:not(.strip)::before, .container.red, .message.needs:has(.container.red)': 'the row',
  'first/first.css: .code-field[data-bad] .code-place': 'the places of a code that was wrong',
  'settings.css: .settings-danger': 'what cannot be taken back, in Settings',
  "styles/03-user-panel.css: :root[data-recording='failed'] .recording-mark": 'the light of a recording that stopped',
  'styles/17-links-new-divider.css: .new-divider': 'the line over what is new',
  'styles/33-slash-commands.css: .slash-pill.missing': "a command's part that is not filled in",
}
test('nothing else is drawn with a red outline or a red side', () => {
  const red = /\b(?:border(?:-(?:left|right|top|bottom))?(?:-color)?|outline(?:-color)?)\s*:[^;]*var\(--danger\b|box-shadow\s*:[^;]*inset[^;]*var\(--danger\b/g
  const found = all.filter((f) => f.endsWith('.css')).flatMap((f) => [...fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => body!.match(red)).map(([, sel]) => `${f}: ${sel!.trim().replace(/\s+/g, ' ')}`))
  expect(found.sort()).toEqual(Object.keys(RED_EDGES).sort())
})
