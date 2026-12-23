// [secret: NAME] stands for a saved secret: it is never masked, whole or in part, and a value beside it always is.
import { expect, test } from 'vitest'
import { MaskedText, maskSecrets } from '../src/mask-secrets.ts'
import { pageSecrets } from '../src/page-secrets.ts'
import { displayText } from '../src/secret-patterns.ts'
import { secretSpans } from '../src/vault.ts'

const board = (text: string) => maskSecrets(`## Now\n${text}\n`).slice(7, -1)
const names = ['PAYMENTS_TOKEN', 'A', 'DB_PASSWORD', 'GITHUB_TOKEN_2', 'MNEMONIC', 'SEED', `K${'_LONG'.repeat(12)}`]
// N is a name of a variable, @ the reference.
const spots = ['@', 'N=@', 'N = @', 'export N=@', 'N="@"', "N='@'", 'N=@ # for the shop', 'N=\n@', 'use @ please', '(@)', '**@**', '`@`', '> N=@', '- N=@', 'N: @', 'password: @', '"token": "@"', '{"password":"@","name":"x"}', "const apiKey = '@'", 'const token = opts.token || "@"', '--password @', '--token=@', 'curl -H "Authorization: Bearer @" x', "curl -H 'X-Api-Key: @' x", 'curl -u me:@ x',
  '**Password:** `@`', '| password | @ |', '| name | password |\n|---|---|\n| me | @ |', '### Password\n@', 'Password:\n```\n@\n```', 'password is @', 'password == "@"', 'password → @', '<password>@</password>', '<input type="password" value="@">', 'Seed phrase: @', 'postgres://me:@@db/x', 'N=@@', 'N=@ N=@', 'N=@,N=@', 'A=@\nB_TOKEN=@\nC_KEY=@', '@=x', 'token/**/ = "@"', 'mysql -p@ x', 'echo @ | docker login --password-stdin']

test('a reference shows whole in the chat, in search and on a board, wherever it stands and whatever its name', () => {
  const broken: string[] = []
  for (const name of names) for (const spot of spots) {
    const text = spot.replaceAll('N', name).replaceAll('@@db', '@\uffffdb').replaceAll('@', () => `[secret: ${name}]`).replaceAll('\uffff', '@')
    if (displayText(text) !== text) broken.push(`chat: ${displayText(text)}`)
    // A long name, or a remark behind a phrase's name, may cost other words of the line on a board, never the reference.
    const shown = board(text), rest = name.length > 40 || spot.includes('#')
    if (rest ? shown.split(`[secret: ${name}]`).length !== text.split(`[secret: ${name}]`).length : shown !== text) broken.push(`board: ${shown}`)
    // The hub asks for the name in place of the value, so it does not hold the message back for it.
    if (secretSpans(text).length) broken.push(`held back: ${text}`)
  }
  expect(broken).toEqual([])
  expect(displayText('PAYMENTS_TOKEN=[secret: PAYMENTS_TOKEN]')).toBe('PAYMENTS_TOKEN=[secret: PAYMENTS_TOKEN]')
  expect(displayText('PAYMENTS_TOKEN=[secret: PAYMENTS…')).toBe('PAYMENTS_TOKEN=[secret: PAYMENTS…')
  expect(pageSecrets('<script>const apiKey = "[secret: API_KEY]", h = { Authorization: "Bearer [secret: API_KEY]" }</script><p>Password: [secret: DB_PASSWORD]</p>')).toEqual([])
})

test('a value beside a reference goes, before it, behind it, against it and on the next line', () => {
  const value = 'hunter2hunter2', shape = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_'), at = '[secret: SHOP_TOKEN]'
  for (const text of [`SHOP_TOKEN=${at}${value}`, `SHOP_TOKEN=${value}${at}`, `SHOP_TOKEN=${at}\nDB_PASSWORD=${value}`, `DB_PASSWORD=${value}\nSHOP_TOKEN=${at}`, `${at} ${shape}`, `${shape}${at}`, `SHOP_TOKEN=${at}${shape}${at}`]) for (const [where, shown] of [['chat', displayText(text)], ['board', board(text)]]) {
    expect(shown, `${where}: ${text}`).not.toMatch(/hunter|ghp_/)
    expect(shown!.split(at).length, `${where}: ${shown}`).toBe(text.split(at).length)
    expect(secretSpans(text).length, text).toBeGreaterThan(0)
  }
  // What only looks like one: small letters, a sentence, a key pasted as the name.
  for (const name of [value, `two ${value}`, ['AKIA', 'ABCDEFGHIJKLMNOP'].join('')]) expect(board(`password: "[secret: ${name}]"`) + displayText(`SHOP_TOKEN=[secret:${name}]`), name).not.toMatch(/hunter2hunter2.*hunter2hunter2|AKIA[A-P]/)
  const one = ['JBSWY3DP', 'EHPK3PXP'].join('')
  for (const text of [`SEED=[secret: ${one}]`, `OTP_SECRET=[secret: ${one}`]) { expect(board(text), text).not.toContain(one); expect(secretSpans(text).length, text).toBeGreaterThan(0) }
  // On a board also where nothing but the reference names it, in a header, and in a key's block.
  expect(board(`use ${at}${value} now`)).toBe(`use ${at}[redacted] now`)
  const edge = (word: string) => `-----${word} ${['PRIVATE', 'KEY'].join(' ')}-----`
  expect(board(`Authorization: Bearer ${value}${at}`)).toBe(`Authorization: Bearer [redacted]${at}`)
  expect(board(`${edge('BEGIN')}\n${value}\n${at}\n${edge('END')}`)).toBe(`[redacted]${at}[redacted]`)
  // Signs of a picture font in the text are left as they are.
  const icons = '\ue000\ue001 '.repeat(3) + '\ue002'.repeat(12)
  expect(displayText(`${icons} SHOP_TOKEN=${at} ${icons}`)).toBe(`${icons} SHOP_TOKEN=${at} ${icons}`)
})

test('a text that grows shows at each step what the whole shows', () => {
  const text = 'Set it:\nSHOP_TOKEN=[secret: SHOP_TOKEN]\npassword: [secret: DB_PASSWORD] and DB_PASSWORD=hunter2hunter2\nDone.'
  let grown = MaskedText.empty
  for (const c of text) { grown = grown.write(grown.length, c).text; expect(grown.shown).toBe(maskSecrets(text.slice(0, grown.length))); expect(grown.shown).not.toContain('hunter2') }
  expect(grown.shown).toBe(text.replace('hunter2hunter2', '[redacted]'))
})
