// Secrets whose name stands behind them, and values of several words: hidden whole, and the same while the text is still
// being written. The sentences about a password stay.
import { expect, test } from 'vitest'
import { MaskedText, maskSecrets } from '../src/mask-secrets.ts'

const S = 'hunter29x'
const written = (text: string) => { let at = MaskedText.empty; for (const c of text) at = at.write(at.length, c).text; return at.shown }

test('a value that stands before its name is hidden: in fields, in markup, in words', () => {
  for (const text of [
    `{"value": "${S}", "name": "DB_PASSWORD"}`, `{"value":"${S}","type":"plain","key":"API_TOKEN"}`, `{\n  "value": "${S}",\n  "type": "plain",\n  "name": "DB_PASSWORD"\n}`,
    `- value: ${S}\n  name: DB_PASSWORD\n`, `value: ${S} and more\ntype: text\nname: DB_PASSWORD\n`, `<input value="${S}" name="password">`, `<input class="a" value="${S}" type="password" />`,
    `${S} is the password`, `use ${S} as the wifi password for now`, `\`${S}\` is my API key`, `**${S}** was the db password.`, `${S} (the admin password)`, `${S} # DB_PASSWORD`, `"${S}" -> DB_PASSWORD`,
    `echo ${S} | gh secret set API_TOKEN`, `"${S}" for the password`, `value = "${S}"\nname = "DB_PASSWORD"\n`, `{"val":"${S}","id":"password"}`,
  ]) for (const said of [text, `Before.\n${text}\nAfter.\n`]) {
    expect(maskSecrets(said), said).not.toContain(S)
    expect(maskSecrets(said), said).toMatch(/password|token|key|secret/i)
    expect(written(said), said).toBe(maskSecrets(said))
    expect(maskSecrets(maskSecrets(said)), said).toBe(maskSecrets(said))
  }
})

test('a value of several words is hidden to its last', () => {
  for (const [text, out] of [
    ['password: Blue Horse 77', 'password: [redacted]'], ['- **Wifi password:** green Kettle on fire', '- **Wifi password:** [redacted]'], ['Password: correct horse battery staple (the old one)', 'Password: [redacted] (the old one)'],
    ['Environment="DB_PASSWORD=foo bar\nbaz9qq"\nUser=me', 'Environment="DB_PASSWORD=[redacted]"\nUser=me'], [`docker run -e 'API_TOKEN=a1 b2 c3' shop`, `docker run -e 'API_TOKEN=[redacted]' shop`],
  ] as const) {
    expect(maskSecrets(text)).toBe(out)
    expect(written(text)).toBe(out)
  }
  expect(maskSecrets('Environment="DB_PASSWORD=foo bar')).toBe('Environment="DB_PASSWORD=[redacted]')
})

test('what only speaks of a secret stays', () => {
  for (const text of [
    '`token` is the password field', 'v2.14.3 is the token version', 'step12 is the password step', 'GPT5 is the key to it', '`api_key2` is the secret name', 'https://a.example/x1 is the password page',
    'build 9480fd04 (secrets, pages)', 'run `maskText` (hides secrets)', 'commit a1b2c3d4 is the key change', 'GPT-5.1 (API key)', 'Claude3 (API key)', 'gpt-4o # model key', 'claude-3-5-sonnet-20241022 (API key)', 'AUTH_V2 -> AUTH_TOKEN', 'rename apiKey2 -> password', 'step 12 for the password',
    '- content: hello world\n  name: password field\n', 'value = 5\nname = "password"\n', '{"value": "blue", "name": "colour"}', '{"default": 5, "name": "max_tokens"}', '<input value="blue" name="colour">',
  ]) { expect(maskSecrets(text)).toBe(text); expect(written(text)).toBe(text) }
  // The word right behind the name goes as it always did; what makes it a sentence is still read.
  expect(maskSecrets('password: must be at least 8 characters')).toBe('password: [redacted] be at least 8 characters')
  expect(maskSecrets('- password: hunter2x works now')).toBe('- password: [redacted] works now')
})

