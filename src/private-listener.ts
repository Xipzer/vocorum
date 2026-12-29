// Remote access without trusting the transport: an HTTPS listener on one
// private address (a WireGuard or tailnet IP, never a wildcard), with a
// certificate from the hub's own CA, DNS-over-HTTPS answers for the hub's
// names, and a plain-HTTP enrolment page that only hands out the CA profile.
// Connections from outside the allowed networks are dropped before TLS.

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import { KEEP_ALIVE_MS, trackRequests, type RequestsInFlight } from 'discord-digital-twin/src'
import net from 'node:net'
import { createSecureContext, type SecureContext } from 'node:tls'
import { EventEmitter } from 'node:events'
import { paced } from './paced.ts'
import type { Duplex } from 'node:stream'
import { tailscale, WINDOWS } from './platform.ts'
import type { Download } from './app-releases.ts'
import { HttpError } from './auth.ts'
import { caFiles, certDer, ensureCa, ensureServerCert, fingerprint, hasLegacy, signableIps, type CaFiles } from './ca.ts'
import type { PrivateListenerConfig } from './config.ts'
import { codeOverPage, firstPage, REFUSAL_HEADERS } from './first-page.ts'
import { listenAt } from './open-door.ts'
import { carriesPeers, peerOf } from './own-door.ts'
import { archOf, downloadLabel, filesFor, isAppImage } from './app-download-label.ts'
import { AT_ONCE, HELD_MB, WIDE, wideUploads } from './upload-window.ts'

const WILDCARD = new Set(['0.0.0.0', '::', '', '*'])
const RETRY_MS = 5000
const CERT_AGAIN_MS = 60_000
// How long what Tailscale said about an address is good for.
const WHOIS_MS = 60_000
// And how long it is kept while Tailscale does not answer: a device taken off the tailnet meanwhile comes in no longer.
const WHOIS_KEPT_MS = 10 * 60_000

// VOCORUM_DEBUG_PRIVATE=1: one line per connection, request and DNS question,
// for finding out why a device does not get through.
const debug = process.env['VOCORUM_DEBUG_PRIVATE'] ? (line: string) => console.log(`[private] ${line}`) : () => {}

// By the hub's name a browser sends the cookies of every web app at its other ports along. Node's own room for all headers, 16 KB or 128
// of them, is less than one app with a long sign-in leaves, and past it the page and its socket would stay shut.
const COOKIES_OF_ALL = { maxHeaderSize: 256 * 1024, maxHeaderListPairs: 1000 }

// The path of a request target, or null when it cannot be parsed.
function pathOf(url: string | undefined) {
  try {
    return new URL(url ?? '/', 'https://x').pathname
  } catch {
    return null
  }
}

function describeQuery(query: Buffer) {
  const labels: string[] = []
  let offset = 12
  while (offset < query.length && query[offset]) {
    labels.push(query.subarray(offset + 1, offset + 1 + query[offset]!).toString('ascii'))
    offset += query[offset]! + 1
  }
  return `${labels.join('.')} type ${query.length >= offset + 3 ? query.readUInt16BE(offset + 1) : '?'}`
}

export function assertSpecificAddress(address: string) {
  if (WILDCARD.has(address) || !net.isIP(address)) throw new Error(`The private listener needs one specific IP address (got "${address}")`)
}

// --- CIDR matching (IPv4, IPv6 and IPv4-mapped IPv6)

function toBigInt(ip: string): { v: bigint; bits: number } | null {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) ip = mapped[1]!
  if (net.isIPv4(ip)) return { v: ip.split('.').reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n), bits: 32 }
  if (!net.isIPv6(ip)) return null
  const [head = '', tail = ''] = ip.split('::')
  const parse = (part: string) => (part ? part.split(':') : [])
  const h = parse(head)
  const t = parse(tail)
  const groups = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h
  return { v: groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n), bits: 128 }
}

export function inCidr(ip: string, cidr: string): boolean {
  const [base = '', prefixText] = cidr.split('/')
  const a = toBigInt(ip)
  const b = toBigInt(base)
  if (!a || !b || a.bits !== b.bits) return false
  const prefix = prefixText === undefined ? b.bits : Number(prefixText)
  const shift = BigInt(b.bits - prefix)
  return a.v >> shift === b.v >> shift
}

// --- DNS over HTTPS (RFC 8484), A records for the hub's own names only

export function answerDns(query: Buffer, records: Map<string, string>, zones: string[]): Buffer {
  if (query.length < 12) throw new Error('short query')
  let offset = 12
  const labels: string[] = []
  for (;;) {
    const length = query[offset]
    if (length === undefined) throw new Error('bad name')
    offset++
    if (length === 0) break
    labels.push(query.subarray(offset, offset + length).toString('ascii'))
    offset += length
  }
  const qtype = query.readUInt16BE(offset)
  const question = query.subarray(12, offset + 4)
  const name = labels.join('.').toLowerCase()
  const ip = records.get(name)
  const inZone = zones.some((zone) => name === zone || name.endsWith(`.${zone}`))
  // REFUSED outside our zones, NXDOMAIN for unknown names inside them.
  const rcode = ip ? 0 : inZone ? 3 : 5
  const answers = ip && qtype === 1 && net.isIPv4(ip) ? [ip] : ip && qtype === 28 && net.isIPv6(ip) ? [ip] : []
  const header = Buffer.alloc(12)
  header.writeUInt16BE(query.readUInt16BE(0), 0)
  header.writeUInt16BE(0x8400 | (query.readUInt16BE(2) & 0x0100) | rcode, 2)
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(answers.length, 6)
  const records_ = answers.map((addr) => {
    const rdata = net.isIPv4(addr) ? Buffer.from(addr.split('.').map(Number)) : Buffer.from(toBigInt(addr)!.v.toString(16).padStart(32, '0'), 'hex')
    const rr = Buffer.alloc(12)
    rr.writeUInt16BE(0xc00c, 0)
    rr.writeUInt16BE(qtype, 2)
    rr.writeUInt16BE(1, 4)
    rr.writeUInt32BE(300, 6)
    rr.writeUInt16BE(rdata.length, 10)
    return Buffer.concat([rr, rdata])
  })
  return Buffer.concat([header, question, ...records_])
}

// --- Apple configuration profile: trust the CA, resolve the hub's zone over DoH

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const uuidFrom = (seed: string) => {
  const h = crypto.createHash('sha256').update(seed).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase()
}

