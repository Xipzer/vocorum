// How much of an upload may be on its way to the hub at once. With Node's 64 KB a sender stops after each 64 KB and waits a
// whole round trip for the word to go on, so a phone far away sends a film at a tenth of what its line carries.

import type http2 from 'node:http2'

/** Fills a line of 10 MB a second at a round trip of 200 ms. What comes faster than the disk takes it lies in memory, up to this for each upload. */
export const WIDE = 2 << 20
const NARROW = 64 * 1024 - 1
/** Requests open at once on one connection; the app and a browser let the others wait. A sender may fill WIDE for each before it has heard of a smaller one. */
export const AT_ONCE = 128
/** So many uploads at once on one connection are taken wide; with more, all on it go on as with Node's own until half of them are done. */
export const WIDE_UPLOADS = 16

export function wideUploads(server: http2.Http2SecureServer) {
  server.on('session', (session) => {
    session.setLocalWindowSize(2 * WIDE)
    let uploads = 0, narrow = false
    const set = (to: boolean) => {
      narrow = to
      if (!session.closed && !session.destroyed) session.settings({ initialWindowSize: to ? NARROW : WIDE })
    }
    session.on('stream', (stream) => {
      if (stream.endAfterHeaders) return
      if (++uploads > WIDE_UPLOADS && !narrow) set(true)
      stream.once('close', () => { if (--uploads <= WIDE_UPLOADS / 2 && narrow) set(false) })
    })
  })
}
