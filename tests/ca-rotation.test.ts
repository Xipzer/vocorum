// Adding a name the CA may not sign makes a new CA, while the old certificate
// keeps serving devices that trust only the old CA (old names, and connections
// by address), until it is retired.

import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ensureCa, ensureServerCert, signableIps } from '../src/ca.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { startTestHub } from './helpers.ts'

const OLD = 'hub.home.arpa'
const NEW = 'desk.example.ts.net'
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let oldCa: Buffer

async function startWith(names: string[], address = '127.0.0.1') {
  const config = initHub(t.paths, { privateListener: { address, port: 0, httpPort: 0, names, allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
}

// Resolves to the certificate's issuer check: true if the handshake validated.
function handshake(ca: Buffer, servername?: string, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const req = https.request({ host, port: hub.privateListener!.port, path: '/setup/ok.svg', ca, ...(servername ? { servername, headers: { host: servername } } : {}) }, (res) => {
      res.resume()
      resolve(true)
    })
    req.on('error', () => resolve(false))
    req.end()
  })
}

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  await startWith([OLD])
  oldCa = fs.readFileSync(hub.privateListener!.files.caCert)
  await hub.stop()
  await startWith([NEW, OLD])
}, 60_000)

afterAll(async () => {
  await hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

test('a new name gets a new CA; devices on the old CA keep working by old name and by address', async () => {
  const newCa = fs.readFileSync(hub.privateListener!.files.caCert)
  expect(newCa.equals(oldCa)).toBe(false)
  expect(new crypto.X509Certificate(fs.readFileSync(hub.privateListener!.files.cert)).subjectAltName).toBe(`DNS:${NEW}, DNS:${OLD}, IP Address:127.0.0.1`)
  expect({
    oldCaOldName: await handshake(oldCa, OLD),
    oldCaByAddress: await handshake(oldCa),
    newCaNewName: await handshake(newCa, NEW),
    oldCaNewName: await handshake(oldCa, NEW),
  }).toEqual({ oldCaOldName: true, oldCaByAddress: true, newCaNewName: true, oldCaNewName: false })
  // The enrolment page hands out the new CA; Tailscale names are not in the DNS profile.
  expect(certOf(await (await fetch(`http://127.0.0.1:${hub.privateListener!.httpPort}/vocorum-ca.crt`)).arrayBuffer()).equals(certOf(newCa))).toBe(true)
  expect(hub.privateListener!.zones).toEqual([OLD])
})

test('once retired, every name is served by the new CA', async () => {
  const files = hub.privateListener!.files
  const newCa = fs.readFileSync(files.caCert)
  await hub.stop()
  fs.renameSync(files.legacy.dir, `${files.legacy.dir}.retired`)
  await startWith([NEW, OLD])
  expect(fs.readFileSync(files.caCert).equals(newCa)).toBe(true)
  expect({ newCaOldName: await handshake(newCa, OLD), newCaByAddress: await handshake(newCa), oldCaOldName: await handshake(oldCa, OLD) }).toEqual({ newCaOldName: true, newCaByAddress: true, oldCaOldName: false })
})

function certOf(pemOrDer: ArrayBuffer | Buffer) {
  return Buffer.from(new crypto.X509Certificate(Buffer.from(pemOrDer as ArrayBuffer)).raw)
}

// macOS has only 127.0.0.1 on its loopback, so there is no second address to move to.
test.skipIf(process.platform === 'darwin')('a move to a new address keeps the CA: every name answers with it, and the old address is gone from the certificate', async () => {
  const files = hub.privateListener!.files
  await hub.stop()
  fs.rmSync(files.legacy.dir + '.retired', { recursive: true, force: true })
  await startWith([NEW, OLD], '127.0.0.1')
  const before = fs.readFileSync(files.caCert)
  await hub.stop()
  await startWith([NEW, OLD], '127.0.0.2')
  const after = fs.readFileSync(files.caCert)
  // Same CA, so devices and pairing links keep trusting the moved hub by name.
  expect(after.equals(before)).toBe(true)
  // The certificate names the hub only: the CA may not sign the new address, and a client
  // without a name (connecting by bare address) is refused.
  expect({ appName: await handshake(after, NEW, '127.0.0.2'), otherName: await handshake(after, OLD, '127.0.0.2'), byAddress: await handshake(after, undefined, '127.0.0.2') }).toEqual({ appName: true, otherName: true, byAddress: false })
  expect(new crypto.X509Certificate(fs.readFileSync(files.cert)).subjectAltName).not.toMatch(/IP Address/)
})

test('its key damaged, with no copy: devices go on with the certificate there is, and another is made when that no longer serves', async () => {
  const files = hub.privateListener!.files, before = fs.readFileSync(files.caCert)
  const damage = () => {
    fs.rmSync(`${t.paths.root}/last-good`, { recursive: true, force: true })
    fs.writeFileSync(files.caKey, fs.readFileSync(files.caKey).subarray(0, 60))
  }
  const here = hub.options.config.privateListener!.address
  await hub.stop()
  damage()
  await startWith([NEW, OLD], here)
  expect(fs.readFileSync(files.caCert).equals(before)).toBe(true)
  expect(await handshake(before, NEW, here)).toBe(true)
  await hub.stop()
  // To the last day of that certificate, and at another address too: devices come by name.
  const names = [NEW, OLD], cert = fs.readFileSync(files.cert), ends = new Date(new crypto.X509Certificate(cert).validTo).getTime()
  const looked = async (ips: string[]) => { const { reissued } = await ensureCa(files, { names, ips }); await ensureServerCert(files, { names, ips: await signableIps(files.caCert, ips) }); return reissued }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(ends - 20 * 86_400_000)
  try { expect(await looked([here])).toBe(false) } finally { clock.mockRestore() }
  expect(await looked(['127.0.0.9'])).toBe(false)
  expect(fs.readFileSync(files.cert).equals(cert)).toBe(true)
  damage()
  fs.rmSync(files.cert)
  await startWith([NEW, OLD], here)
  const after = fs.readFileSync(files.caCert)
  expect(after.equals(before)).toBe(false)
  expect(await handshake(after, NEW, here)).toBe(true)
})
