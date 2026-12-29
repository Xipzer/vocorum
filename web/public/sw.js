// App shell cache only. API, events and attachments always go to the network.
const CACHE = 'vocorum-shell-v7'
// What another app shared (Web Share Target), kept on this device until the app sends or drops it.
const SHARE = 'vocorum-share'
const SHELL = ['/theme.js', '/manifest.webmanifest', '/icon.svg', '/favicon.svg', '/icon-192.png', '/fonts/inter-latin-wght-2.woff2']

// A new index is not an offline revision until its boot files have actually arrived.
const ENTRY = /^\/assets\/index-[\w-]+\.(?:js|css)$/
// The program and its parts, which the page asks for once it stands. An index names them (vite.config.ts); shared files
// such as pictures and fonts are in no such list, and stay.
const PROGRAM = /^\/assets\/[\w.-]+\.(?:js|css)$/
async function entries(response) {
  if (!response?.ok || !response.headers.get('content-type')?.includes('text/html')) return []
  const html = await response.clone().text()
  return [...new Set(Array.from(html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/gi), m => m[1]))]
}

// The parts an index names, or null: one of before they were named.
async function partsOf(response) {
  const named = response?.ok && /<meta name="parts" content="([^"]*)"/.exec(await response.clone().text())
  return named ? named[1].split(' ') : null
}

function usable(path, response) {
  if (response?.status !== 200 || response.redirected) return false
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  return path.endsWith('.css') ? mime === 'text/css' : /^(text|application)\/(java|ecma)script$/.test(mime)
}

let navigation = 0
let pending
let publishing = Promise.resolve()
function publish(cache) {
  const next = pending
  if (!next) return
  publishing = publishing.then(async () => {
    if (pending !== next) return
    for (const path of next.paths) if (!usable(path, await cache.match(path))) return
    const was = await cache.match('/'), previous = await entries(was), parts = await partsOf(next.html), before = await partsOf(was)
    if (pending !== next) return
    await cache.put('/', next.html.clone())
    if (pending !== next) return
    pending = undefined
    if (!previous.length || next.paths.every(path => previous.includes(path))) return
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (!next.client || windows.some(w => w.id !== next.client)) return
    const keep = new Set([...previous, ...next.paths, ...parts ?? [], ...before ?? []]), old = parts && before ? PROGRAM : ENTRY
    for (const request of await cache.keys()) {
      const url = new URL(request.url)
      if (url.origin === self.location.origin && !url.search && old.test(url.pathname) && !keep.has(url.pathname)) {
        if (pending) return
        await cache.delete(request)
      }
    }
  }).catch(() => {}) // Quota or interruption: do not take a working page down with the cache.
  return publishing
}

async function stage(html, client, cold = false) {
  const next = { html, client, paths: [] }
  pending = next
  const paths = await entries(html)
  if (pending !== next) return
  if (!paths.some(p => ENTRY.test(p) && p.endsWith('.js')) || !paths.some(p => ENTRY.test(p) && p.endsWith('.css'))) {
    pending = undefined
    return
  }
  const cache = await caches.open(CACHE)
  // The first page was loaded outside this worker. On subsequent navigations
  // use the page's own requests, without fetching its scripts and styles twice.
  if (cold) await cache.addAll(paths)
  next.paths = paths
  return publish(cache)
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    await cache.addAll(SHELL)
    if (!await cache.match('/')) await stage(await fetch('/'), null, true)
    await self.skipWaiting()
  })())
})

// An older worker's shell cache is never read once this one controls the pages. Only shell
// caches: shares and other caches outlive a new worker.
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys().catch(() => [])).filter(name => name.startsWith('vocorum-shell-') && name !== CACHE)
    await Promise.allSettled(old.map(name => caches.delete(name)))
    await self.clients.claim()
    // The first page asked for its parts outside this worker: they are kept too, for a start without the hub.
    const cache = await caches.open(CACHE), parts = await partsOf(await cache.match('/')) ?? []
    await Promise.allSettled(parts.map(async path => { if (!await cache.match(path)) await cache.addAll([path]) }))
  })())
})

// The share sheet POSTs here (see share_target in the manifest). The hub never sees it:
// Publish one pointer only after every new file is readable. Until then the
// previous share is still whole, even if the worker dies or storage runs out.
async function stashShare(request) {
  const redirect = (at) => Response.redirect(new URL(`/#/${at}`, self.location.origin).href, 303)
  const stash = async () => {
    const form = await request.formData()
    const files = form.getAll('files').filter((f) => typeof f !== 'string' && (f.size > 0 || f.name))
    const field = (name) => String(form.get(name) ?? '')
    const id = crypto.randomUUID()
    const meta = { id, title: field('title'), text: field('text'), url: field('url'), files: files.length }
    if (!files.length && ![meta.title, meta.text, meta.url].some((v) => v.trim())) return redirect('share-again')
    const cache = await caches.open(SHARE)
    const previous = await cache.keys()
    const staged = []
    try {
      for (const [i, file] of files.entries()) {
        const path = `/share/file/${id}/${i}`
        staged.push(path)
        await cache.put(path, new Response(file, { headers: { 'content-type': file.type || 'application/octet-stream', 'x-name': encodeURIComponent(file.name || `file-${i + 1}`) } }))
        const item = await cache.match(path)
        if (!item || (await item.blob()).size !== file.size) throw new Error('Incomplete share')
      }
      await cache.put('/share/meta', Response.json(meta))
    } catch {
      await Promise.allSettled(staged.map((path) => cache.delete(path)))
      return redirect('share-again')
    }
    await Promise.allSettled(previous.filter((r) => new URL(r.url).pathname.startsWith('/share/file/')).map((r) => cache.delete(r)))
    return redirect('share')
  }
  try { return await (navigator.locks ? navigator.locks.request(SHARE, stash) : stash()) }
  catch { return redirect('share-again') }
}

