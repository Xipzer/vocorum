// The private HTTPS listener: own CA with name constraints, DNS over HTTPS for
// the hub's names, the enrolment page, network filtering, and passkey pairing
// over the private origin with no Tailscale header.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { execFile } from 'node:child_process'
import { tool } from '../src/platform.ts'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { caFiles, ensureCa, permittedNames } from '../src/ca.ts'
import { initHub } from '../src/config.ts'
import { Hub } from '../src/hub.ts'
import { DARK, LIGHT } from '../src/first-page.ts'
import { answerDns, assertSpecificAddress, enrolPage, inCidr, PrivateListener, TICKS_CSP } from '../src/private-listener.ts'
import { SoftAuthenticator } from './authenticator.ts'
import { LOGIN, pairedDevice, startTestHub } from './helpers.ts'

const NAME = 'hub.home.arpa'
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let ca: Buffer

beforeAll(async () => {
  t = await startTestHub()
  await t.hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
  hub = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
  ca = fs.readFileSync(hub.privateListener!.files.caCert)
}, 60_000)

afterAll(async () => {
  await hub.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: Buffer }
function request(pathname: string, { method = 'GET', headers = {}, body, port = hub.privateListener!.port, servername = NAME }: { method?: string; headers?: Record<string, string>; body?: Buffer | string; port?: number; servername?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: pathname, method, headers: { host: `${servername}:${port}`, ...headers }, ca, servername }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test('what a CA allows is read once for each certificate, not once for each place', async () => {
  const dir = fs.mkdtempSync(`${t.paths.root}/ca-`), files = ['one', 'two'].map((name) => caFiles(`${dir}/${name}`))
  for (const [i, f] of files.entries()) {
    await ensureCa(f, { names: [`${['one', 'two'][i]}.example.test`], ips: ['127.0.0.1'] })
  }
  const [one, two] = files.map((f) => f.caCert)
  expect(await Promise.all([one!, two!, one!].map((f) => permittedNames(f)))).toEqual([['one.example.test'], ['two.example.test'], ['one.example.test']])
  fs.copyFileSync(two!, one!)
  expect(await permittedNames(one!)).toEqual(['two.example.test'])
  fs.writeFileSync(one!, 'no certificate')
  await expect(permittedNames(one!)).rejects.toThrow()
  await expect(permittedNames(one!)).rejects.toThrow()
})

test('prepared ahead, the private address opens at once, however much else a start has to do; what is wrong is told as it starts', async () => {
  const config = { address: '127.0.0.1', port: 0, httpPort: 0, names: ['ahead.example.test'], allowedCidrs: ['127.0.0.0/8'] }
  const listener = (dir: string) => new PrivateListener(config, dir, { attach: () => {}, tailscaleLogins: () => new Map() })
  const dir = fs.mkdtempSync(`${t.paths.root}/ahead-`)
  await listener(dir).prepare()
  // Every wait gives way to what else is to do: a start that waits for its files one after the other waits for all of that as often.
  const turns = async (it: PrivateListener) => {
    let n = 0, more = setImmediate(function turn() {
      const until = performance.now() + 5
      while (performance.now() < until);
      n++
      more = setImmediate(turn)
    })
    await it.start()
    clearImmediate(more)
    await it.pause(0)
    return n
  }
  const ahead = listener(dir)
  ahead.prepareAhead()
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(await turns(ahead)).toBe(0)
  // Nor does the look itself wait for anything but openssl, once for each certificate: in a start that is busy throughout,
  // a look that waits for its files is not done when the address is to open.
  expect(await turns(listener(dir))).toBe(0)
  // No certificate can be made: no other device comes in, and the hub is there all the same.
  const told = vi.spyOn(console, 'error').mockImplementation(() => {}), broken = listener(`${caFiles(dir).caCert}/none`)
  broken.prepareAhead()
  await new Promise((resolve) => setTimeout(resolve, 200))
  await broken.start()
  expect(told.mock.calls.flat().join()).toContain('[private] other devices cannot connect:')
  told.mockRestore()
  await broken.stop()
}, 30_000)

test('addresses: never a wildcard; CIDR matching', () => {
  expect(() => assertSpecificAddress('0.0.0.0')).toThrow()
  expect(() => assertSpecificAddress('::')).toThrow()
  expect(() => assertSpecificAddress('hub.home.arpa')).toThrow()
  expect(inCidr('100.101.102.103', '100.64.0.0/10')).toBe(true)
  expect(inCidr('::ffff:100.101.102.103', '100.64.0.0/10')).toBe(true)
  expect(inCidr('192.168.1.5', '100.64.0.0/10')).toBe(false)
  expect(inCidr('fd7a:115c:a1e0::1234:5678', 'fd7a:115c:a1e0::/48')).toBe(true)
  expect(inCidr('fd7a:115c:a1e1::1', 'fd7a:115c:a1e0::/48')).toBe(false)
})

test('the CA is name constrained and the server certificate fits Apple rules', async () => {
  const caText = (await promisify(execFile)(tool('openssl'), ['x509', '-noout', '-text', '-in', hub.privateListener!.files.caCert])).stdout
  expect(caText).toMatch(/Name Constraints: critical/)
  // Exactly the hub name, not the whole zone (which could be a public suffix).
  expect(caText).toMatch(/DNS:hub\.home\.arpa/)
  expect(caText).not.toMatch(/DNS:home\.arpa/)
  expect(caText).toMatch(/IP:127\.0\.0\.1\/255\.255\.255\.255/)
  const leaf = new crypto.X509Certificate(fs.readFileSync(hub.privateListener!.files.cert))
  expect(leaf.subjectAltName).toBe('DNS:hub.home.arpa, IP Address:127.0.0.1')
  const days = (new Date(leaf.validTo).getTime() - new Date(leaf.validFrom).getTime()) / 86_400_000
  expect(days).toBeLessThanOrEqual(398)
  expect(leaf.checkIssued(new crypto.X509Certificate(ca))).toBe(true)
  if (process.platform !== 'win32') {
    expect(fs.statSync(hub.privateListener!.files.caKey).mode & 0o777).toBe(0o600)
    expect(fs.statSync(hub.privateListener!.files.key).mode & 0o777).toBe(0o600)
  }
})

test('a certificate for another name fails: the TLS handshake only validates the hub names', async () => {
  await expect(request('/', { servername: 'example.com' })).rejects.toThrow(/altnames|Hostname/)
})

test('DNS over HTTPS answers only the hub names', async () => {
  const query = (name: string, type = 1) => {
    const header = Buffer.from([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0])
    const qname = Buffer.concat([...name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])])
    return Buffer.concat([header, qname, Buffer.from([0, type, 0, 1])])
  }
  const post = await request('/dns-query', { method: 'POST', headers: { 'content-type': 'application/dns-message' }, body: query(NAME) })
  expect(post.status).toBe(200)
  expect(post.headers['content-type']).toBe('application/dns-message')
  expect([...post.body.subarray(-4)]).toEqual([127, 0, 0, 1])
  expect(post.body.readUInt16BE(0)).toBe(0x1234)
  const get = await request(`/dns-query?dns=${query(NAME).toString('base64url')}`)
  expect(get.body.readUInt16BE(6)).toBe(1)
  const rcode = (name: string) => answerDns(query(name), new Map([[NAME, '127.0.0.1']]), ['home.arpa']).readUInt16BE(2) & 0xf
  expect({ known: rcode(NAME), unknownInZone: rcode('x.home.arpa'), outside: rcode('example.com') }).toEqual({ known: 0, unknownInZone: 3, outside: 5 })
})

