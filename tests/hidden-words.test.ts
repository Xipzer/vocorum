// Passwords and keys in what people read: the same rule as in the logs, in the chat with a press that shows the value.
import { expect, test } from 'vitest'
import { coverFile, coverSecrets, displayText, DOTS, secretPlaces, uncovered } from '../src/hidden-words.ts'
import { maskSecrets, REDACTED } from '../src/mask-secrets.ts'
import { plainText } from '../src/sessions.ts'

const VALUE = 'hunter2x9', KEY = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
// How people and agents write one down; @ is the value.
const WAYS = ['password: @', '**Password:** @', '**Password:** `@`', '**Password**: **@**', '## Password\n@', '## Password\n\n@', '### Wi-Fi password\n`@`', 'Password\n---\n@', 'Password:\n```\n@\n```',
  '| Name | Password |\n|---|---|\n| Sam | @ |', '| Name | Password |\n|---|---|\n| Sam | `@` |', '- Login: sam\n- Password: @', '> password: @', 'DB_PASSWORD=@', '```\nexport DB_PASSWORD="@"\n```', 'mysql -u sam -p@ shop',
  'curl -u sam:@ https://example.com', 'postgres://sam:@@db.example.com/shop', '{"password": "@"}', '{\n  "user": "sam",\n  "password": "@"\n}']

test('the chat holds a value back wherever it is written, keeps every other word, and has the text whole again', () => {
  for (const way of WAYS) {
    const text = way.replace('@', () => VALUE).replace('@@', '@'), covered = coverSecrets(text)
    expect(covered.values, text).toEqual([VALUE])
    expect(covered.text, text).not.toContain(VALUE)
    expect(uncovered(covered.text, covered.values)).toBe(text)
    expect(displayText(text)).toBe(text.replace(VALUE, DOTS))
    expect(displayText(displayText(text)), text).toBe(displayText(text))
  }
})

test('the same words are searched once, and what was not used for long is let go', () => {
  const text = `password: ${VALUE}`, found = secretPlaces(text), filler = 'word '.repeat(20_000)
  for (let n = 0; n < 4; n++) secretPlaces(`${n} ${filler}`)
  expect(secretPlaces(text)).toBe(found)
  for (let n = 4; n < 8; n++) secretPlaces(`${n} ${filler}`)
  expect(secretPlaces(text)).toBe(found)
  for (let n = 8; n < 14; n++) secretPlaces(`${n} ${filler}`)
  expect(secretPlaces(text)).not.toBe(found)
  expect(secretPlaces(text)).toEqual(found)
})

test('what the logs hide the chat hides too, also with the same words around it again and again', () => {
  for (const text of [`password: ${VALUE}`, `a password: ab1.ab1.ab1, ab1.`, `x token=${KEY} x token=${KEY}`, `password: "x9 y"\npassword: "x9 y"`, `password: ${VALUE} and ${REDACTED} and password: ${VALUE}`]) {
    const words = maskSecrets(text).split(REDACTED), shown = displayText(text).split(DOTS)
    expect(shown.length, text).toBe(words.length - (text.split(REDACTED).length - 1))
    expect(displayText(text), text).not.toMatch(/hunter2|ghp_|x9 y/)
  }
})

test('several values have a number each; a number that is none stays dots', () => {
  const text = Array.from({ length: 600 }, (_, i) => `password: ${VALUE}${i}`).join('\n'), { text: shown, values } = coverSecrets(text)
  expect(values.length).toBe(600)
  expect(uncovered(shown, values)).toBe(text)
  expect(uncovered(shown, values.slice(0, 3)).split(VALUE).length).toBe(4)
})

test('the words over it that are drawn apart count: a card\'s title, a field\'s name', () => {
  expect(coverSecrets(VALUE, 'Password').values).toEqual([VALUE])
  expect(coverSecrets(VALUE, 'Password').text).not.toMatch(/Password|hunter/)
  expect(coverSecrets('At least 12 signs', 'Password')).toEqual({ text: 'At least 12 signs', values: [] })
  expect(coverSecrets('4829', 'PIN').values).toEqual(['4829'])
  expect(coverSecrets(VALUE, 'Name').values).toEqual([])
})

