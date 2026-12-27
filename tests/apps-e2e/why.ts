// What the page hears of a hub that is away, for the tests of the real apps (x-vocorum-why, why.rs).

/** In the page: every answer to its small question from now on, with its time, as [ms, words]. */
export const WATCHES = `(window.heard = [], setInterval(() => void fetch('/client/auth/status', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(4000) }).then((r) => [r.status, r.headers.get('x-vocorum-app'), r.headers.get('x-vocorum-why')].filter(Boolean).join(' '), (e) => e.name).then((said) => window.heard.push([performance.now(), said])), 500), 1)`

/** Python: nobody at this address says a word for so many seconds. More callers wait there than may, and Linux leaves the next one alone; a Mac cuts it off. */
export const nobodyAt = (address: string, port: number, seconds: number) => `import socket, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('${address}', ${port})); s.listen(0); waiting = []
while True:
  c = socket.socket(); c.settimeout(0.3); waiting.append(c)
  try: c.connect(('${address}', ${port}))
  except OSError: break
print('full', flush=True); time.sleep(${seconds})
`