// dns: false gives a certificate-only profile for macOS, where System Settings
// rejects the DNS payload ("The VPN service could not be created") and with it
// the whole profile. Macs map the name in /etc/hosts instead.
export function mobileconfig({ caDer, address, port, zones, dns = true }: { caDer: Buffer; address: string; port: number; zones: string[]; dns?: boolean }) {
  const id = crypto.createHash('sha256').update(caDer).digest('hex').slice(0, 12) + (dns ? '' : '.mac')
  const host = address.includes(':') ? `[${address}]` : address
  const strings = (items: string[]) => `<array>${items.map((item) => `<string>${xml(item)}</string>`).join('')}</array>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.security.root</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>local.vocorum.${id}.ca</string>
      <key>PayloadUUID</key><string>${uuidFrom(`${id}ca`)}</string>
      <key>PayloadDisplayName</key><string>Vocorum CA</string>
      <key>PayloadCertificateFileName</key><string>vocorum-ca.cer</string>
      <key>PayloadContent</key><data>${caDer.toString('base64')}</data>
    </dict>${dns ? `
    <dict>
      <key>PayloadType</key><string>com.apple.dnsSettings.managed</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>local.vocorum.${id}.dns</string>
      <key>PayloadUUID</key><string>${uuidFrom(`${id}dns`)}</string>
      <key>PayloadDisplayName</key><string>Vocorum names</string>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key><string>HTTPS</string>
        <key>ServerURL</key><string>https://${host}:${port}/dns-query</string>
        <key>ServerAddresses</key>${strings([address])}
        <key>SupplementalMatchDomains</key>${strings(zones)}
      </dict>
    </dict>` : ''}
  </array>
  <key>PayloadDisplayName</key><string>Vocorum${dns ? '' : ' (Mac)'}</string>
  <key>PayloadDescription</key><string>Trusts this Vocorum hub's own certificate authority (limited to its own names)${dns ? ' and resolves its names over encrypted DNS' : ''}.</string>
  <key>PayloadIdentifier</key><string>local.vocorum.${id}</string>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${uuidFrom(id)}</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadRemovalDisallowed</key><false/>
</dict>
</plist>
`
}

// A green tick served by the TLS listener: as an image on the setup page it only
// shows once the hub's name resolves and its certificate is trusted.
const OK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="10" fill="#23a55a"/><path d="M5.5 10.5l3 3 6-7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'

type Platform = 'ios' | 'android' | 'mac' | 'windows' | 'linux'
// The device the page is opened on goes first; the others fold away below it.
function platformOf(userAgent: string): Platform {
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'ios'
  // iPadOS asks for desktop pages as a Mac; only a real Mac lacks touch, which a page
  // without scripts cannot see, so both get the Mac steps, which also work on an iPad.
  if (/Macintosh/.test(userAgent)) return 'mac'
  return /Android/.test(userAgent) ? 'android' : /Windows/.test(userAgent) ? 'windows' : 'linux'
}

// What this page has beside the picture (first-page.ts): the ways on as rows of cards, each step with its number, as in the app.
export const ENROL_CSS = `
:root{--step:#818bf4}
@media (prefers-color-scheme:light){:root{--step:#4550d8}}
h1{margin-bottom:20px}
.sub{margin:8px 0 0}
h2{margin:28px 0 8px;font-weight:400;font-size:16px;line-height:20px;color:var(--text-muted)}
h2+.sub{margin:0 0 12px;text-align:left}
ol,ul{list-style:none;margin:0;padding:0;border-radius:12px;background:var(--group);overflow:hidden;counter-reset:step}
li{counter-increment:step;position:relative;min-height:56px;padding:17px 16px 17px 56px}
li::before{content:counter(step);position:absolute;left:12px;top:12px;width:32px;height:32px;border-radius:8px;background:rgb(88 101 242/.18);color:var(--step);font-weight:600;font-size:14px;line-height:32px;text-align:center}
li+li::after{content:"";position:absolute;inset:0 0 auto 56px;height:1px;background:var(--group-line)}
li>.sub{display:block;margin-top:6px;text-align:left}
li>.button{margin:-9px -8px 0 0}
li>.button:last-child{margin-bottom:-9px}
.fine{margin:20px 0 0;color:var(--text-muted);font-size:14px;line-height:18px}
.fine .cmd{margin:8px 0}
.check{display:flex;align-items:center;gap:12px;min-height:56px;margin:8px 0 0;padding:8px 16px 8px 18px;border-radius:12px;background:var(--group);color:var(--text-muted);font-size:14px;line-height:18px}
.dot{flex:none;width:20px;height:20px;border-radius:50%;background:var(--group-line);position:relative}
.dot .ok{position:absolute;inset:0}
.code{margin:8px 0 0;padding:12px;border-radius:8px;background:var(--field-bg);box-shadow:inset 0 0 0 1px var(--line-raised);font:600 20px/24px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em;color:var(--text-strong);text-align:center}
.lead{margin-bottom:28px;padding-bottom:28px;border-bottom:1px solid var(--line-raised)}
.lead h2{margin-top:0}
ul li{padding-left:16px}
ul li::before{display:none}
ul li+li::after{left:16px}
details{margin-top:28px;border-radius:12px;background:var(--group)}
summary{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;padding:8px 16px;list-style:none;cursor:pointer;font-weight:500}
summary::-webkit-details-marker{display:none}
summary::after{content:"";flex:none;width:8px;height:8px;border:solid var(--text-muted);border-width:2px 2px 0 0;transform:rotate(45deg)}
details[open] summary::after{transform:rotate(135deg)}
details h2{margin:16px 16px 0}
`

export type Installer = { platform: string; version: string; file: string; size: number; sha256: string }

const SYSTEMS: Record<string, string> = { windows: 'Windows', darwin: 'macOS', linux: 'Linux' }

// The desktop apps, for someone holding a valid pairing code.
const BUNDLES: Record<string, string> = { appimage: 'AppImage', deb: '.deb', rpm: '.rpm', nsis: 'installer', msi: '.msi', app: 'app' }

function installersSection(code: string, installers: Installer[], userAgent: string) {
  if (installers.length === 0) return ''
  const row = (i: Installer) => {
    const [system = '', , bundle] = i.platform.split('-')
    const arch = archOf(i.platform, i.file)
    const kind = bundle ? `, ${BUNDLES[bundle] ?? bundle}` : ''
    return `<li><a href="/app/${code}/${encodeURIComponent(i.file)}">${xml(SYSTEMS[system] ?? system)} (${xml(arch)})${xml(kind)}, version ${xml(i.version)}</a> <span class="sub">${(i.size / 1_048_576).toFixed(1)} MB</span><code class="cmd">SHA-256 ${i.sha256}</code></li>`
  }
  return `<h2>Or install the app</h2><p class="sub">Downloads work while your pairing code is valid. Check the SHA&#8209;256 after downloading if you like.</p><ul>${[...new Set(installers.map((i) => i.platform.split('-')[0]!))].flatMap((system) => filesFor(installers, system, userAgent)).map(row).join('')}</ul>`
}

