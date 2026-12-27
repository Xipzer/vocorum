// What comes along from the Terminal a person's Kimaki was started in (src/discord/terminal-keys.ts).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { keyNames, keysIn, terminalKeys, withKeys } from '../src/discord/terminal-keys.ts'
import { readEnv } from '../src/platform.ts'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keys-'))
let child: ChildProcess | undefined
afterEach(() => { child?.kill(); vi.unstubAllEnvs() })

test.skipIf(process.platform === 'win32')('keys the shell sets and the running agent has come along, and nothing of one Terminal', async () => {
  fs.writeFileSync(path.join(home, '.bashrc'), 'echo "Good morning"\nexport GARDEN_TOKEN="a b;$(echo c)" SHED_URL=http://127.0.0.1:9 CHANGED_KEY=new EDITOR=nano ODD_KEY="it\'s \\$5" LONG_KEY="$(printf \'one\\ntwo\')" KIMAKI_LOCK_PORT=1\n')
  fs.writeFileSync(path.join(home, '.bash_profile'), '. ~/.bashrc\n')
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_STATE_HOME', path.join(home, 'state'))
  vi.stubEnv('SHELL', execFileSync('sh', ['-c', 'command -v bash']).toString().trim())
  child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env: { PATH: '/usr/bin', GARDEN_TOKEN: 'a b;c', SHED_URL: 'http://127.0.0.1:9', CHANGED_KEY: 'old', EDITOR: 'nano', ODD_KEY: "it's $5", LONG_KEY: 'one\ntwo', KIMAKI_LOCK_PORT: '1', OPENAI_API_KEY: 'typed-here', TYPED_KEY: 'x', SSH_AUTH_SOCK: '/x' } })
  await new Promise((resolve) => child!.once('spawn', resolve))
  const leftOut: string[] = []
  // The name of the program is there a moment before its environment.
  const keys = await vi.waitFor(async () => { const all = await terminalKeys(child!.pid!, (name) => leftOut.push(name)); expect(all).not.toEqual({}); return all })
  expect(keys).toEqual({ OPENAI_API_KEY: 'typed-here', GARDEN_TOKEN: 'a b;c', SHED_URL: 'http://127.0.0.1:9', EDITOR: 'nano', ODD_KEY: "it's $5" })
  expect(new Set(leftOut)).toEqual(new Set(['LONG_KEY']))
  expect(keyNames(keys)).toEqual(['GARDEN_TOKEN', 'ODD_KEY', 'OPENAI_API_KEY', 'SHED_URL'])

  // The shell, the hub and a second run read the same out of the file.
  const file = path.join(home, 'one.env')
  fs.writeFileSync(file, withKeys('\nKIMAKI_LOCK_PORT=2\nSHED_URL=own\n', keys))
  expect(execFileSync('sh', ['-c', `set -a; . "${file}"; printf %s "$GARDEN_TOKEN|$SHED_URL|$ODD_KEY"`]).toString()).toBe("a b;c|own|it's $5")
  expect(readEnv(file)).toMatchObject({ KIMAKI_LOCK_PORT: '2', GARDEN_TOKEN: 'a b;c', SHED_URL: 'own', ODD_KEY: "it's $5" })
  const once = fs.readFileSync(file, 'utf8')
  expect(withKeys(once, keysIn(once))).toBe(once)
  expect(withKeys(once, {})).toBe('\nKIMAKI_LOCK_PORT=2\nSHED_URL=own\n')
})
