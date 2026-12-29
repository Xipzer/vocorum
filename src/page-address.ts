// An address of its own for the pages agents make (docs/workspace-items.md): one port on the hub's private
// address, beside the ports of the sites, that answers /w/ and /kit/ and nothing else. A page has no origin
// anyway, through the sandbox in its policy; from here it would still not have the hub's if that were ever lost.
// Whoever cannot reach it goes on getting pages from the hub's own address, so nothing depends on it.

import type http from 'node:http'
import net from 'node:net'
import { HttpError } from './auth.ts'
import type { Hub } from './hub.ts'
import { sendError } from './http.ts'

const RETRY_MS = 5000
const REACH = '/reach'
// Told to the app that framed it: this address answers, and the browser trusts its certificate.
const REACHED = `<!doctype html><script>parent.postMessage('vocorum/pages-reached','*')</script>`

export class PageAddress {
  private port: number | null = null
  private retry: NodeJS.Timeout | null = null
  private stopped = false

  constructor(private readonly hub: Hub) {}

  /** Where pages are, for a browser that came over the private network; undefined while it is not open. */
  originFor(req: http.IncomingMessage) {
    const listener = this.hub.privateListener
    if (this.port === null || !listener?.owns(req)) return undefined
    return `https://${net.isIPv6(listener.address) ? `[${listener.address}]` : listener.address}:${this.port}`
  }

  /** The last port of the sites' range, which is given to them from its beginning. None on loopback, which is no
   *  private network, unless a range is named for it. */
  get wanted() {
    const listener = this.hub.privateListener
    if (!listener || (!listener.config.sitePorts && ['127.0.0.1', '::1'].includes(listener.address))) return null
    return listener.sitePorts[1]
  }

  async start() {
    const port = this.wanted
    if (port === null || this.stopped) return
    try {
      const taken = await this.hub.workspace.sites.holds(port)
      if (taken) return console.error(`[workspace] a site has port ${port}, so pages stay on the hub's own address`)
      await this.hub.privateListener!.listenSite(port, (req, res) => void this.answer(req, res).catch((error) => sendError(res, error)), (_req, socket) => socket.destroy())
      this.port = port
    } catch (error) {
      // The private network may come up after the hub, and so may its certificates (private-listener.ts).
      if (['EADDRNOTAVAIL', 'ENOENT'].includes((error as NodeJS.ErrnoException).code!)) {
        this.retry = setTimeout(() => void this.start(), RETRY_MS)
        this.retry.unref()
      } else console.error(`[workspace] port ${port} could not open, so pages stay on the hub's own address:`, error instanceof Error ? error.message : error)
    }
  }

  stop() {
    this.stopped = true
    this.port = null
    if (this.retry) clearTimeout(this.retry)
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    // The network says whose device it is, as on the hub's own address; the link's signature says which page.
    if ((await this.hub.privateListener!.checkPeer(req)) === false) throw new HttpError(403, 'Forbidden: this device is not on an allowed Tailscale account')
    const { pathname } = new URL(req.url ?? '/', 'https://x')
    if (pathname.startsWith('/w/') || pathname.startsWith('/kit/')) return await this.hub.workspace.serve(req, res, pathname)
    if (pathname !== REACH || (req.method !== 'GET' && req.method !== 'HEAD')) throw new HttpError(404, 'Not found')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; frame-ancestors ${this.hub.allowedOrigins.join(' ')}`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    }).end(req.method === 'HEAD' ? undefined : REACHED)
  }
}
