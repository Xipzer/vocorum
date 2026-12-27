// The error with the red bar (web/src/ErrorNote.tsx) is the text chat's alone. On a page, in Settings and in a dialog an
// error is the red pill (ErrorPill.tsx), which FormError draws; what lasts is grey words where it stands.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../web/src')
const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
const uses = (what: RegExp) => Object.fromEntries(files.map((f) => [f, [...fs.readFileSync(path.join(root, f), 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '').matchAll(what)].length] as const).filter(([, n]) => n))

// Each is part of a chat. One that is not does not get in here: it takes FormError.
const IN_CHAT = {
  'Chat.tsx': 'messages', 'SlashCommand.tsx': 'a command', 'Media.tsx': 'a poll', 'SecretAsk.tsx': 'an agent asks for a secret',
  'Composer.tsx': 'over the message box', 'SecretGuard.tsx': 'over the message box', 'MessageSelection.tsx': 'in place of the message box',
  'dock/DockPage.tsx': 'over the message box of a docked chat', 'App.tsx': 'messages that were not deleted', 'ErrorNote.tsx': 'the part',
}

test('the red bar is drawn in the text chat and nowhere else', () => {
  // By its part, under another name, or by its class.
  expect(Object.keys(uses(/<ErrorNote\b|\bErrorNote\s+as\b|["'`]error-note["'` $]/g)).sort()).toEqual(Object.keys(IN_CHAT).sort())
})

test('no other card gets a red edge', () => {
  expect(uses(/data-edge=[^\n>]*'failed'|data-edge="failed"|\bEDGE = .*'failed'/g)).toEqual({
    'ErrorNote.tsx': 1,
    // The chat: a job's card, and what is said over the message box.
    'JobCard.tsx': 1, 'notices.tsx': 1,
    // The state of a card in a list of them, beside waiting and due: a message sent later, a routine, a request.
    'Panels.tsx': 3,
  })
})