test('the enrolment page serves only the CA profile, the CA and instructions', async () => {
  const port = hub.privateListener!.httpPort!
  const get = (p: string) => fetch(`http://127.0.0.1:${port}${p}`)
  const profile = await get('/vocorum.mobileconfig')
  expect(profile.headers.get('content-type')).toBe('application/x-apple-aspen-config')
  const plist = await profile.text()
  expect(plist).toContain(new crypto.X509Certificate(ca).raw.toString('base64'))
  expect(plist).toContain(`https://127.0.0.1:${hub.privateListener!.port}/dns-query`)
  expect(plist).toContain("<string>hub.home.arpa</string>")
  expect(plist).toContain('com.apple.dnsSettings.managed')
  // Mac: certificate only, since macOS rejects the DNS payload and with it the profile.
  const mac = await (await get('/vocorum-mac.mobileconfig')).text()
  expect(mac).toContain(new crypto.X509Certificate(ca).raw.toString('base64'))
  expect(mac).not.toContain('dnsSettings')
  expect(mac).toContain('com.apple.security.root')
  expect(mac.match(/<key>PayloadIdentifier<\/key><string>([^<]+)<\/string>\n  <key>PayloadType/)?.[1]).not.toBe(plist.match(/<key>PayloadIdentifier<\/key><string>([^<]+)<\/string>\n  <key>PayloadType/)?.[1])
  const page = await (await get('/')).text()
  expect(page).toContain('/vocorum-mac.mobileconfig')
  expect(page).toContain(`127.0.0.1 ${NAME}`)
  expect(page).toContain(`https://${NAME}:${hub.privateListener!.port}`)
  expect((await get('/client/state')).status).toBe(404)
  expect((await get('/api/v10/gateway/bot')).status).toBe(404)
})

