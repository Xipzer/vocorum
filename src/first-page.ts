// The pages the hub shows by itself, with no app around them: setting a device up, no access, a link or a site that does not
// open. They have the picture (first-drawing.ts) and the frame of the app's first screens (web/src/first/), at rest, light or dark
// as the device is. They load nothing, so all of it is here (tests/first-page.browser.test.ts holds the colours to the app's).

import { createHash } from 'node:crypto'
import type http from 'node:http'
import { AT, others, OWN, SIGNS, TILE, V, WAY, type Device } from './first-drawing.ts'

/** The app's Dark and Light (web/src/theme-discord-*.css). */
export const DARK = { 'bg-1': '#121214', 'bg-2': '#1a1a1e', group: '#2d2d32', 'group-line': '#3a3a3f', 'line-raised': '#35353b', accent: '#5865f2', text: '#efeff1', 'text-strong': '#fbfbfb', 'text-muted': '#abacb2', 'field-bg': '#1f1f24', link: '#4d96ee' }
export const LIGHT: typeof DARK = { 'bg-1': '#f3f3f4', 'bg-2': '#fbfbfb', group: '#fbfbfb', 'group-line': '#ceced2', 'line-raised': '#e2e2e4', accent: '#5865f2', text: '#2e2e34', 'text-strong': '#28282d', 'text-muted': '#595a63', 'field-bg': '#fafafa', link: '#006dd4' }
const inks = (of: typeof DARK) => Object.entries(of).map(([name, ink]) => `--${name}:${ink}`).join(';')

function whose(userAgent: string): Device {
  if (/iPad|Android(?!.*Mobile)/.test(userAgent)) return 'tablet'
  if (/iPhone|iPod|Android/.test(userAgent)) return 'handset'
  return /Macintosh/.test(userAgent) ? 'laptop' : 'monitor'
}

const stop = (offset: number, opacity: number) => `<stop offset="${offset}" stop-color="${DARK.accent}" stop-opacity="${opacity}"/>`
/** Where something is wrong: with this device, or with the computer his agents are on, which this one is joined to. */
type Wrong = 'here' | 'there'
/** The V among its devices, and this one below it, its line still open until it is joined. */
function picture(device: Device, wrong?: Wrong) {
  const sign = (name: keyof typeof SIGNS, size: number, ink: string) => `<path class="${ink}" transform="scale(${((size * 0.48) / 25.2).toFixed(4)}) translate(-12 -12)" fill-rule="evenodd" d="${SIGNS[name]}"/>`
  const { from, far, size } = WAY, ends = far - size / 2, half = TILE / 2, own = OWN.size / 2
  return `<svg class="picture" viewBox="-134 -118 268 270" aria-hidden="true"><defs>
<radialGradient id="glow-${device}">${stop(0, 0.36)}${stop(0.28, 0.2)}${stop(0.56, 0.08)}${stop(0.82, 0.02)}${stop(1, 0)}</radialGradient>
<linearGradient id="way-${device}" gradientUnits="userSpaceOnUse" x1="${from}" x2="${ends}">${stop(0, 0.8)}${stop(1, 0.3)}</linearGradient>
<linearGradient id="tile-${device}" x1=".2" y1="-.1" x2=".8" y2="1.1"><stop stop-color="#6c77f4"/><stop offset=".5" stop-color="${DARK.accent}"/><stop offset="1" stop-color="#4853c6"/></linearGradient>
<radialGradient id="shine-${device}" cx=".29" cy=".06" r="1.18"><stop stop-color="#fff" stop-opacity=".26"/><stop offset=".72" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<circle r="220" fill="url(#glow-${device})"/>
${others(device).map((name, i) => {
    const at = (AT[i]! * Math.PI) / 180
    return `<path transform="rotate(${AT[i]})" d="M${from} 0H${ends}" stroke="url(#way-${device})" stroke-width="2"/><g transform="translate(${(far * Math.cos(at)).toFixed(1)} ${(far * Math.sin(at)).toFixed(1)})"><circle class="chip" r="${size / 2}"/><circle class="rim" r="${size / 2 - 0.5}"/>${wrong === 'there' && name === 'server' ? sign('warn', size, 'warn') : sign(name, size, 'soft')}</g>`
  }).join('')}
<path d="M0 ${OWN.from + 4.7}v46.4" stroke="${DARK.accent}" stroke-width="2"${wrong === 'there' ? '' : ' stroke-dasharray="5.6 4.6"'}/>
<g transform="translate(0 ${OWN.far})"><circle r="${own - 1.1}" fill="${DARK.accent}" fill-opacity=".12" stroke="${DARK.accent}" stroke-width="1.95"${wrong === 'there' ? '' : ' pathLength="40" stroke-dasharray="1.15 .85"'}/>${wrong === 'here' ? sign('warn', OWN.size, 'warn') : sign(device, OWN.size, 'strong')}</g>
<rect x="${-half}" y="${-half}" width="${TILE}" height="${TILE}" rx="16" fill="url(#tile-${device})"/><rect x="${0.25 - half}" y="${0.25 - half}" width="${TILE - 0.5}" height="${TILE - 0.5}" rx="15.75" fill="url(#shine-${device})" stroke="#fff" stroke-opacity=".12" stroke-width=".5"/>
<path transform="scale(${(TILE / 48).toFixed(4)}) translate(-24 -24)" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" d="${V}"/></svg>`
}