test('the name of a package is no name of a secret, where a version or its record stands behind it', () => {
  for (const text of [
    '{\n  "dependencies": {\n    "@acme/token-providers": "3.1190.0",\n    "path-key": "^4.0.0",\n    "@acme/secret-store": "npm:@acme/other@~1.2.3-beta.1"\n  }\n}\n',
    '{\n  "node_modules/@acme/token-providers": {\n    "version": "3.1190.0",\n    "resolved": "https://registry.example/a.tgz",\n    "license": "Apache-2.0",\n    "dependencies": {\n      "@acme/core": "^3.982.0"\n    }\n  },\n  "node_modules/a/node_modules/js-token": {\n    "resolved": "x/y",\n    "link": true\n  }\n}\n',
    "      '@acme/nested-clients': 3.997.48\n      '@acme/token-providers': 3.1190.0\n      other: 1.0.0\n",
  ]) { expect(maskSecrets(text)).toBe(text); expect(written(text)).toBe(text) }
  // A store of secrets writes paths as well, and a package's record may hold one.
  for (const text of [
    `{"prod/db/password": "${S}"}`, `{"@acme/password": "${S}"}`, `{"@acme/secret": {"version": 3, "value": "${S}"}}`, `{"@acme/password": {"name": "a", "value": "${S}"}}`,
    `{"node_modules/@acme/token-providers": {"version": "3.1190.0", "password": "${S}"}}`, `{"password": "^4.0.0${S}"}`, `'@acme/password': 1.2.3${S}\n`,
  ]) { expect(maskSecrets(text), text).not.toContain(S); expect(written(text), text).toBe(maskSecrets(text)) }
  expect(maskSecrets('password: 12.04.1987\n')).toBe('password: [redacted]\n')
})

test('PowerShell: a secret in a variable of the computer or in a secure string is hidden, one that is named by a variable is not', () => {
  for (const text of [
    `\${env:API_TOKEN} = '${S}'`, `\${env:API_TOKEN}=${S}`, `Set-Item -Path env:API_TOKEN -Value '${S}'`, `set-item 'env:\\API_TOKEN' ${S}`, `New-Item -Path Env:DB_PASSWORD -ItemType String -Value "${S} and more" -Force`,
    `ConvertTo-SecureString '${S}' -AsPlainText -Force`, `ConvertTo-SecureString -String "${S}" -AsPlainText`, `ConvertTo-SecureString -AsPlainText ${S} -Force`,
    `New-Object PSCredential('sam', (ConvertTo-SecureString '${S}' -AsPlainText -Force))`, `{"command":"ConvertTo-SecureString \\"${S}\\" -AsPlainText"}`,
    `'${S}' | ConvertTo-SecureString -AsPlainText -Force`, `$p = "${S}" | ConvertTo-SecureString -Force -AsPlainText`, `ConvertTo-SecureString -String:'${S}' -AsPlainText`, `ConvertTo-SecureString ("${S}") -AsPlainText`,
    `Set-Content -Path env:API_TOKEN -Value '${S}'`, `Set-Item -Value '${S}' -Path env:API_TOKEN`, `New-Item -Path env: -Name API_TOKEN -Value ${S}`,
    `Set-Item -Path env:API_TOKEN \`\n  -Value '${S}'\n`, `ConvertTo-SecureString \`\r\n  -String '${S}' \`\r\n  -AsPlainText\n`,
  ]) {
    expect(maskSecrets(text), text).not.toContain(S)
    expect(written(text), text).toBe(maskSecrets(text))
  }
  for (const text of [
    'ConvertTo-SecureString is what makes one', 'ConvertTo-SecureString $plain -AsPlainText -Force', 'ConvertTo-SecureString $env:DB_PASSWORD -AsPlainText', 'ConvertTo-SecureString $ENV:DB_PASSWORD -AsPlainText', "'plain' | ConvertTo-SecureString", "Set-Item -Value 'C:\\tools' -Path env:PATH", 'Run `Set-Item env:API_TOKEN`\nand go on',
    "Set-Item -Path env:PATH -Value 'C:\\tools'",
    'Set-Item -Path env:API_TOKEN -Value $mine', 'Set-Item env:API_TOKEN -Force', "${env:EDITOR} = 'code'", '${env:API_TOKEN} = $null',
  ]) expect(maskSecrets(text), text).toBe(text)
})