test('setup page: a pairing code opens the app on pairing, and each step shows a tick once it works', async () => {
  const port = hub.privateListener!.httpPort!
  const app = `https://${NAME}:${hub.privateListener!.port}`
  const withCode = await fetch(`http://127.0.0.1:${port}/?code=ABCDE12345`)
  const page = await withCode.text()
  expect(page).toContain(`href="${app}/#pair=ABCDE12345"`)
  expect(page).toContain(`<img class="ok" src="${app}/setup/ok.svg"`)
  // The fingerprint to check comes first, before any step.
  const fp = new crypto.X509Certificate(ca).fingerprint256
  expect(page.indexOf(fp)).toBeGreaterThan(0)
  expect(page.indexOf(fp)).toBeLessThan(page.indexOf('<h2>'))
  expect(withCode.headers.get('content-security-policy')).toBe(`default-src 'none'; style-src 'unsafe-inline'; img-src ${app}; script-src ${TICKS_CSP}`)
  // The device it is opened on comes first; the others fold away.
  const iphone = await (await fetch(`http://127.0.0.1:${port}/`, { headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' } })).text()
  expect(iphone.indexOf('/vocorum.mobileconfig')).toBeLessThan(iphone.indexOf('<details>'))
  expect(iphone.indexOf('/vocorum-mac.mobileconfig')).toBeGreaterThan(iphone.indexOf('<details>'))
  const mac = await (await fetch(`http://127.0.0.1:${port}/`, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' } })).text()
  expect(mac.indexOf('/vocorum-mac.mobileconfig')).toBeLessThan(mac.indexOf('<details>'))
  // Anything but a 6- or 10-character code is ignored, never echoed.
  const bad = await (await fetch(`http://127.0.0.1:${port}/?code=%22%3E%3Cscript%3E`)).text()
  expect(bad).not.toContain('#pair=')
  // Its own script only.
  expect(bad.split('<script')).toHaveLength(2)
  // The tick itself: on the TLS listener, no session, no cookie.
  const tick = await request('/setup/ok.svg')
  expect(tick.status).toBe(200)
  expect(tick.headers['content-type']).toBe('image/svg+xml')
  expect(tick.headers['set-cookie']).toBeUndefined()
  expect(tick.body.toString()).toContain('<svg')
})

test('Add a device: a short code, a QR the app can check the hub with, and word of which device used it', async () => {
  const owner = await pairedDevice(hub, 'laptop')
  const added = await owner.json('/client/devices/pair', { method: 'POST', json: {} })
  expect(added.code).toMatch(/^[A-Z2-9]{6}$/)
  expect(added.hub).toEqual({ name: NAME, short: NAME })
  const fp = crypto.createHash('sha256').update(new crypto.X509Certificate(ca).raw).digest('hex')
  const http = hub.privateListener!.httpPort!
  const qr = new URL(added.qr)
  expect(`${qr.origin}${qr.pathname}`).toBe(`http://127.0.0.1:${http}/`)
  // The QR and the app link carry the full code, which the hub-wide cap on typed codes never blocks.
  const full = qr.searchParams.get('code')!
  expect(full).toMatch(/^[A-Z2-9]{10}$/)
  expect(Object.fromEntries(qr.searchParams)).toEqual({ code: full, h: NAME, p: String(hub.privateListener!.port), fp })
  expect(Object.fromEntries(new URL(added.app_link).searchParams)).toEqual({ h: NAME, a: '127.0.0.1', p: String(hub.privateListener!.port), hp: String(http), fp, c: full })
  // The setup page the QR opens leads to the app; a typed code finds the same facts here.
  const page = await (await fetch(added.qr)).text()
  expect(page.indexOf('Open in the Vocorum app')).toBeLessThan(page.indexOf('<h2>'))
  expect(page).toContain(`href="vocorum://pair?`)
  expect(await (await fetch(`http://127.0.0.1:${http}/vocorum-hub.json`)).json()).toEqual({ name: NAME, short: NAME, address: '127.0.0.1', port: hub.privateListener!.port, httpPort: http, fingerprint: fp })

  expect(page).not.toContain('Vocorum of your own')
  const friend = await hub.twin.prisma.user.create({ data: { id: '990000000000000001', username: 'sam' } })
  const theirs = await hub.store.createPairing('laptop', { userId: friend.id })
  expect(await (await fetch(`http://127.0.0.1:${http}/?code=${theirs}`)).text()).toContain('Vocorum of your own')

  // Waiting, then used by an app that names itself.
  expect(await owner.json('/client/devices/pair/outcome', { method: 'POST', json: { code: added.code } })).toEqual({ state: 'ready', device: null })
  const publicKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  const registered = await fetch(`${hub.localUrl}/client/auth/app/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': LOGIN }, body: JSON.stringify({ code: added.code.toLowerCase(), publicKey, name: 'iPad' }) })
  expect(registered.status).toBe(200)
  expect(((await registered.json()) as { device: { name: string } }).device.name).toBe('iPad')
  expect(await owner.json('/client/devices/pair/outcome', { method: 'POST', json: { code: added.code } })).toEqual({ state: 'used', device: 'iPad' })
  // Only whoever made the code hears of it: for anyone else it is as good as expired.
  expect(await hub.store.pairingOutcome(added.code, 'someone-else')).toEqual({ state: 'expired', device: null })
  // A name given when the code was made wins over the device's own.
  const named = await owner.json('/client/devices/pair', { method: 'POST', json: { name: 'Kitchen tablet' } })
  const second = await fetch(`${hub.localUrl}/client/auth/app/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': LOGIN }, body: JSON.stringify({ code: named.code, publicKey, name: 'iPad' }) })
  expect(((await second.json()) as { device: { name: string } }).device.name).toBe('Kitchen tablet')
})

test('the setup page offers the app for the visitor\'s own system first, the browser after', () => {
  const file = (platform: string, name: string) => ({ platform, version: '0.3.0', file: name, size: 20 * 1_048_576, sha256: 'ab'.repeat(32) })
  const installers = [
    file('windows-x86_64', 'Vocorum_0.3.0_x64-setup.exe'),
    file('darwin-aarch64', 'Vocorum_0.3.0_aarch64.dmg'),
    file('darwin-x86_64', 'Vocorum_0.3.0_x64.dmg'),
    file('linux-x86_64-appimage', 'Vocorum_0.3.0_amd64.AppImage'),
    file('linux-x86_64-deb', 'Vocorum_0.3.0_amd64.deb'),
  ]
  const page = (userAgent: string, appLink: string | null = 'vocorum://pair?c=x') => enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '100.64.1.2 box.tail1234.ts.net', code: 'ABC123', userAgent, installers, appLink })
  const before = (html: string, a: string, b: string) => {
    expect(html.indexOf(a), a).toBeGreaterThan(-1)
    expect(html.indexOf(a), `${a} before ${b}`).toBeLessThan(html.indexOf(b))
  }
  const guest = (userAgent: string) => enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '', code: 'ABC123', userAgent, installers, appLink: 'vocorum://pair?c=x', guest: true })
  // Somebody else's first code: his app may be on his own hub, and an iPhone has no installer in front of the button.
  for (const ua of ['Mozilla/5.0 (Windows NT 10.0)', 'Mozilla/5.0 (iPhone)']) {
    expect(guest(ua)).toContain('Is your app on a Vocorum of your own already? Then use a browser')
    expect(page(ua)).not.toContain('Vocorum of your own')
  }
  const lead = (html: string) => html.slice(html.indexOf('<div class="lead">'), html.indexOf('</div>', html.indexOf('<div class="lead">')))

  // Windows: its installer is the first thing, then Open in the app, then the browser's steps.
  const windows = page('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  before(windows, 'Get the Vocorum app', 'Open in the Vocorum app')
  before(windows, '/app/ABC123/Vocorum_0.3.0_x64-setup.exe', 'Open in the Vocorum app')
  before(windows, 'Open in the Vocorum app', 'Trusted Root Certification Authorities')
  expect(lead(windows)).not.toContain('.dmg')
  expect(lead(windows)).toContain('Run anyway')
  // A Mac cannot say which chip it has: both, Apple's own chip first, and the Open Anyway step.
  const mac = lead(page('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'))
  before(mac, 'Vocorum_0.3.0_aarch64.dmg', 'Vocorum_0.3.0_x64.dmg')
  expect(mac).toContain('Apple Silicon')
  expect(mac).toContain('Intel')
  expect(mac).toContain('Open Anyway')
  expect(mac).toContain('About This Mac')
  expect(mac).not.toContain('setup.exe')
  // Linux: its two kinds, the .deb first, which the button to open the app works for; an AppImage is given the link by hand.
  const linux = lead(page('Mozilla/5.0 (X11; Linux x86_64)', 'vocorum://pair?c=x&h=box'))
  before(linux, 'Vocorum_0.3.0_amd64.deb', 'Vocorum_0.3.0_amd64.AppImage')
  before(linux, 'Open in the Vocorum app', 'With the AppImage, paste this link under <b>Enter code</b>')
  expect(linux).toContain('<code class="cmd">vocorum://pair?c=x&amp;h=box</code>')
  before(lead(page('Mozilla/5.0 (X11; Fedora; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')), 'Vocorum_0.3.0_amd64.AppImage', 'Vocorum_0.3.0_amd64.deb')
  for (const other of [windows, mac]) expect(other).not.toContain('paste this link')
  expect(linux).not.toContain('.dmg')
  // A phone gets no computer download; every system's file is still under Other systems.
  expect(lead(page('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'))).not.toContain('/app/ABC123/')
  for (const ua of ['Mozilla/5.0 (Windows NT 10.0)', 'Mozilla/5.0 (Macintosh)', 'Mozilla/5.0 (iPhone)']) for (const i of installers) expect(page(ua)).toContain(`/app/ABC123/${i.file}`)
  // The public release's files link there; the hub's own stay the hub's.
  const pub = enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '', code: 'ABC123', userAgent: 'Mozilla/5.0 (Macintosh)', installers, downloads: [{ platform: 'darwin-universal', file: 'Vocorum-mac.dmg', url: 'https://example.invalid/latest/Vocorum-mac.dmg' }], appLink: null })
  expect(lead(pub)).toContain('href="https://example.invalid/latest/Vocorum-mac.dmg"')
  // One file for every Mac: just "Mac", no chip and no "which one" note.
  expect(lead(pub)).toContain('>Download for Mac<')
  expect(lead(pub)).not.toContain('Intel')
  expect(lead(pub)).not.toContain('Apple Silicon')
  expect(lead(pub)).not.toContain('Not sure which')
  // The hub's own universal file (listed under darwin-aarch64) is for every Mac too.
  const own = (file: string) => ({ ...installers[0]!, platform: 'darwin-aarch64', file })
  const universal = enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '', code: 'ABC123', userAgent: 'Mozilla/5.0 (Macintosh)', installers: [own('Vocorum_0.3.0_universal.dmg')] })
  expect(lead(universal)).toContain('>Download for Mac<')
  expect(universal).toContain('macOS (universal)')
  expect(universal).not.toContain('Apple Silicon')
  expect(lead(pub)).not.toContain('Version')
  // A hub with no app to give: the page is as it was.
  expect(enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '', code: 'ABC123', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' })).not.toContain('Get the Vocorum app')
})