// A hub whose computer sleeps refuses nothing: the browser waits a minute and longer for it, over an empty window. After this
// long what is kept is shown; the page finds out by itself how the hub is.
const SILENT_MS = 5000
const orKept = (answer, kept) => new Promise((done, fail) => {
  const timer = setTimeout(() => void kept().then((r) => { if (r) done(r) }, () => {}), SILENT_MS)
  answer.then(done, fail).finally(() => clearTimeout(timer))
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share') {
    event.respondWith(stashShare(event.request))
    return
  }
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/client/') || url.pathname.startsWith('/attachments/') || url.pathname.startsWith('/api/')) return
  if (event.request.mode === 'navigate') {
    // Network first so a new build shows up; the cached shell works offline.
    const response = fetch(event.request)
    if (url.pathname === '/') {
      const turn = ++navigation
      pending = undefined
      event.waitUntil(response.then(r => {
        if (turn === navigation && !r.redirected) return stage(r.clone(), event.resultingClientId)
      }).catch(() => {}))
    }
    // A gateway can answer during an upgrade even when the UI is not ready.
    // Recover the shell only. Redirects and access decisions stay authoritative.
    const cached = async () => (await caches.open(CACHE)).match('/')
    const answer = response.then(async r => {
      if (url.pathname !== '/' || r.redirected || ![502, 503, 504].includes(r.status)) return r
      return (await cached().catch(() => undefined)) ?? r
    }, cached)
    event.respondWith(url.pathname === '/' ? orKept(answer, cached) : answer)
    return
  }
  // The theme script runs before the first paint: fresh when online, cached when not.
  if (url.pathname === '/theme.js') {
    const kept = () => caches.match('/theme.js')
    event.respondWith(orKept(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone()
          if (response.ok) caches.open(CACHE).then((cache) => cache.put('/theme.js', copy))
          return response
        })
        .catch(kept),
      kept,
    ))
    return
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/emoji/')) {
    const task = (async () => {
      const cache = await caches.open(CACHE)
      const hit = await cache.match(event.request)
      if (hit && (!PROGRAM.test(url.pathname) || usable(url.pathname, hit))) return { response: hit }
      const response = await fetch(event.request)
      if (!response.ok || (PROGRAM.test(url.pathname) && !usable(url.pathname, response))) return { response }
      const stored = cache.put(event.request, response.clone()).then(() => {
        if (pending?.paths.includes(url.pathname)) return publish(cache)
      })
      return { response, stored }
    })()
    event.respondWith(task.then(item => item.response))
    event.waitUntil(task.then(item => item.stored).catch(() => {}))
  }
})

// Web Push from the hub (encrypted end to end; see src/notifications.ts for the payload).
// iOS revokes a subscription whose pushes do not show a notification, so every push shows one.
self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {}
  const shown = self.registration.showNotification(data.title || 'Vocorum', {
    body: data.body || '',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data,
  })
  event.waitUntil(shown.then(arrived))
})

// The hub hears that one came: the only proof that alerts reach this device (src/gets.ts). A phone away from its
// network keeps when it was, and its page says so later (notify.ts).
async function arrived() {
  const at = Date.now()
  try {
    const res = await fetch('/client/push/arrived', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) })
    if (res.ok) return
  } catch {}
  await caches.open('alerts').then((cache) => cache.put('/alert-arrived', new Response(String(at)))).catch(() => {})
}

// Focus an open window and tell it where to go, or open one at the target URL.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const url = new URL(data.url || '/', self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const ours = windows.filter((w) => new URL(w.url).origin === self.location.origin)
      // A window that looks at what a guest sees (view.js) hears nothing of his: it goes to the alert, as himself.
      const open = ours.find((w) => !new URL(w.url).pathname.startsWith('/view-as/'))
      if (!open) return ours[0] ? ours[0].navigate(url).then((w) => (w ?? ours[0]).focus(), () => self.clients.openWindow(url)) : self.clients.openWindow(url)
      open.postMessage({ type: 'notification-click', channel_id: data.channel_id, message_id: data.message_id, url: data.url })
      return open.focus()
    }),
  )
})