test('a spoiler is the cover of what is in it, and a reference to a saved secret is a name', () => {
  for (const text of [`password: ||${VALUE}||`, `||password: ${VALUE}||`, 'password: [secret: DB_PASSWORD]', 'The password is asked at the start.', '`key` is the row, "token" the word', '## Password\nIt is changed every month.']) expect(coverSecrets(text), text).toEqual({ text, values: [] })
})

test('a key over several lines is one press, a fence stays a fence', () => {
  const block = `-----BEGIN ${['PRIVATE', 'KEY'].join(' ')}-----\nabc\ndef\n-----END ${['PRIVATE', 'KEY'].join(' ')}-----`
  const { text, values } = coverSecrets(`Here:\n\`\`\`\n${block}\n\`\`\`\nDone`)
  expect(values).toEqual([block])
  expect(text).toMatch(/^Here:\n```\n•{6}[^\n]*\n```\nDone$/)
})

test('a line of a list and of an alert has dots', () => {
  expect(plainText(`**Wi-Fi password:** \`${VALUE}\` for Sam`)).toBe(`Wi-Fi password: ${DOTS} for Sam`)
  expect(plainText(`## Password\n${VALUE}`)).toBe(`Password ${DOTS}`)
})

test('a file is covered as the chat is; in a program only what is written out between quotes, or has a known key\'s form', () => {
  const held = (kind: string, text: string) => coverFile(kind, text).values
  expect(held('env', 'NAME=Sam\nDB_PASSWORD=hunter2-Kx91mQpz\nPORT=8080\n')).toEqual(['hunter2-Kx91mQpz'])
  expect(held('json', '{ "user": "sam", "password": "hunter2-Kx91mQpz" }')).toEqual(['hunter2-Kx91mQpz'])
  expect(held('tsx', `const KEY = 'voice:bubble'\nconst token = readSecret(paths.token)\nreturn <Row key={\`x${'$'}{row.id}\`} onKeyDown={(e) => { if (e.key === 'Enter') go(e) }} />\nconst secret = Buffer.from(target.auth, 'base64url')`)).toEqual([])
  expect(held('py', 'token = os.environ["APP_TOKEN"]\nAPI_KEY = "q9ZxT41mWc77kd"\n')).toEqual(['q9ZxT41mWc77kd'])
  expect(held('ts', `const client = login('sk-ant-api03-Q7mZx2Lp9VtR4wYc8NbD1fHs6KjE3gAu0001abcdEFGH')`)).toHaveLength(1)
})

test('what a terminal coloured keeps its colours: their numbers are no part of a value', () => {
  const at = (words: string) => `\x1b[33m${words}\x1b[39m`
  expect(coverSecrets(`password: ${at('hunter2-Kx91mQpz')} tokens: [ ${at('true')}, ${at('false')} ]`).values.join()).toContain('hunter2-Kx91mQpz')
  expect(coverSecrets(`password: ${at('hunter2-Kx91mQpz')}`).text.startsWith('password: \x1b[33m')).toBe(true)
  expect(coverSecrets(`hidden tokens: [ ${at('true')}, ${at('false')} ]`).values).toEqual([])
})

test('a sentence that says there is none is read whole, also in bold', () => {
  for (const same of ['**Keys, tokens, passwords: none.** Addresses: only the public one.', '**Password: none**', '- password: none.', 'Passwords: **none**. Next', '`password: unset`'])
    expect(displayText(same), same).toBe(same)
  for (const text of ['**Password: nonet**', '**Password: hunter2.**', 'password: none2']) expect(displayText(text), text).toContain(DOTS)
})

test('a list under a sentence that ends in "pass:" is no list of passwords', () => {
  for (const same of ['It lands when they pass:\n- **Thread names:** the line under a name', 'All tests pass:\n- docking, with a key on each side;\n- the rest', 'They pass:\n- **Spacing:** the room round a list'])
    expect(displayText(same), same).toBe(same)
  for (const text of ['The wifi pass:\n- hunter22', 'pass:\n- **hunter-two**', 'pass:\n- hunter_two,']) expect(displayText(text), text).toContain(DOTS)
})