test('a hub on a Tailscale name asks for no hosts file or DNS profile step', () => {
  const page = (hostsLine: string, userAgent: string) => enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine, code: null, userAgent })
  for (const ua of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 'Mozilla/5.0 (Windows NT 10.0)']) {
    const tailnet = page('100.64.1.2 box.tail1234.ts.net', ua)
    expect(tailnet).not.toContain('/etc/hosts')
    expect(tailnet).not.toContain('hosts file')
    expect(tailnet).not.toContain('Vocorum names')
    expect(page('10.0.0.2 hub.home.arpa', ua)).toMatch(/\/etc\/hosts|hosts file|Vocorum names/)
  }
})

test('a code that did not work says why: never made here, already used, or expired', async () => {
  const publicKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  await expect(hub.auth.registerApp({ code: 'QQQQQQ', publicKey }, '10.8.0.1')).rejects.toThrow('Unknown pairing code')
  const used = (await hub.store.createDevicePairing('')).short
  const made = await hub.auth.registerApp({ code: used, publicKey }, '10.8.0.2'), devices = (await hub.store.listDevices()).length
  // The answer was lost on the way: the same app with the same key is told once more who it is.
  expect(await hub.auth.registerApp({ code: used, publicKey }, '10.8.0.2')).toEqual(made)
  expect(await hub.store.listDevices()).toHaveLength(devices)
  const others = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  await expect(hub.auth.registerApp({ code: used, publicKey: others }, '10.8.0.3')).rejects.toThrow('Pairing code already used')
  const old = (await hub.store.createDevicePairing('', { ttlMs: -1 })).short
  await expect(hub.auth.registerApp({ code: old, publicKey }, '10.8.0.4')).rejects.toThrow('Pairing code expired')
})

