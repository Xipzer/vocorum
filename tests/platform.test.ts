// Host-side differences between Linux, macOS and Windows that can be checked anywhere.

import { expect, test } from 'vitest'
import { DiscordVoiceServer } from '../vendor/discord-digital-twin/src/voice.ts'
import { hubPaths } from '../src/config.ts'
import { agentLauncher, cmdPath, deleter, launcher, nodeSupported, tool } from '../src/platform.ts'

test('Node 22.16 or newer (node:sqlite with statement.columns)', () => {
  expect(nodeSupported('22.14.0')).toBe(false)
  expect(nodeSupported('22.16.0')).toBe(true)
  expect(nodeSupported('23.1.0')).toBe(true)
  expect(nodeSupported('24.22.2')).toBe(true)
  expect(nodeSupported('20.19.0')).toBe(false)
})

test('tools resolve to a path on PATH, or to their name', () => {
  expect(tool('openssl')).toMatch(/openssl/)
  expect(tool('tailscale')).toMatch(/tailscale/i)
})

test('Windows reads what starts the hub and its agent also where the person is called Zoë', () => {
  const home = 'C:\\Users\\Zoë Łuk'
  const files = [
    launcher(hubPaths(`${home}\\.vocorum`), `${home}\\vocorum`),
    deleter([`${home}\\vocorum`], [4, 8]),
    agentLauncher({ command: ['node.exe', `${home}\\cli.js`], cwd: `${home}\\vocorum`, description: 'Kimaki', env: { PATH: `${home}\\bin` }, envFile: `${home}\\desk.env`, log: `${home}\\kimaki.log` }),
  ]
  for (const file of files) {
    const text = file.subarray(2).toString('utf16le')
    // UTF-16 with its mark, the only one of the two wscript takes for more than its old code page.
    expect([...file.subarray(0, 2)]).toEqual([0xff, 0xfe])
    expect(text).toContain(`"${home}\\vocorum"`)
  }
  // The agent's own file is UTF-8.
  expect(files[2]!.toString('utf16le')).toContain('file.Charset = "utf-8"')
  const env = { USERPROFILE: home, LOCALAPPDATA: `${home}\\AppData\\Local` }
  expect(cmdPath(`${home}\\vocorum\\bin\\vocorum.js`, env)).toBe('%USERPROFILE%\\vocorum\\bin\\vocorum.js')
  expect(cmdPath(`${home}\\AppData\\Local\\vocorum-node\\node.exe`, env)).toBe('%LOCALAPPDATA%\\vocorum-node\\node.exe')
  expect(cmdPath(`${home}by\\node.exe`, env)).toBe(`${home}by\\node.exe`)
})

test('bots join voice with the openssl the hub found, not only with one on the PATH', async () => {
  const voice = new DiscordVoiceServer('/nowhere/openssl')
  await expect(voice.start()).rejects.toThrow('/nowhere/openssl')
  await voice.stop()
})
