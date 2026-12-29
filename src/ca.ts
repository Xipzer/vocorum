// The hub's own certificate authority, so devices reach it over HTTPS without
// any public CA, ACME or certificate-transparency log. The CA is name
// constrained to the hub's own names and addresses: even a stolen CA key cannot
// sign a certificate for any other site. Uses the openssl CLI.

import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fits } from './last-good.ts'
import { tool } from './platform.ts'
import { writeWhole } from './whole-file.ts'
import { promisify } from 'node:util'

const run = (args: string[]) => promisify(execFile)(tool('openssl'), args, { timeout: 30_000, windowsHide: true })

// Apple caps certificates from user-installed roots at 825 days; stay well under.
const SERVER_DAYS = 397
const RENEW_BEFORE_MS = 30 * 24 * 3600_000

// legacy: the previous CA's server certificate and key, still served to devices
// that trust only that CA (see ensureCa) until it is retired.
export type CaFiles = { dir: string; caKey: string; caCert: string; key: string; cert: string; legacy: { dir: string; caCert: string; key: string; cert: string } }

export function caFiles(dir: string): CaFiles {
  const legacy = path.join(dir, 'legacy')
  return {
    dir,
    caKey: path.join(dir, 'ca.key'),
    caCert: path.join(dir, 'ca.crt'),
    key: path.join(dir, 'server.key'),
    cert: path.join(dir, 'server.crt'),
    legacy: { dir: legacy, caCert: path.join(legacy, 'ca.crt'), key: path.join(legacy, 'server.key'), cert: path.join(legacy, 'server.crt') },
  }
}

export function hasLegacy(files: CaFiles) {
  return fs.existsSync(files.legacy.cert) && fs.existsSync(files.legacy.key) && fits(fs.readFileSync(files.legacy.key), fs.readFileSync(files.legacy.cert))
}

const aside = async (all: string[]) => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (const file of all) if (fs.existsSync(file)) await fs.promises.rename(file, `${file}.old-${stamp}`)
}
const readable = (certFile: string) => { try { return !!new crypto.X509Certificate(fs.readFileSync(certFile)) } catch { return false } }

