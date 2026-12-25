// What our programs contact by themselves is measured by scripts/try-contacts.mjs, each one started for real. Here: a hub
// and an agent that an earlier version set up get what was switched off since.

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { botEnv } from '../src/config.ts'
import { talkObstacles } from '../src/talk-setup.ts'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>> | undefined
afterEach(async () => {
  await t?.cleanup()
  t = undefined
})

const login = { clientId: 'a', secret: 'b' }
const again = async () => {
  await t!.hub.stop()
  t!.hub = new Hub({ ...t!.hub.options })
  await t!.hub.start()
}

test('Kimaki is told not to report its use, on a hub from before too', async () => {
  t = await startTestHub()
  const config = { ...t.config, port: 47100 }
  expect(botEnv(config, login, { local: true }).split('\n')).toContain('KIMAKI_STRADA_ENABLED=0')
  expect(botEnv(config, login, { local: false }).split('\n')).toContain('KIMAKI_STRADA_ENABLED=0')

  const file = (name: string) => path.join(t!.paths.root, name)
  const before = 'KIMAKI_BOT_TOKEN=a:b\nKIMAKI_GATEWAY_APP_ID=1\nKIMAKI_WEBSITE_URL=http://127.0.0.1:47100\nKIMAKI_LOCK_PORT=29990\n# kimaki: /opt/kimaki/dist/cli.js\n'
  fs.writeFileSync(file('desk.env'), before, { mode: 0o600 })
  fs.writeFileSync(file('his.env'), `${before}KIMAKI_STRADA_ENABLED=1\n`, { mode: 0o600 })
  fs.writeFileSync(file('other.env'), 'A=1\n', { mode: 0o600 })
  // Neither one it cannot read.
  fs.mkdirSync(file('a.env'))
  await again()
  const mended = fs.readFileSync(file('desk.env'), 'utf8')
  expect(mended).toBe(before.replace('a:b\n', 'a:b\nKIMAKI_STRADA_ENABLED=0\n'))
  if (process.platform !== 'win32') expect(fs.statSync(file('desk.env')).mode & 0o777).toBe(0o600)
  // What he chose himself stays, and what is no agent's.
  expect(fs.readFileSync(file('his.env'), 'utf8')).toBe(`${before}KIMAKI_STRADA_ENABLED=1\n`)
  expect(fs.readFileSync(file('other.env'), 'utf8')).toBe('A=1\n')
  await again()
  expect(fs.readFileSync(file('desk.env'), 'utf8')).toBe(mended)
})

test('what Linux this is, is read without asking a DNS server who is connected', () => {
  Object.assign(process.report, { excludeNetwork: false })
  talkObstacles()
  expect(process.report).toMatchObject({ excludeNetwork: true })
})
