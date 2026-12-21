// Who a tailnet device belongs to, when Tailscale does not answer for a moment (it restarts, the
// computer is busy): that says nothing about the device, which is then not shut out.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type http from 'node:http'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { PrivateListener } from '../src/private-listener.ts'

const LOGIN = 'owner@example.test'
let root: string, answer: string, asked: string
let listener: PrivateListener
const from = (ip: string) => ({ socket: { remoteAddress: ip } }) as http.IncomingMessage
// What the stand-in for the tailscale command does: names a login, fails, or knows no such peer.
const says = (word: string) => fs.writeFileSync(answer, word)
const times = () => (fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').length : 0)
const minutes = (n: number) => {
  const real = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => real() + n * 60_000)
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-peer-'))
  answer = path.join(root, 'answer')
  asked = path.join(root, 'asked')
  fs.writeFileSync(path.join(root, 'tailscale'), `#!/bin/sh
printf x >> '${asked}'
read -r word < '${answer}'
case "$word" in
  down) echo 'failed to connect to local tailscaled' >&2; exit 1 ;;
  gone) echo 'peer not found' >&2; exit 1 ;;
  *) sleep 0.05; echo "{\\"UserProfile\\":{\\"LoginName\\":\\"$word\\"}}" ;;
esac
`, { mode: 0o755 })
  vi.stubEnv('PATH', `${root}:${process.env['PATH']}`)
})
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(asked, { force: true })
  listener = new PrivateListener({ address: '127.0.0.1', port: 0, httpPort: null, names: ['hub.home.arpa'], allowedCidrs: ['127.0.0.0/8'] }, path.join(root, 'ca'), { attach: () => {}, tailscaleLogins: () => new Map([[LOGIN, 'owner']]) })
})

test('a device that was let in stays in while Tailscale does not answer', async () => {
  says(LOGIN)
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
  minutes(2)
  says('down')
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
})

test('it stays in for ten minutes at most, and comes back with the next answer', async () => {
  says(LOGIN)
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
  says('down')
  for (const minute of [2, 5, 9.9]) {
    vi.restoreAllMocks()
    minutes(minute)
    expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
  }
  vi.restoreAllMocks()
  minutes(10.2)
  await expect(listener.checkPeer(from('100.64.0.9'))).rejects.toMatchObject({ status: 503 })
  says(LOGIN)
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
  // Taken off the tailnet: the first answer ends it, not the limit.
  vi.restoreAllMocks()
  minutes(12)
  says('gone')
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(false)
})

test('a device not seen before is told to try again, and is let in as soon as Tailscale answers', async () => {
  says('down')
  await expect(listener.checkPeer(from('100.64.0.9'))).rejects.toMatchObject({ status: 503 })
  says(LOGIN)
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
})

test('what Tailscale does say still decides: another account, or no such device any more', async () => {
  says(LOGIN)
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(LOGIN)
  minutes(2)
  says('gone')
  expect(await listener.checkPeer(from('100.64.0.9'))).toBe(false)
  says('mallory@example.test')
  const req = from('100.64.0.10')
  expect(await listener.checkPeer(req)).toBe(false)
  expect(listener.unknownLogin(req)).toBe('mallory@example.test')
})

test('an app that opens with many requests at once asks Tailscale once', async () => {
  says(LOGIN)
  expect(await Promise.all(Array.from({ length: 20 }, () => listener.checkPeer(from('100.64.0.9'))))).toEqual(Array(20).fill(LOGIN))
  expect(times()).toBe(1)
})
