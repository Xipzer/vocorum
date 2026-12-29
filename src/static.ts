// Serves the built PWA. Unknown paths fall back to index.html (client routing).

import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type http from 'node:http'
import { give } from './let-go.ts'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // pdf.js's worker (pdf.ts): a module worker must come as JavaScript, never sniffed.
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
}

export const SECURITY_HEADERS = {
  'content-security-policy':
    // Outside media only from Discord's CDN and YouTube thumbnails (embeds, stickers),
    // and players only from YouTube's no-cookie host and Vimeo. Custom emoji come from the hub.
    // 'wasm-unsafe-eval': pdf.js decodes a PDF's JPEG 2000 pictures with WebAssembly (no eval of script).
    "default-src 'self'; img-src 'self' data: blob: https://cdn.discordapp.com https://media.discordapp.net https://images-ext-1.discordapp.net https://images-ext-2.discordapp.net https://i.ytimg.com; media-src 'self' blob: https://cdn.discordapp.com https://media.discordapp.net; frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  // A process of its own beside a web app at another port of this host, where the browser can.
  'origin-agent-cluster': '?1',
}

// frames: more origins the page may frame (the hub's Workspace sites, on its private address).
export function securityHeaders(frames: string[] = []) {
  if (!frames.length) return SECURITY_HEADERS
  const csp = SECURITY_HEADERS['content-security-policy'].replace("frame-src 'self'", `frame-src 'self' ${frames.join(' ')}`)
  return { ...SECURITY_HEADERS, 'content-security-policy': csp }
}

// View as (guest-view.ts) is a load of the page of its own, under /view-as/<person>. What a page draws by its address goes
// out with the owner's sign-in and cannot carry the pass, so here pictures and films are the page's own files, or bytes
// it fetched itself. What stands on another host goes out without a sign-in of this hub, so it is shown as to the guest.
// The app's own worker is not started for it either.
export const VIEW_PAGE = '/view-as/'
export function viewHeaders(origins: string[]) {
  const own = (...paths: string[]) => origins.flatMap((o) => paths.map((p) => `${o}${p}`)).join(' ')
  const lines = SECURITY_HEADERS['content-security-policy'].split('; ')
  const outside = (what: string) => lines.find((line) => line.startsWith(`${what} `))!.split(' ').filter((s) => s.startsWith('https://')).join(' ')
  const only: Record<string, string> = {
    'img-src': `data: blob: ${own('/assets/', '/emoji/', '/icons/', '/icon.svg', '/favicon.svg', '/icon-192.png', '/icon-512.png')} ${outside('img-src')}`,
    'media-src': `blob: ${own('/assets/')} ${outside('media-src')}`,
    'worker-src': own('/assets/'),
    'frame-src': outside('frame-src'),
    'object-src': "'none'",
  }
  const kept = lines.filter((line) => !Object.hasOwn(only, line.split(' ')[0]!))
  return { ...SECURITY_HEADERS, 'content-security-policy': [...kept, ...Object.entries(only).map(([k, v]) => `${k} ${v}`)].join('; ') }
}

export async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, webDir: string, security: http.OutgoingHttpHeaders = SECURITY_HEADERS) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  const root = path.resolve(webDir)
  let file = path.resolve(root, `.${decodeURIComponent(pathname)}`)
  if (!file.startsWith(root + path.sep) && file !== root) {
    res.writeHead(404).end()
    return
  }
  let stat = await fs.promises.stat(file).catch(() => null)
  if (!stat || stat.isDirectory()) {
    file = path.join(root, 'index.html')
    stat = await fs.promises.stat(file).catch(() => null)
  }
  if (!stat) {
    res.writeHead(503, { 'content-type': 'text/plain' }).end('PWA not built: run `pnpm build:web` in hub/')
    return
  }
  const ext = path.extname(file)
  // Hashed bundles, and emoji images in a folder named by their set's version.
  const immutable = file.includes(`${path.sep}assets${path.sep}`) || file.includes(`${path.sep}emoji${path.sep}`)
  const headers = { ...security, 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' }
  // Text assets (the app bundle is ~500 KB) go out compressed, made once per file version.
  const packed = await packedFile(req, file, stat)
  if (packed.body) {
    res.writeHead(200, { ...headers, ...packed.headers })
    res.end(req.method === 'HEAD' ? undefined : packed.body)
    return
  }
  res.writeHead(200, { ...headers, ...packed.headers, 'content-length': stat.size })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  give(fs.createReadStream(file), res)
}

const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt', '.map'])
const compressedCache = new Map<string, Promise<Buffer>>()
// The app handed out from now on is another build: nothing asks for the old one's files again.
export const forgetCompressed = () => compressedCache.clear()

/** A file of the app or of the Workspace kit as this device takes it: packed, or no `body` and it goes out as it is. */
export async function packedFile(req: http.IncomingMessage, file: string, stat: { size: number; mtimeMs: number }): Promise<{ body: Buffer | null; headers: Record<string, string | number> }> {
  if (!COMPRESSIBLE.has(path.extname(file))) return { body: null, headers: {} }
  const accepts = String(req.headers['accept-encoding'] ?? '')
  const encoding = stat.size <= 1400 ? null : /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null
  if (!encoding) return { body: null, headers: { vary: 'Accept-Encoding' } }
  const body = await compressedFile(file, stat.mtimeMs, encoding)
  return { body, headers: { 'content-encoding': encoding, vary: 'Accept-Encoding', 'content-length': body.length } }
}

function compressedFile(file: string, mtime: number, encoding: 'br' | 'gzip'): Promise<Buffer> {
  const key = `${encoding}:${mtime}:${file}`
  let cached = compressedCache.get(key)
  if (!cached) {
    cached = fs.promises.readFile(file).then((data) =>
      encoding === 'br' ? promisify(zlib.brotliCompress)(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }) : promisify(zlib.gzip)(data, { level: 9 }),
    )
    for (const old of compressedCache.keys()) if (old.endsWith(`:${file}`) && old.startsWith(`${encoding}:`)) compressedCache.delete(old)
    compressedCache.set(key, cached)
    cached.catch(() => compressedCache.delete(key))
  }
  return cached
}
