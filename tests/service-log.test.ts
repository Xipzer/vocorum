// A service's own log in the app: journalctl's lines with what looks like a secret hidden, for the hub's owner alone, and
// only of a service that is on his list.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { SERVICE_LOG_LINES, serviceLog } from '../src/service-log.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

const AT = 1_760_000_000_000
const row = (MESSAGE: unknown, more: Record<string, unknown> = {}) => ({ __REALTIME_TIMESTAMP: String(AT * 1000), PRIORITY: '6', MESSAGE, ...more })
const read = (...rows: unknown[]) => serviceLog(rows.map((r) => JSON.stringify(r)).join('\n'))
const texts = (...rows: unknown[]) => read(...rows).map((l) => l.text)

test('lines with their time and how bad they are: by the level systemd has, or by the word the program put in front', () => {
  expect(read(row('listening on 8787'), row('disk is slow', { PRIORITY: '4' }), row('Failed to start', { PRIORITY: '3' }))).toEqual([
    { at: AT, text: 'listening on 8787', level: 'info' }, { at: AT, text: 'disk is slow', level: 'warn' }, { at: AT, text: 'Failed to start', level: 'error' },
  ])
  const level = (text: string) => read(row(text))[0]!.level
  for (const text of ['Error: connect ECONNREFUSED', '[api] ERROR no database', '2026-12-22 10:00:01 ERROR no database', 'TypeError: x is not a function', 'Traceback (most recent call last):']) expect(level(text), text).toBe('error')
  expect(level('WARN slow query')).toBe('warn')
  for (const text of ['0 errors', 'error-page ready', 'served /Error.html', 'no failed jobs']) expect(level(text), text).toBe('info')
})

test('colours, bytes and several lines in one entry come out as plain lines; what is no entry is left out', () => {
  expect(texts(row('\x1b[32mready\x1b[0m'), row('one\ntwo\r\n\nthree'), row([...Buffer.from('caf\u00e9')]), row(null))).toEqual(['ready', 'one', 'two', 'three', 'caf\u00e9'])
  expect(serviceLog('not json\n')).toEqual([])
  expect(read(...Array.from({ length: SERVICE_LOG_LINES + 40 }, (_, i) => row(`line ${i}`))).at(0)!.text).toBe('line 40')
  expect(texts(row('x'.repeat(9000)))[0]).toHaveLength(2000)
})

test('no key, token or password is in what is shown, however the program printed it', () => {
  const VALUE = 'Zq7Zq7Zq7Zq7Zq7Zq7Zq7Zq7'
  for (const line of [`API_KEY=${VALUE}`, `{"apiKey":"${VALUE}"}`, `Authorization: Bearer ${VALUE}`, `postgres://shop:${VALUE}@db/shop`, `key sk-ant-api03-${VALUE}`,
    `Started node server.js --token ${VALUE} --port 80.`, `run --api-key "${VALUE} ${VALUE}"`, `--db-password '${VALUE}'`, `x -token ${VALUE}`,
    `sent {\\"apiKey\\":\\"${VALUE}\\"}`, `{"msg":"{\\"x-auth-token\\": \\"${VALUE}\\"}"}`, `spawn [ '--token', '${VALUE}' ]`, `["--db-password","${VALUE}"]`, `Cookie: theme=dark; session=${VALUE}`, `"set-cookie": "sid=${VALUE}; Path=/"`]) {
    const [shown] = texts(row(line))
    expect(shown, line).not.toContain(VALUE)
    expect(shown, line).toContain('[redacted]')
  }
  expect(texts(row('Started node server.js --token --port 80.'))).toEqual(['Started node server.js --token --port 80.'])
  for (const line of ['sent {\\"name\\":\\"Sam\\",\\"sort_key\\":\\"at\\"}', "spawn [ '--port', '80' ]", 'cookie: none', 'no cookie was set']) expect(texts(row(line))).toEqual([line])
  // A value cut by what is shown of a long line.
  expect(texts(row(`${'x '.repeat(990)}API_KEY=${VALUE}`))[0]).not.toContain('Zq7')
  // A key block is an entry for each line, and the log may begin inside one.
  const KEY = ['PRIVATE', 'KEY'].join(' '), block = [`-----BEGIN ${KEY}-----`, `${VALUE}A`, `${VALUE}B`, `-----END ${KEY}-----`]
  expect(texts(row('before'), ...block.map((l) => row(l)), row('after'))).toEqual(['before', '[redacted]', 'after'])
  expect(texts(...block.slice(1).map((l) => row(l)), row('after'), ...block.map((l) => row(l)))).toEqual(['[redacted]', 'after', '[redacted]'])
  expect(texts(row('before'), ...block.slice(0, 2).map((l) => row(l)))).toEqual(['before', '[redacted]'])
})

let t: Awaited<ReturnType<typeof startTestHub>>, state: string
beforeAll(async () => {
  state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'service-log-')), 'systemctl.json')
  const unit = { Id: 'shop-api.service', Description: '', LoadState: 'loaded', ActiveState: 'active', SubState: 'running', Result: 'success', MainPID: 41, NRestarts: 0, FragmentPath: path.join(os.homedir(), '.config/systemd/user/shop-api.service'), InvocationID: 'a1' }
  fs.writeFileSync(state, JSON.stringify({ units: [unit, { ...unit, Id: 'not-his.service', FragmentPath: '/usr/lib/systemd/user/not-his.service' }], log: { 'shop-api.service': [row('listening'), row('PASSWORD=hunter2hunter2')], 'not-his.service': [row('other')] } }))
  vi.stubEnv('FAKE_SYSTEMCTL_STATE', state)
  vi.stubEnv('VOCORUM_SYSTEMCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_JOURNALCTL', path.resolve(import.meta.dirname, 'fake-systemctl.mjs'))
  vi.stubEnv('VOCORUM_KIMAKI_DIRS', path.join(os.tmpdir(), 'no-kimaki-fixture'))
  t = await startTestHub({ extensions: [] })
  await waitFor(() => t.hub.sessions.services.list().length === 1)
}, 60_000)
afterAll(async () => { await t?.cleanup(); if (state) fs.rmSync(path.dirname(state), { recursive: true, force: true }); vi.unstubAllEnvs() })

test('the owner reads the log of a service on his list; of no other unit, and nobody else does', async () => {
  const owner = await pairedDevice(t.hub), { device: member } = await memberDevice(t.hub, 'sam')
  const url = (unit: string) => `/client/services/${encodeURIComponent(unit)}/log`
  expect(await owner.json(url('shop-api.service'))).toEqual({ lines: [{ at: AT, text: 'listening', level: 'info' }, { at: AT, text: 'PASSWORD=[redacted]', level: 'info' }] })
  for (const unit of ['not-his.service', 'nowhere.service', '-e.service', '--user']) expect((await owner.fetch(url(unit))).status, unit).toBe(404)
  expect((await member.fetch(url('shop-api.service'))).status).toBe(403)
  expect((await new TestDevice(t.hub).fetch(url('shop-api.service'))).status).toBe(401)
})
