// What a failure says to him (failure.ts): what was not done, and a reason only when it is one for him.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { because, failureText, reasonFor } from '../web/src/failure.ts'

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
  const reads = new Set(['failure.ts', 'login.ts', 'NativeLogin.tsx', 'Share.tsx'])
  const web = path.resolve(import.meta.dirname, '../web/src')
  const found = fs.readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && !reads.has(file))
    .flatMap((file) => fs.readFileSync(path.join(web, file), 'utf8').split('\n').flatMap((line, i) => (/\.message : String\(\w+\)|as Error\)\.message|(setError|setFailed|onError)\((e|err|error)\.message\)/.test(line) ? [`${file}:${i + 1}`] : [])))
  expect(found).toEqual([])
})