// The app for the visitor's own computer, first on the page (Native app first): its system's files,
// then Open in the app; a Mac file for one chip only beside another, the one for every Mac first.
// Not signed yet: each system's one step to open an app from outside its store is said here.
export function systemOf(userAgent: string): 'windows' | 'darwin' | 'linux' | null {
  if (/iPhone|iPad|iPod|Android/.test(userAgent)) return null
  if (/Windows/.test(userAgent)) return 'windows'
  if (/Macintosh/.test(userAgent)) return 'darwin'
  if (/Linux|X11|CrOS/.test(userAgent)) return 'linux'
  return null
}
// Where the steps for a browser that takes no certificate of ours have one more.
const FIREFOX = '<!--firefox-->'
// Its app may be on a hub of its own, and holds one hub: such a guest is told to stay in the browser.
const OWN_HUB = 'Is your app on a Vocorum of your own already? Then use a browser: follow the steps'
function appFirst(code: string, installers: Download[], userAgent: string, appLink: string | null, guest: boolean) {
  const system = systemOf(userAgent)
  const mine = filesFor(installers, system, userAgent)
  if (!mine.length) return ''
  const label = (i: Download) => `Download for ${downloadLabel(i.platform, i.file)}`
  const buttons = mine.map((i) => `<li><a class="button" href="${xml(i.url ?? `/app/${code}/${encodeURIComponent(i.file)}`)}">${xml(label(i))}</a>${i.version && i.size ? `<span class="sub">Version ${xml(i.version)}, ${(i.size / 1_048_576).toFixed(0)} MB</span>` : ''}</li>`).join('')
  const which = system === 'darwin' && mine.length > 1 ? '<li>Not sure which? Apple menu, <b>About This Mac</b>: a line called Chip means Apple Silicon, Processor means Intel.</li>' : ''
  const unsigned = system === 'darwin' ? '<li>Open it. If macOS says it cannot check the app, open System Settings, Privacy and Security, and choose <b>Open Anyway</b>.</li>'
    : system === 'windows' ? '<li>Open it. If Windows says it protected your PC, choose <b>More info</b>, then <b>Run anyway</b>.</li>' : '<li>Open it.</li>'
  const open = appLink ? `<li><a class="button" href="${xml(appLink)}">Open in the Vocorum app</a><span class="sub">The app adds this device in one step.</span></li>` : ''
  const byHand = appLink && mine.some(isAppImage) ? `<li>With the AppImage, paste this link under <b>Enter code</b> in the app:<code class="cmd">${xml(appLink)}</code></li>` : ''
  return `<div class="lead"><h2>Get the Vocorum app</h2><ol>${buttons}${which}${unsigned}${open}${byHand}</ol><p class="sub">${guest ? `${OWN_HUB} below.` : 'Or use a browser instead: follow the steps below.'}</p></div>`
}

// A Tailscale name resolves on every device of the tailnet by itself: no hosts file, no DNS profile.
const tailnetName = (name: string) => name.endsWith('.ts.net')

// The tick is asked for again while he sets the device up: he comes back to this page from the
// system's settings, and a picture that failed before the certificate was trusted stays failed.
const TICKS = `(function(){var all=[].slice.call(document.querySelectorAll('.ok')),n=0
function ask(){if(document.hidden)return;all.forEach(function(i){if(!i.ok)i.src=i.at+'?'+(++n)})}
all.forEach(function(i){i.at=i.src;i.style.visibility='hidden';i.onload=function(){i.ok=true;i.style.visibility=''}})
ask();setInterval(ask,3000);document.addEventListener('visibilitychange',ask);addEventListener('pageshow',ask)})()`
export const TICKS_CSP = `'sha256-${crypto.createHash('sha256').update(TICKS).digest('base64')}'`