const CSS = `
:root{color-scheme:dark light;${inks(DARK)};--warn:#ffc04e;--second:rgb(255 255 255/.066)}
@media (prefers-color-scheme:light){:root{${inks(LIGHT)};--warn:#945300;--second:rgb(151 151 159/.2)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;background:var(--bg-1);color:var(--text);font:400 16px/22px -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,system-ui,sans-serif}
main{display:flex;flex-direction:column;justify-content:center;width:100%;overflow:hidden;overflow:clip;padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
.picture{display:block;overflow:visible;width:min(268px,76vw);margin:0 auto}
.chip{fill:var(--group)}
.rim{fill:none;stroke:var(--line-raised)}
.soft{fill:var(--text-muted)}
.strong{fill:var(--text-strong)}
.warn{fill:var(--warn)}
.name{margin:12px 0 0;text-align:center;font-size:15px;line-height:20px;color:var(--text-muted)}
.name b{display:block;font-weight:700;font-size:30px;line-height:38px;letter-spacing:-.01em;color:var(--text-strong)}
.side{position:relative;padding-top:28px}
h1{margin:0;font-weight:600;font-size:20px;line-height:24px;color:var(--text-strong);text-align:center;text-wrap:balance}
.sub{margin:4px 0 0;color:var(--text-muted);font-size:14px;line-height:18px;text-align:center;text-wrap:balance}
b{color:var(--text-strong);font-weight:600}
a{color:var(--link);text-decoration:none}
.button{display:block;padding:9px 16px;border-radius:8px;background:#028449;box-shadow:inset 0 0 0 1px rgb(255 255 255/.08);color:#fff;font-weight:600;font-size:15px;line-height:22px;text-align:center;overflow-wrap:anywhere}
.button.second{background:var(--second);color:var(--text-strong)}
code{font:13px/18px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--text);background:var(--field-bg);border-radius:8px;box-shadow:inset 0 0 0 1px var(--line-raised)}
.cmd{display:block;margin:8px 0 0;padding:10px 12px;white-space:pre-wrap;word-break:break-all;user-select:all;-webkit-user-select:all}
@media (max-height:420px) and (max-width:767px){.picture{width:min(150px,50vh)}.side{padding-top:16px}}
@media (min-width:768px){
body{place-items:center;padding:24px}
main{display:grid;grid-template-columns:1fr 1fr;width:min(100%,856px);min-height:min(576px,100vh - 48px);padding:0;background:var(--bg-2);border:1px solid var(--line-raised);border-radius:12px;box-shadow:0 12px 24px rgb(0 0 0/.24)}
.top{display:grid;overflow:hidden;overflow:clip;background:var(--bg-1);border-right:1px solid var(--line-raised)}
.top>div{position:sticky;top:0;align-self:start;display:grid;align-content:center;min-height:min(574px,100vh - 50px)}
.picture{width:min(268px,60vh)}
.side{align-self:center;padding:48px 40px}
h1,.sub{text-align:left}
.sub{text-wrap:pretty}
}
@media (min-width:768px) and (prefers-color-scheme:light){main{box-shadow:0 12px 24px rgb(0 0 0/.08)}.side{--group:#f3f3f4;--group-line:#e2e2e4}}
`