test('wrong typed codes from many peers together are limited, and the QR code still works', async () => {
  for (let i = 0; i < 30; i++) hub.auth.noteWrongCode(`10.9.0.${i}`)
  const { code, short } = await hub.store.createDevicePairing('')
  expect(short).toMatch(/^[A-Z0-9]{6}$/)
  const publicKey = () => crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  await expect(hub.auth.registerApp({ code: short, publicKey: publicKey() }, '10.9.1.1')).rejects.toThrow(/Scan the QR code instead/)
  // Many peers guessing cannot stop the QR or the app link, which carry the full code.
  const paired = await hub.auth.registerApp({ code, publicKey: publicKey() }, '10.9.1.1')
  expect(paired.device.name).toBe('New device')
  // One use for both: the typed code went with it.
  expect(await hub.store.findPairing(short)).toBeNull()
})

test('connections from outside the allowed networks are dropped', async () => {
  await hub.stop()
  const config = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: null, names: [NAME], allowedCidrs: ['10.0.0.0/8'] } })
  const closed = new Hub({ paths: t.paths, config, port: 0, webDir: `${t.paths.root}/web` })
  await closed.start()
  try {
    const port = closed.privateListener!.port
    const result = await new Promise<string>((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.on('close', () => resolve('closed'))
      socket.on('data', () => resolve('data'))
      socket.on('error', () => resolve('closed'))
    })
    expect(result).toBe('closed')
  } finally {
    await closed.stop()
    const restored = initHub(t.paths, { privateListener: { address: '127.0.0.1', port: 0, httpPort: 0, names: [NAME], allowedCidrs: ['127.0.0.0/8'] } })
    hub = new Hub({ paths: t.paths, config: restored, port: 0, webDir: `${t.paths.root}/web` })
    await hub.start()
  }
})