// Whether a CA's constraints permit every name and address (a DNS constraint
// covers the name and its subdomains; an IP constraint here is always one address).
export async function covers(certFile: string, names: string[], ips: string[]) {
  const permitted = await permittedNames(certFile)
  const stdout = await nameConstraints(certFile)
  const addresses = [...stdout.matchAll(/IP:([0-9a-fA-F.:]+)\//g)].map((m) => m[1]!.toLowerCase())
  return names.every((n) => permitted.some((p) => n.toLowerCase() === p || n.toLowerCase().endsWith(`.${p}`))) && ips.every((ip) => addresses.includes(ip.toLowerCase()))
}

// The certificate's name constraints as openssl prints them. From the full text, not -ext:
// macOS ships LibreSSL, which has no -ext. Once for each certificate: a start asked three times, one
// program after another, and nobody reached the hub by its private address until the last had ended.
const constraints = new Map<string, Promise<string>>()
async function nameConstraints(certFile: string) {
  // At once: waiting for this small file, five times over, let the whole start go first, and all that comes back with it.
  const pem = fs.readFileSync(certFile, 'utf8')
  const known = constraints.get(pem)
  if (known) return known
  const read = run(['x509', '-noout', '-text', '-in', certFile])
    .then(({ stdout }) => /X509v3 Name Constraints[^\n]*\n([\s\S]*?)(?=\n\s*(?:X509v3 |Signature Algorithm|Authority|Subject Key)|$)/.exec(stdout)?.[1] ?? '')
  constraints.set(pem, read)
  read.catch(() => constraints.delete(pem))
  return read
}

// The addresses among ips that the CA's name constraints allow in a certificate.
export async function signableIps(certFile: string, ips: string[]) {
  const stdout = await nameConstraints(certFile)
  const addresses = [...stdout.matchAll(/IP:([0-9a-fA-F.:]+)\//g)].map((m) => m[1]!.toLowerCase())
  return ips.filter((ip) => addresses.includes(ip.toLowerCase()))
}

function ipConstraint(ip: string) {
  return ip.includes(':') ? `IP:${ip}/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff` : `IP:${ip}/255.255.255.255`
}

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vocorum-ca-'))
  try {
    return await fn(dir)
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

// The DNS names a CA's name constraint permits.
export async function permittedNames(certFile: string): Promise<string[]> {
  const stdout = await nameConstraints(certFile)
  return [...stdout.matchAll(/DNS:([^\s,]+)/g)].map((m) => m[1]!.toLowerCase())
}

// Zones private by definition: a constraint to one of them can never cover a public site.
const PRIVATE_ZONES = ['home.arpa', 'internal', 'lan', 'local']

/** An address anyone may be given and sign in at: a public name over https. A bare address is none (no passkey works on
 *  one), nor is a name only his own network knows, which is not to be told elsewhere. */
export function publicSite(url: string | null): boolean {
  if (!url || !URL.canParse(url)) return false
  const { protocol, hostname } = new URL(url)
  return protocol === 'https:' && hostname.includes('.') && !net.isIP(hostname) && ![...PRIVATE_ZONES, 'ts.net', 'localhost'].some((zone) => hostname === zone || hostname.endsWith(`.${zone}`))
}

// Constraint entries broader than the hub's names: a whole zone that may be a
// public suffix (ts.net, co.uk). Older hubs made such CAs.
export async function broadConstraints(certFile: string, names: string[]): Promise<string[]> {
  const wanted = names.map((n) => n.toLowerCase())
  return (await permittedNames(certFile)).filter((entry) => !wanted.includes(entry) && !PRIVATE_ZONES.some((zone) => entry === zone || entry.endsWith(`.${zone}`)))
}

// reissueBroad: replace a CA whose constraint is too broad (the old one is
// kept aside); devices must then install the new profile. Otherwise it only warns.
export async function ensureCa(files: CaFiles, { names, ips, reissueBroad = false }: { names: string[]; ips: string[]; reissueBroad?: boolean }): Promise<{ broad: string[]; reissued: boolean; rotated?: boolean }> {
  // Damaged, and with it its copy (last-good.ts): another is made, or no device would ever come in again.
  if (fs.existsSync(files.caCert) && !readable(files.caCert)) await aside([files.caKey, files.caCert, files.cert, files.key])
  if (fs.existsSync(files.caKey) && fs.existsSync(files.caCert)) {
    // Its key alone is damaged: it signs nothing more. What it has signed serves its devices to the end of its time.
    if (!signs(files)) {
      if (lasts(files, names)) return { broad: [], reissued: false }
      console.error("[vocorum] the key of the hub's certificates is damaged: another is made, and every device has to install the certificate again")
      await aside([files.caKey, files.caCert, files.cert, files.key])
      await createCa(files, { names, ips })
      return { broad: [], reissued: true }
    }
    const broad = await broadConstraints(files.caCert, names)
    // A name the CA may not sign (one was added): a new CA for all of them. Its old
    // server certificate keeps serving the old names, so devices that trust the old CA
    // go on working until "private retire-legacy". A new address alone does not: the
    // hub on another computer keeps its CA, and its certificate names only what the
    // CA may sign (devices reach it by name). See signableIps.
    if (broad.length === 0 && !(await covers(files.caCert, names, []))) {
      if (!hasLegacy(files)) {
        await fs.promises.mkdir(files.legacy.dir, { recursive: true, mode: 0o700 })
        for (const [from, to] of [[files.caCert, files.legacy.caCert], [files.cert, files.legacy.cert], [files.key, files.legacy.key]] as const) if (fs.existsSync(from)) await fs.promises.rename(from, to)
      } else await aside([files.caCert, files.cert, files.key])
      await fs.promises.rm(files.caKey, { force: true })
      await createCa(files, { names, ips })
      return { broad, reissued: true, rotated: true }
    }
    if (broad.length === 0) return { broad, reissued: false }
    if (!reissueBroad) {
      console.warn(`[vocorum] The hub's CA may sign any name under ${broad.join(', ')}. Run "vocorum private setup" again to replace it with one limited to ${names.join(', ')}.`)
      return { broad, reissued: false }
    }
    await aside([files.caKey, files.caCert, files.cert, files.key])
    await createCa(files, { names, ips })
    return { broad, reissued: true }
  }
  await createCa(files, { names, ips })
  return { broad: [], reissued: false }
}

async function createCa(files: CaFiles, { names, ips }: { names: string[]; ips: string[] }) {
  await fs.promises.mkdir(files.dir, { recursive: true, mode: 0o700 })
  // Exactly the hub's own names (a DNS constraint also covers their
  // subdomains) and address: never a whole zone, which could be a public
  // suffix such as ts.net or co.uk.
  const permitted = [...[...new Set(names)].map((name) => `DNS:${name}`), ...ips.map(ipConstraint)].map((entry) => `permitted;${entry}`).join(',')
  const id = crypto.randomBytes(4).toString('hex')
  // In a folder of its own first: openssl writes in place, and a computer that stops in the middle leaves half a key.
  await withTemp(async (tmp) => {
    const [key, cert] = [path.join(tmp, 'ca.key'), path.join(tmp, 'ca.crt')]
    await run([
      'req', '-x509', '-new', '-nodes',
      '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-pkeyopt', 'ec_param_enc:named_curve',
      '-keyout', key, '-out', cert,
      '-days', '3650', '-sha256',
      '-subj', `/CN=Vocorum local CA ${id}`,
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-addext', `nameConstraints=critical,${permitted}`,
    ])
    writeWhole(files.caKey, fs.readFileSync(key))
    writeWhole(files.caCert, fs.readFileSync(cert))
  })
}

const signs = (files: CaFiles) => fits(fs.readFileSync(files.caKey), fs.readFileSync(files.caCert))

/** The server certificate is whole, of this CA, in its time, and has these names, by which devices come: enough where no other
 *  can be signed. */
function lasts(files: CaFiles, names: string[]) {
  if (!fs.existsSync(files.cert) || !fs.existsSync(files.key) || !fits(fs.readFileSync(files.key), fs.readFileSync(files.cert))) return false
  const cert = new crypto.X509Certificate(fs.readFileSync(files.cert)), now = Date.now()
  const have = (cert.subjectAltName ?? '').toLowerCase().split(', ')
  return cert.checkIssued(new crypto.X509Certificate(fs.readFileSync(files.caCert))) && new Date(cert.validFrom).getTime() <= now && now < new Date(cert.validTo).getTime()
    && names.every((name) => have.includes(`dns:${name.toLowerCase()}`))
}

/** The server certificate is whole, of this CA, for just these names and addresses, and not close to its end. */
function serves(files: CaFiles, { names, ips }: { names: string[]; ips: string[] }) {
  if (!fs.existsSync(files.cert) || !fs.existsSync(files.key) || !fits(fs.readFileSync(files.key), fs.readFileSync(files.cert))) return false
  const want = [...names.map((n) => `DNS:${n}`), ...ips.map((ip) => `IP Address:${ip}`)].map((s) => s.toLowerCase()).sort().join(',')
  const cert = new crypto.X509Certificate(fs.readFileSync(files.cert))
  const have = (cert.subjectAltName ?? '').split(', ').map((s) => s.toLowerCase()).sort().join(',')
  const ca = new crypto.X509Certificate(fs.readFileSync(files.caCert)), now = Date.now()
  // Not valid yet: made while the clock was ahead. No device takes it, and it would stand until its last weeks. But a clock
  // from before the CA is itself the wrong one: one made by it could have run out by the time the clock is right again.
  const ahead = new Date(cert.validFrom).getTime() > now && new Date(ca.validFrom).getTime() <= now
  const fresh = new Date(cert.validTo).getTime() - now > RENEW_BEFORE_MS && !ahead
  return fresh && cert.checkIssued(ca) && have === want
}

// Issues or renews the server certificate when missing, close to expiry, or
// when the names or addresses changed.
export async function ensureServerCert(files: CaFiles, { names, ips }: { names: string[]; ips: string[] }) {
  if (serves(files, { names, ips }) || (!signs(files) && lasts(files, names))) return false
  await withTemp(async (tmp) => {
    const csr = path.join(tmp, 'server.csr'), key = path.join(tmp, 'server.key'), cert = path.join(tmp, 'server.crt')
    const ext = path.join(tmp, 'ext.cnf')
    const san = [...names.map((n) => `DNS:${n}`), ...ips.map((ip) => `IP:${ip}`)].join(',')
    await fs.promises.writeFile(ext, `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=${san}\n`)
    await run(['req', '-new', '-nodes', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-pkeyopt', 'ec_param_enc:named_curve', '-keyout', key, '-out', csr, '-subj', `/CN=${names[0] ?? ips[0]}`])
    // The serial's file by name: a Mac's openssl cuts the CA's path at its first dot, and left ~/.srl behind.
    await run(['x509', '-req', '-in', csr, '-CA', files.caCert, '-CAkey', files.caKey, '-CAcreateserial', '-CAserial', path.join(tmp, 'ca.srl'), '-out', cert, '-days', String(SERVER_DAYS), '-sha256', '-extfile', ext])
    writeWhole(files.key, fs.readFileSync(key))
    writeWhole(files.cert, fs.readFileSync(cert))
  })
  return true
}

export function fingerprint(certFile: string) {
  return new crypto.X509Certificate(fs.readFileSync(certFile)).fingerprint256
}

export function certDer(certFile: string) {
  return new crypto.X509Certificate(fs.readFileSync(certFile)).raw
}