/** An iPad calls itself a Mac, and only its touch tells: for such a one both are in the page, and it shows the one it is. */
const IPAD = 'iPad'
const PAD_CSS = 'main.pad{display:none}@media (any-pointer:coarse){main.mac{display:none}main.pad{display:flex}}@media (any-pointer:coarse) and (min-width:768px){main.pad{display:grid}}'
/** `css` and `side`: what this one has of its own, for the device that asks. `named`: with the name under the picture, for who sees it for the first time. */
export const firstPage = ({ title, userAgent = '', wrong, named, css = '', side, end = '' }: { title: string; userAgent?: string | undefined; wrong?: Wrong; named?: true; css?: string; side: (userAgent: string) => string; end?: string }) => {
  const main = (agent: string, kind: string) => `<main${kind}><div class="top"><div>${picture(whose(agent), wrong)}${named ? '<p class="name"><b>Vocorum</b>Your command centre</p>' : ''}</div></div>
<div class="side">${side(agent)}</div></main>`
  const mac = whose(userAgent) === 'laptop'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" media="(prefers-color-scheme:dark)" content="${DARK['bg-1']}"><meta name="theme-color" media="(prefers-color-scheme:light)" content="${LIGHT['bg-1']}">
<title>${title}</title><style>${CSS}${css}${mac ? PAD_CSS : ''}</style></head><body>${mac ? main(userAgent, ' class="mac"') + main(IPAD, ' class="pad"') : main(userAgent, '')}${end}</body></html>`
}

const plain = (words: string) => words.replace(/[<&"]/g, (c) => (c === '<' ? '&lt;' : c === '&' ? '&amp;' : '&quot;'))
/** A page that says why there is nothing here. */
export const refusalPage = (said: string, next: string, userAgent?: string, wrong: Wrong = 'here') =>
  firstPage({ title: 'Vocorum', userAgent, wrong, side: () => `<h1>${plain(said)}</h1>${next && `<p class="sub">${plain(next)}</p>`}` })
/** What such a page may do: nothing but be seen. */
export const REFUSAL_HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" }
// A frame the site itself has in its page may go anywhere: only the one the Workspace shows it in may not.
const DEEPER = "if(parent!==top)location.replace(document.querySelector('a').dataset.to)"
/** In the Workspace, where a site's own answer sends him to another one, `to`: that opens in his browser, at `href`. */
export const outsidePage = (to: URL, href: string, userAgent?: string) =>
  firstPage({ title: 'Vocorum', userAgent, side: () => `<h1>This page leads to ${plain(to.host)}</h1><p class="sub">It opens in your browser.</p><p><a class="button" href="${plain(href)}" data-to="${plain(to.href)}" target="_blank" rel="noopener noreferrer">Open</a></p>`, end: `<script>${DEEPER}</script>` })
export const OUTSIDE_HEADERS = { ...REFUSAL_HEADERS, 'content-security-policy': `${REFUSAL_HEADERS['content-security-policy']}; script-src 'sha256-${createHash('sha256').update(DEEPER).digest('base64')}'` }
/** One in place of the app, in no frame. A site's or a link's may stand in the Workspace. */
export const APART_HEADERS = { ...REFUSAL_HEADERS, 'content-security-policy': `${REFUSAL_HEADERS['content-security-policy']}; frame-ancestors 'none'` }
/** Where every browser pairs now, for an old bookmark on the hub's own computer. */
export const movedPage = (app: string, setup: string, userAgent?: string) => firstPage({
  title: 'Vocorum', userAgent, css: '.button{margin:20px 0}.sub+.sub{margin-top:12px}',
  side: () => `<h1>Vocorum has a new address here</h1><p class="sub">Every browser signs in there, also the one on this computer.</p>
<a class="button" href="${plain(app)}">${plain(app)}</a>
<p class="sub">First time in this browser? <a href="${plain(setup)}">Set it up first</a>.</p>
<p class="sub">The code: on a device you already use, <b>Settings, Devices, Add a device</b>.</p>
<p class="sub">No such device at hand? Run this here:</p><code class="cmd">vocorum pair my-browser</code>`,
})
export const noAccessPage = (userAgent?: string) => refusalPage("You don't have access here", 'If this is a mistake, ask the person who invited you.', userAgent)
const linkOverPage = (next: string, userAgent?: string) => refusalPage('This link no longer works', next, userAgent)
/** An app's download belongs to a pairing code and ends with it. */
export const codeOverPage = (userAgent?: string) => linkOverPage('Ask for a new code, then set up this device again.', userAgent)
/** A signed link that ran out, or whose page is gone, opened by a person: he is told. What a page or the app asks for gets no page. */
export function overLink(req: http.IncomingMessage, res: http.ServerResponse) {
  if (req.method !== 'GET' || req.headers['sec-fetch-mode'] !== 'navigate') return false
  res.writeHead(404, REFUSAL_HEADERS).end(linkOverPage('Open it again from its chat in Vocorum.', req.headers['user-agent']))
  return true
}