export function enrolPage({ appUrl, fingerprint: fp, hostsLine, code, userAgent = '', installers = [], downloads, appLink = null, guest = false, trusted = false }: { /** Its certificate is one that browsers know: nothing to install. */ trusted?: boolean; appUrl: string; fingerprint: string; hostsLine: string; code: string | null; userAgent?: string; installers?: Installer[]; /** What the app is installed from (app-releases.ts downloads); the hub's installers when absent. */ downloads?: Download[]; appLink?: string | null; guest?: boolean }) {
  const named = tailnetName(hostsLine.split(' ')[1] ?? '')
  const tick = `<img class="ok" src="${xml(appUrl)}/setup/ok.svg" alt="" width="20" height="20">`
  const check = `<p class="check"><span class="dot">${tick}</span>A green tick here means this device now trusts the hub.</p>`
  const openApp = code ? `${appUrl}/#pair=${code}` : appUrl
  const terminal = named ? '' : `<li>In Terminal, map the hub's name:<code class="cmd">echo '${xml(hostsLine)}' | sudo tee -a /etc/hosts</code></li>\n`
  const get = '<li><a class="button" href="/vocorum-ca.crt">Download the certificate</a></li>'
  const steps: Record<Platform, { title: string; body: string }> = {
    ios: {
      title: 'iPhone and iPad',
      body: `<ol>
<li><a class="button" href="/vocorum.mobileconfig">Download the profile</a></li>
<li>Open Settings, tap <b>Profile Downloaded</b>, then <b>Install</b>.</li>
<li>Settings, General, About, <b>Certificate Trust Settings</b>: turn on <b>Vocorum CA</b>.</li>
${named ? '' : '<li>Settings, General, VPN, DNS and Device Management, <b>DNS</b>: choose <b>Vocorum names</b>.</li>\n'}</ol>${check}`,
    },
    mac: {
      title: 'Mac',
      body: `<ol>
<li><a class="button" href="/vocorum-mac.mobileconfig">Download the profile</a></li>
<li>Open System Settings, General, <b>Device Management</b>, and install it. If Safari still warns, open Keychain Access, find <b>Vocorum CA</b> and set it to <b>Always Trust</b>.</li>
${terminal}</ol>${check}`,
    },
    // Every maker has the installer somewhere else in Settings, and all of them find it by this name.
    android: {
      title: 'Android',
      body: `<ol>
${named ? '' : '<li>Android reaches this hub by its name only over Tailscale. Ask its owner for that first.</li>\n'}${FIREFOX}${get}
<li>Open Settings, search for <b>CA certificate</b> and tap it. Then tap <b>Install anyway</b>.</li>
<li>Choose <b>vocorum-ca.crt</b> among your downloads.</li>
</ol>${check}`,
    },
    windows: {
      title: 'Windows',
      body: `<ol>
${get}
<li>Open it and press <b>Install Certificate</b>, then <b>Next</b>.</li>
<li>Choose <b>Place all certificates in the following store</b>, press <b>Browse</b> and pick <b>Trusted Root Certification Authorities</b>.</li>
<li>Then <b>Next</b>, <b>Finish</b>, and <b>Yes</b> to the warning.</li>
${named ? '' : `<li>Open Notepad as administrator, and in it <b>C:\\Windows\\System32\\drivers\\etc\\hosts</b>. Add this line and save:<code class="cmd">${xml(hostsLine)}</code></li>\n`}</ol>${check}`,
    },
    linux: {
      title: 'Linux',
      body: `<ol>
${get}
<li>In your browser's settings, search for <b>certificates</b> and import it as an authority that may identify websites.</li>
${terminal}</ol>${check}`,
    },
  }
  const side = (agent: string) => {
    const mine = platformOf(agent)
    const first = code ? appFirst(code, downloads ?? installers, agent, appLink, guest) : ''
    // An iPhone's app is one somebody built himself, and Android has none: a button that does nothing is not where a phone begins.
    const phone = mine === 'ios' || mine === 'android'
    const opens = (say: string) => (appLink ? `<a class="button" href="${xml(appLink)}">Open in the Vocorum app</a><p class="sub">${say}</p>` : '')
    const others = (Object.keys(steps) as Platform[]).filter((p) => p !== mine)
    const section = (p: Platform) => `<h2>${steps[p].title}</h2>${steps[p].body.replace(FIREFOX, p === mine && /Firefox/.test(agent) ? '<li>Open this page in Chrome: Firefox does not take the hub\'s certificate on Android.</li>\n' : '')}`
    let buttons = 0
    return `<h1>Set up this device</h1>
${first || (appLink && !phone ? `<div class="lead">${opens(`With the app on this device, that is all: it adds this device in one step. ${guest ? `${OWN_HUB} below.` : 'To use a browser instead, follow the steps below.'}`)}</div>` : '')}<p class="sub">Once per device. Then you sign in with a passkey.</p>
${trusted ? '' : `<p class="fine">Before you install anything, check that this hub certificate fingerprint matches the one the hub's owner gave you:<code class="cmd">${xml(fp)}</code>${mine === 'android' ? '' : "The certificate can only vouch for this hub's own names, never for any other site."}</p>
${section(mine)}
<h2>Then</h2>
`}${code ? `<a class="button" href="${xml(openApp)}">Open Vocorum</a><p class="code">${code}</p><p class="sub">Your pairing code is filled in. Create the passkey when asked.</p>` : `<a class="button" href="${xml(appUrl)}">Open Vocorum</a><p class="sub">Choose <b>Pair this device</b>, enter the code from the hub, and create the passkey.</p>`}
${mine === 'ios' && appLink ? `<h2>With the Vocorum app on this device</h2>${opens(`It adds this device in one step.${guest ? ` ${OWN_HUB} above.` : ''}`)}` : ''}${code ? installersSection(code, installers, agent) : ''}
${trusted ? '' : `<details><summary>Setting up a different kind of device</summary>${others.map(section).join('')}</details>`}`
    // One green button, the first to press; what comes after it is grey.
    .replace(/class="button"/g, (it) => (buttons++ ? 'class="button second"' : it))
  }
  return firstPage({ title: 'Set up Vocorum', userAgent, named: true, css: ENROL_CSS, side, end: `<script>${TICKS}</script>` })
}

// --- the listener

type Server = http.Server | https.Server | http2.Http2SecureServer

// An HTTP/2 request names its host in :authority; Node sets Host only for HTTP/1.1. The hub's
// handlers read Host (which names are ours, the origin a passkey is for, the gateway a bot is
// sent to), some from the raw headers, so it is filled in here for both.
function withHost(req: http.IncomingMessage) {
  const authority = req.headers[':authority']
  if (req.headers.host !== undefined || typeof authority !== 'string') return
  req.headers.host = authority
  req.rawHeaders.push('host', authority)
}

// Whose device it is is said at the hub's own door, never by the request itself.
function asSaid(req: http.IncomingMessage) {
  if (peerOf(req.socket)) for (const name of Object.keys(req.headers)) if (name.startsWith('tailscale-')) delete req.headers[name]
}

export class PrivateListener {
  readonly files: CaFiles
  private servers: Server[] = []
  // Servers waiting for the address to exist (after a boot, before the tailnet is up).
  private unbound: Array<{ server: Server; port: number }> = []
  private retry: NodeJS.Timeout | null = null
  private waiting = false
  // Set once the servers have stopped listening (pause): resolves when their connections are gone.
  private closed: Promise<void[]> | null = null
  // What each server is answering right now, for a stop to wait for.
  private requests: RequestsInFlight[] = []
  // Every accepted socket, upgraded WebSockets included: close() would wait for them.
  private open = new Set<net.Socket>()
  // HTTP/2 connections, closed gracefully on a stop: no new requests, the ones in flight answered.
  private sessions = new Set<http2.ServerHttp2Session>()
  // Requests that arrived here. Not by socket: an HTTP/2 request's socket is a stand-in object.
  private mine = new WeakSet<object>()
  // The same listener on this computer's loopback, for a Vocorum app on the hub's own computer
  // (and the Windows side of a WSL hub, which reaches WSL's loopback but not its tailnet
  // address). It adds no way in: loopback already reaches the hub, and these connections
  // need a paired device like any other on this listener.
  private loopback: net.Server[] = []
  private viaLoopback = new WeakSet<net.Socket>()
  private whoisCache = new Map<string, { login: string | null; at: number; said: number }>()
  private whoisAsked = new Map<string, Promise<string | null>>()