test('pairing and sign-in over the private origin, without any Tailscale header', async () => {
  const origin = `https://${NAME}:${hub.privateListener!.port}`
  let cookie = ''
  const call = async (pathname: string, json?: unknown) => {
    const reply = await request(pathname, {
      method: json === undefined ? 'GET' : 'POST',
      headers: { origin, ...(cookie && { cookie }), ...(json !== undefined && { 'content-type': 'application/json' }) },
      ...(json !== undefined && { body: JSON.stringify(json) }),
    })
    const setCookie = reply.headers['set-cookie']?.[0]
    if (setCookie) cookie = setCookie.split(';')[0]!
    return { status: reply.status, json: reply.body.length ? JSON.parse(reply.body.toString()) : null }
  }
  expect((await call('/client/state')).status).toBe(401)
  const device = new SoftAuthenticator()
  const code = await hub.store.createPairing('iphone')
  const options = await call('/client/auth/register/options', { code })
  expect(options.json.options.rp.id).toBe(NAME)
  const verified = await call('/client/auth/register/verify', { challengeId: options.json.challengeId, response: device.register(options.json.options, origin) })
  expect(verified.status).toBe(200)
  expect((await call('/client/state')).status).toBe(200)

  // The admin route is never reachable from the private listener.
  const admin = await request('/admin/reload', { method: 'POST', headers: { authorization: `Bearer ${fs.readFileSync(t.paths.adminToken, 'utf8').trim()}` } })
  expect(admin.status).toBe(403)
  // Bots reach the twin API over the private listener too.
  expect((await request('/api/v10/gateway/bot')).status).toBe(401)
})

