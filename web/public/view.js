// View as (R170): the owner looks at what a guest sees. It is a page load of its own (/view-as/<their id>; in the apps, whose shell has no such page, /?view=<their id>), and this runs
// before any other part of it, brought in by theme.js. All that a page can keep or send goes through what stands here:
// a memory that is thrown away, and one door to the hub that only reads and shows the hub's pass for that person each
// time. So a part written later needs to know nothing of it. What a player or picture would fetch by its address, where
// no pass can go with it, is fetched here and given to it; the policy at the end refuses the rest.
(function () {
  var who = (/^\/view-as\/(\d{1,20})\/?$/.exec(location.pathname) || /[?&]view=(\d{1,20})(?:&|$)/.exec(location.search) || [])[1]
  if (!who) return
  var native = '__TAURI_INTERNALS__' in window
  var put = function (on, name, value) { Object.defineProperty(on, name, { configurable: true, writable: true, value: value }) }
  var nothing = function () {}
  var refused = function () { return Promise.reject(new DOMException('Nothing is kept here.', 'InvalidStateError')) }

  // What this device keeps. Only how the app looks comes along.
  var LOOK = ['theme', 'themeAuto', 'themeGradient', 'accentColour', 'accent', 'activityColours', 'reduce-motion', 'state-shapes', 'chatDots', 'chatGradient', 'timeFormat']
  var seed = {}
  LOOK.forEach(function (key) { try { var v = localStorage.getItem(key); if (v !== null) seed[key] = v } catch (e) {} })
  var memory = function (kept) {
    var own = {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(kept, k) ? kept[k] : null },
      setItem: function (k, v) { kept[k] = String(v) },
      removeItem: function (k) { delete kept[k] },
      clear: function () { Object.keys(kept).forEach(function (k) { delete kept[k] }) },
      key: function (i) { var k = Object.keys(kept)[i]; return k === undefined ? null : k },
    }
    return new Proxy(kept, {
      get: function (_, k) { return k === 'length' ? Object.keys(kept).length : own[k] || (typeof k === 'string' && Object.prototype.hasOwnProperty.call(kept, k) ? kept[k] : undefined) },
      set: function (_, k, v) { kept[k] = String(v); return true },
    })
  }
  put(window, 'localStorage', memory(seed))
  put(window, 'sessionStorage', memory({}))
  put(window, 'indexedDB', { open: function () { throw new DOMException('Nothing is kept here.', 'InvalidStateError') }, deleteDatabase: function () { throw new DOMException('Nothing is kept here.', 'InvalidStateError') }, databases: function () { return Promise.resolve([]) }, cmp: function () { return 0 } })
  put(window, 'caches', { open: refused, match: function () { return Promise.resolve(undefined) }, has: function () { return Promise.resolve(false) }, delete: function () { return Promise.resolve(false) }, keys: function () { return Promise.resolve([]) } })
  // His other windows: nothing is heard from them and nothing said, and no turn is taken from them.
  window.addEventListener('storage', function (e) { e.stopImmediatePropagation() }, true)
  put(window, 'BroadcastChannel', function (name) { var c = new EventTarget(); c.name = name; c.onmessage = null; c.postMessage = nothing; c.close = nothing; return c })
  var turns = {}
  put(navigator, 'locks', {
    query: function () { return Promise.resolve({ held: [], pending: [] }) },
    request: function (name, how, run) {
      if (!run) { run = how; how = {} }
      if (how.ifAvailable && turns[name]) return Promise.resolve(run(null))
      var mine = (turns[name] || Promise.resolve()).then(function () { return run({ name: name, mode: how.mode || 'exclusive' }) })
      var after = mine.then(nothing, nothing).then(function () { if (turns[name] === after) delete turns[name] })
      turns[name] = after
      return mine
    },
  })
  // His alerts, the number on his icon, and the worker that keeps his page.
  put(navigator, 'setAppBadge', function () { return Promise.resolve() })
  put(navigator, 'clearAppBadge', function () { return Promise.resolve() })
  if ('Notification' in window) { var No = function () { throw new TypeError('No alerts here.') }; No.permission = 'denied'; No.requestPermission = function () { return Promise.resolve('denied') }; put(window, 'Notification', No) }
  if ('serviceWorker' in navigator) {
    var worker = new EventTarget()
    worker.controller = null
    worker.ready = new Promise(nothing)
    worker.register = refused
    worker.startMessages = nothing
    worker.getRegistration = function () { return Promise.resolve(undefined) }
    worker.getRegistrations = function () { return Promise.resolve([]) }
    put(navigator, 'serviceWorker', worker)
  }

  // The hub's pass. It is held here alone: never in the address, never kept. The hub lets it run out when nothing has used
  // it for a while (a computer that slept): a new one is asked for then, once. When the hub gives none, or another
  // person's view comes back, the view is over.
  var real = window.fetch.bind(window)
  var over = false, asking = null, listeners = [], sockets = []
  var end = function () { over = true; asking = null; sockets.forEach(function (s) { s.close() }); listeners.forEach(function (f) { f() }) }
  var ready = function () {
    if (over) return Promise.reject(new TypeError('The view is over.'))
    if (asking) return asking
    var mine = asking = real('/client/people/' + who + '/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      // Out of reach for a moment: asked again by whoever needs it next.
      if (r.status >= 500) throw new TypeError('The hub is away.')
      if (!r.ok) { end(); throw new TypeError('The view is over.') }
      return r.json()
    }).then(function (a) { return { pass: a.pass, of: mine } })
    mine.catch(function () { if (asking === mine) asking = null })
    return mine
  }
  var ranOut = function (now) { if (asking === now.of) asking = null }
  // What the app brought along itself (static.ts), and in an app what its shell answers. All else is asked of the hub.
  var OWN = native ? /^\/(assets|fonts|icons|emoji|app)\/|^\/([\w-]+\.(js|svg|png|webmanifest))?$/ : /^\/(assets|fonts|icons|emoji)\/|^\/([\w-]+\.(js|svg|png|webmanifest))?$/
  var hubs = function (address) {
    var at
    try { at = new URL(address, location.href) } catch (e) { return null }
    // An app's address has no origin to compare.
    return at.protocol === location.protocol && at.host === location.host && !OWN.test(at.pathname) ? at : null
  }
  var door = window.fetch = function (input, init) {
    var request = new Request(input, init)
    var at = hubs(request.url)
    if (request.method !== 'GET' && request.method !== 'HEAD') return Promise.resolve(new Response('{"error":"You are only looking."}', { status: 403, headers: { 'content-type': 'application/json' } }))
    if (!at) return real(request)
    var shows = function (again) {
      return ready().then(function (now) {
        // Never from what this device was given as himself, a picture is kept there for a year; nor does this leave anything there.
        var asked = new Request(request.clone(), { cache: 'no-store' })
        asked.headers.set('x-vocorum-view', now.pass)
        return real(asked).then(function (r) {
          // 410: the pass is over (401 to a device that is signed in no more). A file that is gone says the same, so once.
          if (r.status !== 410 && r.status !== 401) return r
          ranOut(now)
          return again ? shows(false) : r
        })
      })
    }
    return shows(true).then(function (r) {
      if (at.pathname !== '/client/state' || !r.ok) return r
      // His own view must never stand here under their name.
      return r.json().then(function (s) {
        if (s.me && s.me.id !== who) { end(); throw new TypeError('The view is over.') }
        // The hub names the device after the pass. A new pass is the same window still: under another name the page would begin anew, away from the open chat.
        if (s.device) s.device.id = 'view'
        return new Response(JSON.stringify(s), { status: r.status, headers: r.headers })
      })
    })
  }
  put(window, 'XMLHttpRequest', function () {
    var x = { upload: {}, readyState: 0, status: 0, open: nothing, setRequestHeader: nothing, getResponseHeader: function () { return null } }
    x.abort = function () { if (x.onabort) x.onabort() }
    x.send = function () { setTimeout(function () { if (x.onerror) x.onerror() }) }
    return x
  })
  put(navigator, 'sendBeacon', function () { return false })
  var Socket = window.WebSocket
  var Events = function (url) {
    var at = hubs(String(url).replace(/^ws/, 'http'))
    if (!at || at.pathname !== '/client/events' || over) {
      var none = new EventTarget()
      none.readyState = 3; none.send = nothing; none.close = nothing
      setTimeout(function () { if (none.onclose) none.onclose({ code: 1006, reason: '' }) })
      return none
    }
    var s = new Socket(url + '?view=1'), send = s.send.bind(s), shown = null
    // What this window shows is all it may say.
    s.send = function (words) { try { if (JSON.parse(words).op === 'focus') send(words) } catch (e) {} }
    // The first word on the line; until the hub has it, it says nothing.
    s.addEventListener('open', function () { ready().then(function (now) { shown = now; if (s.readyState === 1) send(JSON.stringify({ op: 'view', d: { pass: now.pass } })) }, function () { s.close() }) })
    s.addEventListener('close', function (e) { if (e.code === 4003 && shown) ranOut(shown); sockets = sockets.filter(function (x) { return x !== s }) })
    sockets.push(s)
    return s
  }
  Events.CONNECTING = 0; Events.OPEN = 1; Events.CLOSING = 2; Events.CLOSED = 3
  put(window, 'WebSocket', Events)
  put(window, 'EventSource', undefined)

  // Pictures, films and sound: an address of the hub's is fetched through the door, and the element gets the bytes.
  var bytes = {}, wanted = new WeakMap()
  var blob = function (at) {
    var key = at.pathname + at.search
    return bytes[key] || (bytes[key] = door(key).then(function (r) { if (!r.ok) throw new TypeError('No picture.'); return r.blob() }).then(function (b) { return URL.createObjectURL(b) }).catch(function (e) { delete bytes[key]; throw e }))
  }
  var set = Element.prototype.setAttribute, gone = Element.prototype.removeAttribute
  var KINDS = /^(IMG|VIDEO|AUDIO|SOURCE)$/
  var give = function (el, name, value) {
    var at = value && hubs(value), wants = wanted.get(el) || {}
    wanted.set(el, wants)
    wants[name] = value
    if (!at) return set.call(el, name, value)
    blob(at).then(function (url) { if (wants[name] === value) set.call(el, name, url + at.hash) }, function () { if (wants[name] === value && name === 'src') el.dispatchEvent(new Event('error')) })
  }
  Element.prototype.setAttribute = function (name, value) {
    if ((name === 'src' || name === 'poster') && KINDS.test(this.tagName)) return give(this, name, String(value))
    return set.call(this, name, value)
  }
  Element.prototype.removeAttribute = function (name) {
    var wants = wanted.get(this)
    if (wants) delete wants[name]
    return gone.call(this, name)
  }
  ;[[HTMLImageElement, 'src'], [HTMLMediaElement, 'src'], [HTMLSourceElement, 'src'], [HTMLVideoElement, 'poster']].forEach(function (pair) {
    var was = Object.getOwnPropertyDescriptor(pair[0].prototype, pair[1])
    Object.defineProperty(pair[0].prototype, pair[1], { configurable: true, enumerable: was.enumerable, get: was.get, set: function (v) { give(this, pair[1], String(v)) } })
  })
  // A press on an address of this hub's would open it with his own sign-in: a chat opens here, and anything else not at all.
  var tab = window.open
  var ours = function (address) { try { var at = new URL(address, location.href); return at.protocol === location.protocol && at.host === location.host ? at : null } catch (e) { return null } }
  put(window, 'open', function (url) { return url && ours(url) ? null : tab.apply(window, arguments) })
  // `auxclick`: the wheel, which opens a tab of its own.
  ;['click', 'auxclick'].forEach(function (press) { document.addEventListener(press, function (e) {
    var a = e.target.closest && e.target.closest('a[href]'), at = a && ours(a.href)
    if (!at || at.pathname + at.search === location.pathname + location.search) return
    e.preventDefault()
    if (at.pathname === '/' && at.hash && press === 'click') location.hash = at.hash
    else e.stopImmediatePropagation()
  }, true) })
  // A link that is made for one press and stands nowhere: no listener above hears of it.
  var pressed = HTMLElement.prototype.click
  HTMLAnchorElement.prototype.click = function () { if (this.isConnected || !this.hasAttribute('href') || !ours(this.href)) pressed.call(this) }
  var policy = document.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  var here = location.protocol + '//' + location.host
  policy.content = 'img-src blob: data: ' + ['/assets/', '/icons/', '/emoji/', '/favicon.svg', '/icon.svg', '/icon-192.png', '/icon-512.png'].map(function (p) { return here + p }).join(' ')
    + " https://cdn.discordapp.com https://media.discordapp.net https://images-ext-1.discordapp.net https://images-ext-2.discordapp.net https://i.ytimg.com; media-src blob: data: " + here + '/assets/ https://cdn.discordapp.com https://media.discordapp.net; frame-src https://www.youtube-nocookie.com https://player.vimeo.com; object-src \'none\'; form-action \'none\''
  document.head.append(policy)

  document.documentElement.dataset.view = ''
  window.vocorumView = {
    who: who, native: native,
    get over() { return over },
    onOver: function (f) { listeners.push(f); return function () { listeners = listeners.filter(function (x) { return x !== f }) } },
    /** His own page again, where he left it. */
    done: function () { var at = /[?&]at=([^&]*)/.exec(location.search); location.replace('/' + (at ? decodeURIComponent(at[1]).replace(/^(?!#).*/, '') : '')) },
  }
})()
