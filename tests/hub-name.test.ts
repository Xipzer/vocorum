// A hub on another computer than before is looked for by a name that computer does not have (src/hub-name.ts).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ADMIN_PAGE, nameCheck } from '../src/hub-name.ts'

const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'vocorum-bin-')), PATH = process.env['PATH']
const says = (self: string, ...peers: string[]) => fs.writeFileSync(path.join(fake, 'said'), JSON.stringify({ Self: { DNSName: `${self}.` }, Peer: Object.fromEntries(peers.map((name, i) => [i, { DNSName: `${name}.` }])) }))
const hub = (name: string, more = {}) => ({ privateListener: { address: '100.64.0.9', port: 17443, httpPort: 17080, names: [name, 'hub.home.arpa'], allowedCidrs: [], ...more } })

beforeAll(() => {
  fs.writeFileSync(path.join(fake, 'tailscale'), `#!/bin/sh\ncat '${path.join(fake, 'said')}'\n`, { mode: 0o755 })
  process.env['PATH'] = `${fake}${path.delimiter}${PATH}`
})
afterAll(() => {
  process.env['PATH'] = PATH
  fs.rmSync(fake, { recursive: true, force: true })
})

test.skipIf(process.platform === 'win32')('says which name its devices look for, and which computer has it now', async () => {
  const wanted = 'old-desk.example.ts.net'
  says('new-desk.example.ts.net', wanted)
  expect(await nameCheck(hub(wanted))).toMatchObject({ id: 'hub-name', status: 'fail', detail: 'Your devices look for old-desk, which is another computer. Rename that one in Tailscale first.', said: { cure: 'Open Tailscale' }, fix: expect.stringContaining(ADMIN_PAGE) })
  says('new-desk.example.ts.net', 'phone.example.ts.net')
  expect((await nameCheck(hub(wanted)))?.detail).toBe('Your devices look for old-desk. In Tailscale, give this computer that name.')
  // It has it; or the hub goes by no name of this network, or is a device of its own there.
  says('Old-Desk.example.ts.net')
  expect(await nameCheck(hub(wanted))).toBeNull()
  says('new-desk.example.ts.net')
  expect(await nameCheck(hub('hub.home.arpa'))).toBeNull()
  expect(await nameCheck(hub('old-desk.other.ts.net'))).toBeNull()
  expect(await nameCheck(hub(wanted, { own: true }))).toBeNull()
})