test('stopping does not wait for devices still connected over the private listener', async () => {
  const WebSocket = (await import('ws')).default
  const origin = `https://${NAME}:${hub.privateListener!.port}`
  const device = new SoftAuthenticator()
  let cookie = ''
  const post = async (pathname: string, json: unknown) => {
    const reply = await request(pathname, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) }, body: JSON.stringify(json) })
    const set = reply.headers['set-cookie']?.[0]
    if (set) cookie = set.split(';')[0]!
    return JSON.parse(reply.body.toString())
  }
  const options = await post('/client/auth/register/options', { code: await hub.store.createPairing('mac') })
  await post('/client/auth/register/verify', { challengeId: options.challengeId, response: device.register(options.options, origin) })
  const ws = new WebSocket(`wss://127.0.0.1:${hub.privateListener!.port}/client/events`, { ca, servername: NAME, headers: { origin, cookie, host: `${NAME}:${hub.privateListener!.port}` } } as ConstructorParameters<typeof WebSocket>[2])
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  const keepAlive = https.request({ host: '127.0.0.1', port: hub.privateListener!.port, method: 'POST', path: '/client/read', ca, servername: NAME, headers: { host: NAME, 'content-length': 100 } })
  keepAlive.on('error', () => {})
  keepAlive.write('{')
  await new Promise((r) => setTimeout(r, 50))
  // On the monotonic clock: a time sync can set the wall clock forward under a test.
  const started = performance.now()
  await hub.stop()
  const took = performance.now() - started
  // The tests below need a hub, whatever this one finds.
  const restored = initHub(t.paths, {})
  hub = new Hub({ paths: t.paths, config: restored, port: 0, webDir: `${t.paths.root}/web` })
  await hub.start()
  // A hub that waits does so for minutes, until the half request times out: a busy computer's second more is not that.
  expect(took).toBeLessThan(10_000)
})

test('bots that come in over the private listener are sent to its TLS gateway', async () => {
  const listenerHost = `${NAME}:${hub.privateListener!.port}`
  const reply = await request('/api/v10/gateway/bot', { headers: { authorization: 'Bot x:y' } })
  expect(reply.status).toBe(401)
  expect(hub.gatewayUrlFor(listenerHost)).toBe(`wss://${listenerHost}/gateway`)
  expect(hub.gatewayUrlFor(`127.0.0.1:${hub.port}`)).toBe(`ws://127.0.0.1:${hub.port}/gateway`)
  expect(hub.gatewayUrlFor('evil.example')).toBeUndefined()
})