  constructor(
    readonly config: PrivateListenerConfig,
    caDir: string,
    private readonly hooks: {
      attach(server: EventEmitter): void
      tailscaleLogins(): Map<string, string>
      // The app installers, for a valid pairing code (wrong codes count like pairing): null when the code is not valid.
      installers?(code: string, peer: string): Promise<Installer[] | null>
      // What the app is installed from, first on the setup page (for a valid code).
      downloads?(): Download[]
      // The code is for somebody else than the hub's owner: his app may be on a hub of his own.
      forGuest?(code: string): Promise<boolean>
      sendInstaller?(req: http.IncomingMessage, res: http.ServerResponse, file: string): boolean
      /** What another computer of the owner opens to join; null: not at this address. */
      addPage?(userAgent: string): { html: string; policy: string } | null
      // Where `config.own` says so: the hub's own device in Tailscale, which listens in place of this computer.
      own?: { listen(server: net.Server, port: number): Promise<void>; close(port: number): void; reaches(): boolean }
    },
  ) {
    assertSpecificAddress(config.address)
    this.files = caFiles(caDir)
  }

  get appOrigins() {
    return [...this.config.names.map((name) => `https://${name}:${this.port}`), ...(this.trusted ? [this.trusted.origin] : [])]
  }

  get port() {
    const address = this.servers[0]?.address()
    return address && typeof address === 'object' ? address.port : this.config.port
  }

  get httpPort() {
    const address = this.servers[1]?.address()
    return address && typeof address === 'object' ? address.port : this.config.httpPort
  }

  // The name people see for this hub: a Tailscale machine name without its tailnet, else the first name.
  get shortName() {
    const name = this.config.names[0] ?? this.config.address
    return tailnetName(name) ? name.split('.')[0]! : name
  }

  // Where a device goes with a pairing code. setup: the setup page, which leads to the app and keeps
  // the browser steps; it also carries what the app's own scanner needs to check this hub. app: the
  // app's own link. Both null without the plain setup port.
  pairingLinks(code: string) {
    const http = this.httpPort
    if (http === null) return { setup: null, app: null }
    const host = this.config.address.includes(':') ? `[${this.config.address}]` : this.config.address
    const name = this.config.names[0] ?? this.config.address
    const fp = fingerprint(this.files.caCert).replace(/:/g, '').toLowerCase()
    return {
      setup: `http://${host}:${http}/?${new URLSearchParams({ code, h: name, p: String(this.port), fp })}`,
      app: `vocorum://pair?${new URLSearchParams({ h: name, a: this.config.address, p: String(this.port), hp: String(http), fp, c: code })}`,
    }
  }

  // The names the hub answers DNS for (and devices send to it): only its own,
  // and never a Tailscale name (*.ts.net), which Tailscale itself resolves.
  get zones() {
    return [...new Set(this.config.names.map((name) => name.toLowerCase()).filter((name) => !name.endsWith('.ts.net')))]
  }

  // Requests that arrived on this listener (not loopback).
  owns(req: http.IncomingMessage) {
    return this.mine.has(req)
  }

  /** Of those, one from this computer itself: from the address it came to, loopback or its own. */
  fromHere(req: http.IncomingMessage) {
    if (peerOf(req.socket)) return false
    const { remoteAddress, localAddress } = req.socket
    return this.mine.has(req) && remoteAddress !== undefined && remoteAddress === localAddress
  }

  private allowed(socket: net.Socket) {
    if (this.viaLoopback.has(socket)) return true
    const ip = socket.remoteAddress ?? ''
    return this.config.allowedCidrs.some((cidr) => inCidr(ip, cidr))
  }

  private guard(server: net.Server) {
    server.on('connection', (socket: net.Socket) => {
      debug(`connection from ${socket.remoteAddress} on ${socket.localPort}${this.allowed(socket) ? '' : ' (refused)'}`)
      if (!this.allowed(socket)) return socket.destroy()
      this.open.add(socket)
      const from = socket.remoteAddress, began = performance.now()
      socket.once('close', () => {
        this.open.delete(socket)
        // One that never became a request leaves no other trace: some hundred bytes are a hello without an answer.
        debug(`connection from ${from} closed after ${Math.round((performance.now() - began) / 100) / 10} s, ${socket.bytesRead} bytes in, ${socket.bytesWritten} out`)
      })
    })
  }

  // The certificates looked through, at the top of the hub's start, beside the rest. It is many short waits, and each gives
  // way to all that comes back to the hub in its first second: asked for in start(), they kept this address closed for a
  // second and more after the loopback was open.
  private ready: ReturnType<PrivateListener['prepare']> | null = null
  prepareAhead() {
    this.ready = this.prepare()
    // Told in start(), as always.
    this.ready.catch(() => {})
  }

  async prepare({ reissueBroad = false } = {}) {
    const ips = [this.config.address]
    const ca = await ensureCa(this.files, { names: this.config.names, ips, reissueBroad })
    // A hub restored on a computer with another address keeps its CA: the certificate then
    // carries its names only, which is how devices reach it.
    await ensureServerCert(this.files, { names: this.config.names, ips: await signableIps(this.files.caCert, ips) })
    return ca
  }

  async start(): Promise<void> {
    const ready = this.ready ?? this.prepare()
    this.ready = null
    // Without a certificate no other device comes in. The hub is there for this computer and its agents, and tries again.
    const failed = await ready.then(() => null, (error: Error) => error)
    if (failed) {
      if (!this.waiting) console.error(`[private] other devices cannot connect: ${failed.message.trim()}. Trying again every minute`)
      this.waiting = true
      this.retry = setTimeout(() => void this.start().catch((e) => console.error('[private] could not listen:', e)), CERT_AGAIN_MS)
      return void this.retry.unref()
    }
    const current = { key: fs.readFileSync(this.files.key), cert: fs.readFileSync(this.files.cert) }
    // After a CA change the old certificate still answers for its other names and
    // for connections without a name, so devices that trust only the old CA keep
    // working. Never for the app's own name (names[0]: what new pairings use and
    // what the pairing link's fingerprint is for), and by address only while the
    // old certificate still has the hub's current address.
    let options: https.ServerOptions = { ...current, minVersion: 'TLSv1.2' }
    if (hasLegacy(this.files)) {
      const legacy = { key: fs.readFileSync(this.files.legacy.key), cert: fs.readFileSync(this.files.legacy.cert) }
      const sans = (new crypto.X509Certificate(legacy.cert).subjectAltName ?? '').split(', ')
      const primary = (this.config.names[0] ?? '').toLowerCase()
      const legacyNames = new Set(sans.filter((s) => s.startsWith('DNS:')).map((s) => s.slice(4).toLowerCase()).filter((name) => name !== primary))
      const legacyByAddress = sans.includes(`IP Address:${this.config.address}`)
      const contexts = { legacy: createSecureContext({ ...legacy, minVersion: 'TLSv1.2' }), current: createSecureContext({ ...current, minVersion: 'TLSv1.2' }) }
      options = { ...(legacyByAddress ? legacy : current), minVersion: 'TLSv1.2', SNICallback: (name, done) => done(null, legacyNames.has(name.toLowerCase()) ? contexts.legacy : contexts.current) }
    }
    const tls = this.front(options)
    this.unbound.push({ server: tls, port: this.config.port })
    if (this.config.httpPort !== null) {
      const plain = http.createServer({ keepAliveTimeout: KEEP_ALIVE_MS }, (req, res) => {
        this.enrol(req, res).catch((error: { status?: number }) => {
          if (!res.headersSent) res.writeHead(typeof error?.status === 'number' ? error.status : 500).end()
        })
      })
      this.guard(plain)
      this.unbound.push({ server: plain, port: this.config.httpPort ?? 0 })
    }
    const servers = [...this.unbound]
    await this.bind()
    if (!['127.0.0.1', '::1'].includes(this.config.address)) await this.onLoopback(servers)
  }

