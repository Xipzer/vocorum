// What a failure says to him (failure.ts): what was not done, and a reason only when it is one for him.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { appSaid, because, couldNotRead, failureText, reasonFor, saidAlone, UNSURE, UPDATE_CANCELLED } from '../web/src/failure.ts'
import { ApiError } from '../web/src/api.ts'
import { notDoneFor } from '../web/src/writes.ts'
import { loginError } from '../web/src/login.ts'

const refused = (status: number, message: string, reason?: string) => Object.assign(new Error(message), { status, reason })

test('a refusal the hub says in a sentence is kept, its own terms are not', () => {
  expect(failureText(refused(400, 'You can keep 500 bookmarks. Remove one to save another.'))).toBe('You can keep 500 bookmarks. Remove one to save another.')
  expect(because('The message was not pinned.', refused(404, 'Unknown message'))).toBe('The message was not pinned. It is no longer there.')
  expect(because('The thread was not archived.', refused(403, 'Missing permissions'))).toBe('The thread was not archived. You don’t have permission.')
})

test('a hub that broke and an engine say nothing of their own', () => {
  for (const e of [refused(500, 'Internal error'), new TypeError('undefined is not an object'), { odd: true }, undefined]) {
    expect(failureText(e)).toBe('That didn’t work.')
    expect(because('Model not changed.', e)).toBe('Model not changed.')
  }
  expect(failureText(new TypeError('Load failed'))).toBe('Couldn’t connect to the hub.')
  expect(reasonFor('Download failed')).toBeUndefined()
})

test('a hub that is away says so in the app too, and what it could not reach itself is named', () => {
  // The app answers 502 with these words (protocol.rs); the first screen reads them to say what to check (App.tsx).
  const away = refused(502, "Can't reach the hub. Check the connection and try again.")
  expect(failureText(away)).toMatch(/can't reach the hub/i)
  expect(because('The message was not pinned.', away)).toBe("The message was not pinned. Can't reach the hub.")
  expect(failureText(away, 'The role was not saved.')).toBe("The role was not saved. Can't reach the hub.")
  expect(failureText(refused(504, 'The machine did not answer in time'))).toBe('The machine did not answer in time')
  for (const raw of ['Bad gateway', 'connect ECONNREFUSED 127.0.0.1:41999', 'Could not check for updates: fetch failed']) expect(failureText(refused(502, raw))).toBe('That didn’t work.')
})

test('one never answered is not said to be undone: it may be done', () => {
  expect(because('The service did not start.', refused(0, UNSURE))).toBe(UNSURE)
  expect(failureText(refused(0, UNSURE), 'The role was not saved.')).toBe(UNSURE)
  expect((notDoneFor(new ApiError(0, UNSURE), 'The role was not saved.') as Error).message).toBe(UNSURE)
})

test('what could not be loaded gives a refusal as its reason, and not once more that the hub is away', () => {
  for (const away of [refused(502, "Can't reach the hub. Check the connection and try again."), refused(0, "Can't reach the hub."), new TypeError('Failed to fetch')]) expect(couldNotRead("Couldn't load your devices.", away)).toBe("Couldn't load your devices.")
  expect(couldNotRead("Couldn't load your devices.", refused(403, 'Missing permissions'))).toBe("Couldn't load your devices. You don’t have permission.")
})

test('a browser\'s own error says nothing of its own, whatever its name', () => {
  for (const name of ['QuotaExceededError', 'TransactionInactiveError', 'DataError', 'NotFoundError']) expect(failureText(new DOMException('The operation failed for an engine reason.', name)), name).toBe('That didn’t work.')
})

test('a change that may have been made is not said to be undone', () => {
  const unsure = 'The hub did not answer. The change may have been made: check before trying again.'
  expect(because('The reminder was not saved.', refused(0, unsure, 'called-off'))).toBe(unsure)
})

test('the app\'s own words stay, and a press he called off says nothing', () => {
  expect(failureText(refused(0, "Can't reach the hub."))).toBe("Can't reach the hub.")
  expect(failureText(new Error('The picture could not be read.'))).toBe('The picture could not be read.')
  expect(failureText('Not sent. Check the thread.')).toBe('Not sent. Check the thread.')
  expect(failureText(refused(0, '', 'called-off'))).toBe('')
  expect(because('Model not changed.', refused(0, '', 'called-off'))).toBe('')
})

// One place turns an error into his words. A screen that takes the message itself shows him a server's or an engine's.
test('no screen says an error\'s own message', () => {
  // These read the message to choose their words, or keep it as the note's title only.
  const reads = new Set(['failure.ts', 'login.ts', 'NativeLogin.tsx', 'Share.tsx', 'deferred-delete.ts', 'hubs/hubs.ts'])
  const web = path.resolve(import.meta.dirname, '../web/src')
  const found = fs.readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && !reads.has(file))
    .flatMap((file) => fs.readFileSync(path.join(web, file), 'utf8').split('\n').flatMap((line, i) => (/\.message : String\(\w+\)|as Error\)\.message|(setError|setFailed|onError)\((e|err|error)\.message\)|(error|why): (e|err|error)\.message\b|instanceof Error \? (e|err|error)\.message/.test(line) ? [`${file}:${i + 1}`] : [])))
  expect(found).toEqual([])
})

test('what the app itself answers is said when it is a sentence, never its machinery\'s words', () => {
  for (const own of ['Only attachments can be copied', 'Your hub changed. Check again.', "Couldn't check for updates. Connect to your hub and try again."]) expect(appSaid(own)).toBe(own)
  expect(appSaid('error sending request for url (https://hub.example/client/state)')).toBeUndefined()
  expect(appSaid('Unknown error while interacting with the clipboard: X11 error')).toBeUndefined()
  expect(appSaid('No such file or directory (os error 2)')).toBeUndefined()
  expect(appSaid(new Error('Only attachments can be copied'))).toBeUndefined()
})

test('why the app did not install an update is said as the app says it', () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '../apps/desktop/src-tauri/src/not_installed.rs'), 'utf8').split('#[cfg(test)]')[0]!
  const reasons = [...source.matchAll(/^(?:pub )?const \w+: &str = (.+);$/gm)].flatMap(([, words]) => [...words!.matchAll(/"([^"]+)"/g)].map(([, said]) => said!))
  expect(reasons).toHaveLength(8)
  for (const said of reasons) expect(appSaid(said)).toBe(said)
  // By the same words on both sides: one he cancelled himself is not said at all.
  expect(source).toContain(`pub const CANCELLED: &str = "${UPDATE_CANCELLED}";`)
  expect(failureText(UPDATE_CANCELLED, 'The update didn’t install.')).toBe('')
})

// It stands alone under the button, with no title above it.
test('a sign-in the hub refuses for its Tailscale account says what is wrong and what to do', () => {
  expect(loginError(new Error('Forbidden: this device is not on an allowed Tailscale account'))).toBe('Tailscale account not allowed. Sign in with your own, or ask the owner.')
  expect(loginError(new Error('Forbidden: this Tailscale account belongs to someone else'))).toBe('Another person’s Tailscale account. Sign in to Tailscale with your own.')
})

test('in a small pill one sentence alone has no full stop, several keep theirs', () => {
  expect(saidAlone('Not saved.')).toBe('Not saved')
  expect(saidAlone('photo.jpg was not uploaded.')).toBe('photo.jpg was not uploaded')
  expect(saidAlone('Not saved. The file is too large.')).toBe('Not saved. The file is too large.')
  for (const kept of ['Saved', 'Is it still there?', 'Still at it…', 'Still at it...']) expect(saidAlone(kept)).toBe(kept)
})