// Older Node 22 releases have no tls.setDefaultCACertificates (bots there use NODE_EXTRA_CA_CERTS).
test.skipIf(!('setDefaultCACertificates' in (await import('node:tls')).default))('a remote machine\'s bot works entirely over the private listener (REST, TLS gateway, attachments)', async () => {
  const { default: tls } = await import('node:tls')
  const { Client, GatewayIntentBits } = await import('discord.js')
  const before = tls.getCACertificates('default')
  tls.setDefaultCACertificates([...before, ca.toString()])
  const minted = await hub.store.addBot('remote')
  await hub.reload()
  const base = `https://127.0.0.1:${hub.privateListener!.port}`
  const bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${base}/api`, version: '10' } })
  try {
    const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
    await bot.login(`${minted.clientId}:${minted.secret}`)
    await ready
    expect(bot.ws.gateway).toMatch(new RegExp(`^wss://127\\.0\\.0\\.1:${hub.privateListener!.port}/gateway/?$`))
    expect(bot.guilds.cache.size).toBe(1)
  } finally {
    await bot.destroy()
    tls.setDefaultCACertificates(before)
  }
})

test('the setup page tells each system how its browser takes the certificate, and a phone does not begin with an app it cannot have', () => {
  const page = (userAgent: string, more: object = {}) => {
    const html = enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '192.0.2.4 box.tail1234.ts.net', code: 'ABC123', userAgent, appLink: 'vocorum://pair?c=x', ...more })
    return html.slice(html.indexOf('<h1>'), html.indexOf('<details>'))
  }
  const opens = 'Open in the Vocorum app', CHROME = 'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
  const android = page(CHROME)
  for (const words of ['<h2>Android</h2>', 'href="/vocorum-ca.crt"', 'search for <b>CA certificate</b>', '<b>Install anyway</b>']) expect(android).toContain(words)
  // Whether Android holds the certificate to the hub's names is not known: no promise there.
  for (const words of [opens, 'Firefox', 'Tailscale', 'never for any other site']) expect(android).not.toContain(words)
  expect(page('Mozilla/5.0 (Android 16; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0')).toContain('Open this page in Chrome')
  // It has no hosts file to write a name in.
  const unnamed = page(CHROME, { hostsLine: '192.0.2.4 vocorum.internal' })
  expect(unnamed).toContain('only over Tailscale')
  expect(unnamed).not.toContain('vocorum.internal')
  // An iPhone can have one, which its owner built: after the steps.
  const iphone = page('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)')
  expect(iphone.indexOf(opens)).toBeGreaterThan(iphone.indexOf('Open Vocorum</a>'))
  const windows = page('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { hostsLine: '192.0.2.4 vocorum.internal' })
  for (const words of ['<b>Install Certificate</b>', '<b>Trusted Root Certification Authorities</b>', '<b>Yes</b> to the warning', 'Notepad as administrator', 'never for any other site', '192.0.2.4 vocorum.internal', '\\etc\\hosts']) expect(windows).toContain(words)
  expect(windows.indexOf(opens)).toBeLessThan(windows.indexOf('<h2>Windows</h2>'))
  const linux = page('Mozilla/5.0 (X11; Linux x86_64)', { hostsLine: '192.0.2.4 vocorum.internal' })
  for (const words of ['search for <b>certificates</b>', "echo '192.0.2.4 vocorum.internal' | sudo tee -a /etc/hosts"]) expect(linux).toContain(words)
  for (const all of [android, iphone, windows]) expect(all).not.toContain('<!--')
})

test('the enrolment page wears the app’s Dark and Light, as the device is: their grounds, surfaces, text and accent', () => {
  const html = enrolPage({ appUrl: 'https://x', fingerprint: 'AA', hostsLine: '', code: null })
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'))
  expect(css).toContain('--bg-1:#121214;--bg-2:#1a1a1e')
  expect(css).toMatch(/prefers-color-scheme:light\)\{:root\{--bg-1:#f3f3f4;--bg-2:#fbfbfb/)
  const colours = new Set(css.match(/#[0-9a-f]{6}\b/gi)!.map((c) => c.toLowerCase()))
  // Only the themes' own colours (first-page.browser.test.ts), the button's green, what warns, and the accent as it is read on a tint of itself.
  const theme = new Set([...Object.values(DARK), ...Object.values(LIGHT), '#028449', '#ffc04e', '#945300', '#818bf4', '#4550d8'])
  expect([...colours].filter((c) => !theme.has(c))).toEqual([])
})