  // One way in for the apps and pages, with this certificate.
  private front(options: https.ServerOptions) {
    // HTTP/2 for the apps that offer it in ALPN, HTTP/1.1 for everything else (WebSockets too).
    // The compatibility request and response stand in for http's, so every handler is the same.
    // Node stops a whole connection once 10 MB of it lie in memory, messages too: more than all its uploads may leave there.
    const tls = http2.createSecureServer({ ...options, allowHTTP1: true, ...COOKIES_OF_ALL, maxSessionMemory: HELD_MB, settings: { initialWindowSize: WIDE, maxConcurrentStreams: AT_ONCE, maxHeaderListSize: COOKIES_OF_ALL.maxHeaderSize } })
    wideUploads(tls)
    // The way out if a line ever does worse with it: off, and one restart of the hub.
    if (process.env['VOCORUM_PACED'] !== 'off') paced(tls)
    // An HTTP/1.1 connection is kept for longer than the 30 s an app keeps one, so the hub is never
    // the one to let go first and an app in use does not pay for a TLS handshake again. Node's
    // HTTP/1.1 handling of this server reads it from the server, as for an https one.
    ;(tls as unknown as { keepAliveTimeout: number }).keepAliveTimeout = KEEP_ALIVE_MS
    carriesPeers(tls)
    this.requests.push(trackRequests(tls))
    this.guard(tls)
    tls.on('session', (session) => {
      this.sessions.add(session)
      session.once('close', () => this.sessions.delete(session))
    })
    // DoH here; everything else goes to the hub's normal handlers.
    const relay = new EventEmitter()
    this.hooks.attach(relay)
    tls.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
      this.mine.add(req)
      asSaid(req)
      withHost(req)
      const pathname = pathOf(req.url)
      if (pathname === null) return void res.writeHead(400).end()
      const from = req.socket.remoteAddress
      res.once('finish', () => debug(`${from} ${req.method} ${pathname} ${res.statusCode}`))
      if (pathname === '/dns-query') void this.doh(req, res)
      else if (pathname === '/setup/ok.svg') res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cross-origin-resource-policy': 'cross-origin' }).end(OK_SVG)
      else relay.emit('request', req, res)
    })
    tls.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      this.mine.add(req)
      asSaid(req)
      relay.emit('upgrade', req, socket, head)
    })
    return tls
  }

  /** The hub's own name in Tailscale with a certificate that every browser knows, at its usual port: nothing to install on a phone. The
   *  apps check the hub by its own authority and stay where they are. Again with a renewed one. */
  private trusted: { server: http2.Http2SecureServer; origin: string; name: string; context: SecureContext } | null = null
  get trustedName() { return this.trusted?.name ?? null }
  async trust({ name, cert, key }: { name: string; cert: string; key: string }) {
    if (!this.config.own || name !== this.config.names[0] || this.config.port === 443) return
    const context = createSecureContext({ cert, key, minVersion: 'TLSv1.2' })
    if (this.trusted) {
      this.trusted.context = context
      return this.trusted.server.setSecureContext({ cert, key, minVersion: 'TLSv1.2' })
    }
    const server = this.front({ cert, key, minVersion: 'TLSv1.2' })
    await this.listenOn(server, 443)
    this.servers.push(server)
    this.trusted = { server, origin: `https://${name}`, name, context }
  }

  private async onLoopback(servers: Array<{ server: net.Server; port: number }>) {
    for (const { server, port: configured } of servers) {
      // Port 0 (tests): the one the private address got.
      const port = configured || ((server.address() as net.AddressInfo | null)?.port ?? 0)
      if (!port) continue
      const front = net.createServer((socket) => {
        this.viaLoopback.add(socket)
        server.emit('connection', socket)
      })
      // Another hub on this computer may hold the port: then apps here use the private address.
      const bound = await listenAt(front, port, '127.0.0.1').then(() => true, () => false)
      if (bound) this.loopback.push(front)
      else console.error(`[private] 127.0.0.1:${port} is taken, so apps on this computer use ${this.config.address}`)
    }
  }

  // An address that does not exist yet (the tailnet comes up after the hub at boot), or whose port another
  // program holds, is retried every few seconds while the hub serves on loopback; any other error stops it.
  private async bind() {
    this.retry = null
    while (this.unbound.length) {
      const { server, port } = this.unbound[0]!
      try {
        await this.listenOn(server, port)
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        // Windows says EACCES for a port in a range that it reserves.
        if (code !== 'EADDRNOTAVAIL' && code !== 'EADDRINUSE' && !(WINDOWS && code === 'EACCES')) throw error
        if (!this.waiting) console.error(`[private] ${code === 'EADDRNOTAVAIL' ? `${this.config.address} is not on this machine yet` : `another program holds ${this.config.address}:${port}, so other devices cannot connect`}; trying again every ${RETRY_MS / 1000} s`)
        this.waiting = true
        this.retry = setTimeout(() => void this.bind().catch((e) => console.error('[private] could not listen:', e)), RETRY_MS)
        this.retry.unref()
        return
      }
      this.unbound.shift()
      this.servers.push(server)
    }
    if (this.waiting) console.error(`[private] listening on ${this.config.address}`)
    this.waiting = false
  }

  // At the address of this computer, or at the hub's own device in Tailscale.
  private async listenOn(server: net.Server, port: number) {
    if (!this.config.own) return void (await listenAt(server, port, this.config.address))
    if (!this.hooks.own) throw new Error('This hub is a device of its own in Tailscale, and nothing here runs it')
    await this.hooks.own.listen(server, port)
  }

  /** Whether other devices can come in here now, and after a restart: it listens, and the address is still on this
   *  computer. Tailscale turned off later takes the address away and tells no server. */
  async reachable() {
    if (this.waiting || !this.servers.length) return false
    if (this.config.own) return this.hooks.own?.reaches() === true
    const probe = net.createServer()
    return listenAt(probe, 0, this.config.address).then(() => { probe.close(); return true }, () => false)
  }

  // A port of its own for a Workspace site, on the private address only, behind the same network
  // gate and certificate (it names the address). Asked for by the hub's name, it answers with the certificate every browser knows,
  // once there is one: a phone with nothing installed knows no other. Nothing on loopback. Resolves once it listens.
  private sites = new Map<number, https.Server>()
  async listenSite(port: number, onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void, onUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void) {
    if (this.sites.has(port)) return
    const server = https.createServer({ key: fs.readFileSync(this.files.key), cert: fs.readFileSync(this.files.cert), minVersion: 'TLSv1.2', keepAliveTimeout: KEEP_ALIVE_MS, maxHeaderSize: COOKIES_OF_ALL.maxHeaderSize, SNICallback: (name, done) => done(null, name.toLowerCase() === this.trusted?.name ? this.trusted.context : undefined) })
    carriesPeers(server)
    this.guard(server)
    server.on('request', asSaid).on('upgrade', asSaid)
    server.on('request', onRequest)
    server.on('upgrade', onUpgrade)
    await this.listenOn(server, port)
    this.sites.set(port, server)
  }

  async closeSite(port: number) {
    const server = this.sites.get(port)
    if (!server) return
    this.sites.delete(port)
    if (this.config.own) this.hooks.own?.close(port)
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  get address() {
    return this.config.address
  }

  get sitePorts(): [number, number] {
    return this.config.sitePorts ?? [47500, 47999]
  }

  // Before stop(): no new connections. The open ones stay, so a request in flight can be answered
  // (resolves when none is left, or after drainMs) and a socket closed with a frame; connections
  // with nothing in flight go at once.
  async pause(drainMs = 0) {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    this.unbound = []
    if (this.config.own) for (const port of [this.config.port, this.config.httpPort, this.trusted ? 443 : null]) if (port !== null) this.hooks.own?.close(port)
    this.closed ??= Promise.all([...this.servers, ...this.loopback].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
    for (const server of this.servers) if ('closeIdleConnections' in server) server.closeIdleConnections()
    for (const session of this.sessions) session.close()
    await Promise.all(this.requests.map((requests) => requests.idle(drainMs)))
  }

  // The uploads still arriving on this listener (Hub.lastCall).
  async uploadsDone(ms: number) {
    return (await Promise.all(this.requests.map((requests) => requests.uploadsDone(ms)))).reduce((sum, left) => sum + left, 0)
  }

  async stop() {
    for (const port of [...this.sites.keys()]) await this.closeSite(port)
    await this.pause()
    for (const socket of this.open) socket.destroy()
    this.open.clear()
    await this.closed
    this.closed = null
    this.servers = []
    this.trusted = null
    this.loopback = []
    this.requests = []
  }

  private records() {
    return new Map(this.config.names.map((name) => [name.toLowerCase(), this.config.address]))
  }

  private async doh(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      let query: Buffer
      if (req.method === 'GET') {
        const dns = new URL(req.url ?? '/', 'https://x').searchParams.get('dns') ?? ''
        query = Buffer.from(dns, 'base64url')
      } else if (req.method === 'POST' && req.headers['content-type'] === 'application/dns-message') {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          size += (chunk as Buffer).length
          if (size > 4096) throw new Error('too large')
          chunks.push(chunk as Buffer)
        }
        query = Buffer.concat(chunks)
      } else {
        res.writeHead(405).end()
        return
      }
      const answer = answerDns(query, this.records(), this.zones)
      debug(`dns ${describeQuery(query)} -> rcode ${answer.readUInt16BE(2) & 0xf}, ${answer.readUInt16BE(6)} answers`)
      res.writeHead(200, { 'content-type': 'application/dns-message', 'cache-control': 'max-age=300', 'content-length': answer.length }).end(answer)
    } catch {
      res.writeHead(400).end()
    }
  }

  // Plain pages, before a device trusts the hub.
  private async enrol(req: http.IncomingMessage, res: http.ServerResponse) {
    const pathname = pathOf(req.url)
    if (pathname === null) return res.writeHead(400).end()
    const headers = { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, headers).end()
    const caDer = certDer(this.files.caCert)
    if (pathname === '/vocorum.mobileconfig' || pathname === '/vocorum-mac.mobileconfig') {
      const mac = pathname === '/vocorum-mac.mobileconfig'
      const body = mobileconfig({ caDer, address: this.config.address, port: this.port, zones: this.zones, dns: !mac })
      return res.writeHead(200, { ...headers, 'content-type': 'application/x-apple-aspen-config', 'content-disposition': `attachment; filename="vocorum${mac ? '-mac' : ''}.mobileconfig"` }).end(body)
    }
    if (pathname === '/vocorum-ca.crt') {
      return res.writeHead(200, { ...headers, 'content-type': 'application/x-x509-ca-cert', 'content-disposition': 'attachment; filename="vocorum-ca.crt"' }).end(caDer)
    }
    // /app/<code>/<file>: an app installer, only while that pairing code is valid.
    const download = /^\/app\/([A-Z0-9]{6}|[A-Z0-9]{10})\/([A-Za-z0-9][A-Za-z0-9._+-]{0,200})$/.exec(pathname)
    if (download && this.hooks.installers && this.hooks.sendInstaller) {
      const valid = await this.hooks.installers(download[1]!, req.socket.remoteAddress ?? '')
      if (!valid?.some((i) => i.file === download[2])) {
        // Over plain HTTP no browser says whether it navigates; what it would like to have tells it.
        if (req.method !== 'GET' || !/\btext\/html\b/.test(req.headers.accept ?? '')) return res.writeHead(404, headers).end()
        return res.writeHead(404, { ...headers, ...REFUSAL_HEADERS }).end(codeOverPage(req.headers['user-agent']))
      }
      if (this.hooks.sendInstaller(req, res, download[2]!)) return
      return res.writeHead(404, headers).end()
    }
    // What an app with a typed code needs to find and check this hub. All of it is on the setup page too.
    if (pathname === '/vocorum-hub.json') {
      const name = this.config.names[0] ?? this.config.address
      return res.writeHead(200, { ...headers, 'content-type': 'application/json' }).end(JSON.stringify({ name, short: this.shortName, address: this.config.address, port: this.port, httpPort: this.httpPort, fingerprint: fingerprint(this.files.caCert).replace(/:/g, '').toLowerCase() }))
    }
    // The line for another computer of the owner (add-computer.ts): nothing in it is secret.
    const add = pathname === '/add' && this.hooks.addPage?.(req.headers['user-agent'] ?? '')
    if (add) return res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': add.policy }).end(add.html)
    if (pathname === '/') {
      // ?code= from Add a device or vocorum pair: the final link opens the app with it filled in.
      const raw = new URL(req.url ?? '/', 'http://x').searchParams.get('code')?.toUpperCase()
      const code = raw && /^([A-Z0-9]{6}|[A-Z0-9]{10})$/.test(raw) ? raw : null
      // Nothing to set up on a phone: it is in at once. A computer has the app to get first, and an iPhone may have one that a code is for.
      const trusted = this.trusted?.origin, agent = req.headers['user-agent'] ?? ''
      if (trusted && systemOf(agent) === null && !(code && platformOf(agent) === 'ios')) return res.writeHead(302, { ...headers, location: code ? `${trusted}/#pair=${code}` : `${trusted}/` }).end()
      const appUrl = trusted ?? this.appOrigins[0] ?? ''
      const listed = code && this.hooks.installers ? await this.hooks.installers(code, req.socket.remoteAddress ?? '') : null
      const installers = listed ?? []
      const downloads = listed && this.hooks.downloads ? this.hooks.downloads() : undefined
      const body = enrolPage({ appUrl, fingerprint: fingerprint(this.files.caCert), trusted: !!trusted, hostsLine: `${this.config.address} ${this.config.names.join(' ')}`, code, userAgent: req.headers['user-agent'] ?? '', installers, downloads, appLink: code ? this.pairingLinks(code).app : null, guest: Boolean(listed && code && (await this.hooks.forGuest?.(code))) })
      return res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src ${appUrl}; script-src ${TICKS_CSP}` }).end(body)
    }
    res.writeHead(404, headers).end()
  }

  // Optional extra filter: when Tailscale logins are configured and the peer is
  // on the tailnet, Tailscale must name one of them as the device's owner. It
  // can only deny: a passkey session is always required as well. Returns the
  // peer's login (null when not checked) or false.
  async checkPeer(req: http.IncomingMessage): Promise<string | null | false> {
    const allowed = this.hooks.tailscaleLogins()
    // The hub's own device in Tailscale has said whose it is, with the connection. Never "not checked", also where no account is allowed.
    const own = peerOf(req.socket)
    if (own) {
      if (own.login === null) throw new HttpError(503, 'Tailscale did not say whose device this is. Try again.')
      if (allowed.has(own.login)) return own.login
      this.unknownLogins.set(req, own.login)
      return false
    }
    const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')
    // Such a hub has one door more, this computer's loopback, and no third.
    if (this.config.own && ip !== '127.0.0.1') return false
    // Tailnet peers over IPv4 or IPv6 alike.
    if (allowed.size === 0 || !(inCidr(ip, '100.64.0.0/10') || inCidr(ip, 'fd7a:115c:a1e0::/48'))) return null
    const cached = this.whoisCache.get(ip)
    const login = cached && performance.now() - cached.at < WHOIS_MS ? cached.login : await this.whois(ip)
    if (login && !allowed.has(login)) this.unknownLogins.set(req, login)
    return login && allowed.has(login) ? login : false
  }

  // The login Tailscale names for an address (null: none). Asked once for all who wait on it.
  // Not answering (it restarts, the computer is busy) says nothing about the device: it stays who
  // it was for a while, and one not seen before is told to try again, never that it may not come in.
  private whoisSilent = false
  private whois(ip: string): Promise<string | null> {
    const asking = this.whoisAsked.get(ip)
    if (asking) return asking
    const answer = tailscale(['whois', '--json', ip])
      .then(
        ({ stdout }) => (JSON.parse(stdout) as { UserProfile?: { LoginName?: string } }).UserProfile?.LoginName ?? null,
        (error: { stderr?: string }) => {
          if (/peer not found/i.test(error.stderr ?? '')) return null
          throw error
        },
      )
      .then((login) => {
        const now = performance.now()
        // One it does not know may be on its way in again (Tailscale just started): asked again in five seconds.
        this.whoisCache.set(ip, { login, at: login ? now : now - WHOIS_MS + 5000, said: now })
        this.whoisSilent = false
        return login
      })
      .catch((error: Error & { stderr?: string }) => {
        // Said once until it answers again: without it every device of the owner is turned away.
        if (!this.whoisSilent) console.warn(`[listener] Tailscale does not say whose device this is: ${(error.stderr?.trim() || error.message).split('\n')[0]!.slice(0, 300)}`)
        this.whoisSilent = true
        const before = this.whoisCache.get(ip)
        if (!before || performance.now() - before.said > WHOIS_KEPT_MS) throw new HttpError(503, 'Tailscale did not say whose device this is. Try again.')
        before.at = performance.now() - WHOIS_MS + 5000 // asked again in five seconds
        return before.login
      })
      .finally(() => this.whoisAsked.delete(ip))
    this.whoisAsked.set(ip, answer)
    return answer
  }

  // The Tailscale login of a tailnet peer that checkPeer() turned away: a friend
  // pairing with an invite code before the hub knows their account.
  private unknownLogins = new WeakMap<http.IncomingMessage, string>()
  unknownLogin(req: http.IncomingMessage) {
    return this.unknownLogins.get(req) ?? null
  }
}

// The link a Vocorum app opens to pair: where the hub is, where to fetch its CA
// over plain HTTP and the CA's SHA-256 to check it against before pinning it,
// and the pairing code. Null without the enrolment port (nowhere to get the CA).
export function appPairLink(listener: PrivateListenerConfig, caCertFile: string, code: string): string | null {
  if (listener.httpPort === null) return null
  const fp = fingerprint(caCertFile).replace(/:/g, '').toLowerCase()
  const query = new URLSearchParams({ h: listener.names[0] ?? listener.address, a: listener.address, p: String(listener.port), hp: String(listener.httpPort), fp, c: code })
  return `vocorum://pair?${query}`
}
