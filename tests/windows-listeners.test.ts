// Windows' netstat answers in the language of that Windows: who listens is not known by its word for it.
import { expect, test } from 'vitest'
import { listenersIn } from '../src/platform.ts'

const SAID = (title: string, listens: string, open: string) => `\r
${title}\r
\r
  Proto  X                      X                      X               PID\r
  TCP    0.0.0.0:135            0.0.0.0:0              ${listens}       1044\r
  TCP    127.0.0.1:47100        0.0.0.0:0              ${listens}       7312\r
  TCP    127.0.0.1:47100        127.0.0.1:50210        ${open}     7312\r
  TCP    [::1]:47100            [::]:0                 ${listens}       7312\r
  TCP    [::1]:50211            [::1]:47100            ${open}     900\r
`

for (const [language, title, listens, open] of [
  ['English', 'Active Connections', 'LISTENING', 'ESTABLISHED'], ['German', 'Aktive Verbindungen', 'ABHÖREN', 'HERGESTELLT'], ['a code page it is not read in', '\ufffd\ufffd', 'ABH\ufffdREN', 'HERGESTELLT'],
] as const) test(`who listens, on a Windows in ${language}`, () => {
  expect(listenersIn(SAID(title, listens, open))).toEqual([{ at: '0.0.0.0:135', pid: 1044 }, { at: '127.0.0.1:47100', pid: 7312 }, { at: '[::1]:47100', pid: 7312 }])
})
