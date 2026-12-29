// The hub's sign-in is kept where no script can read it. One that can be read was put there by another page of this host, over ours
// when the browser had no more room: it could be somebody else's. Gone before the hub is asked anything, so this page is signed out.
document.cookie.split(';').forEach(function (pair) {
  var name = pair.split('=')[0].trim()
  if (name !== '__Host-hub_session' && name !== 'hub_local_session') return
  document.cookie = name + '=; Path=/; Max-Age=0' + (name[0] === '_' ? '; Secure' : '')
  // An engine that takes `=name=value` keeps a cookie without a name, which is read and sent as if it had this one.
  ;['', '; Domain=' + location.hostname, '; Domain=' + location.hostname.split('.').slice(1).join('.')].forEach(function (of) {
    document.cookie = '=; Path=/; Secure; Max-Age=0' + of
  })
})
// Applies this device's theme and accent before the first paint, so a reload never flashes the default look.
// What a guest sees (view.js) is a page of its own: its script comes in before every other part, and only there.
var guest = /^\/view-as\/|[?&]view=\d/.test(location.pathname + location.search)
if (guest) document.write('<script src="/view.js"></scr' + 'ipt>')
try {
  var root = document.documentElement
  // Any theme by its id (themes.ts); a build without that theme's sheet shows Vocorum and corrects itself.
  // No saved theme is Discord's default, Dark (DEFAULT_THEME in themes.ts). Dark was once stored as "og".
  var theme = localStorage.getItem('theme') || 'dark'
  if (theme === 'og') localStorage.setItem('theme', (theme = 'dark'))
  if (localStorage.getItem('themeAuto') === 'on' && window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches) theme = 'light'
  if (theme && /^[a-z0-9-]+$/.test(theme) && theme !== 'vocorum') root.dataset.theme = theme
  // The browser's bar: the page's own colour is Dark's; Vocorum's frame is its own (BAR in themes.ts).
  if (theme === 'vocorum') document.querySelector('meta[name="theme-color"]').setAttribute('content', '#060608')
  var gradient = localStorage.getItem('themeGradient')
  if (gradient && /^[a-z0-9-]+$/.test(gradient)) root.dataset.themeGradient = gradient
  // The accent, as accent.ts applies it: his choice for every theme (a preset or a hex of his own)
  // over any theme, else the older Vocorum-only pink by its sheet rule.
  var presets = { blurple: '#5865f2', cyan: '#00d2ff', pink: '#ff2e88', green: '#028546', violet: '#8b5cf6', white: '#f2f3f5' }
  var accent = localStorage.getItem('accentColour')
  var hex = accent && (presets[accent] || (/^#[0-9a-f]{6}$/.test(accent) ? accent : null))
  if (hex) {
    var rgb = [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16) })
    var lin = rgb.map(function (c) { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) })
    var l = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
    var ink = (l + 0.05) / 0.053 > 1.05 / (l + 0.05) ? '#0a0a0d' : '#ffffff'
    root.dataset.accent = presets[accent] ? accent : 'custom'
    root.style.setProperty('--accent', hex)
    root.style.setProperty('--vocorum-accent', hex)
    root.style.setProperty('--accent-rgb', rgb.join(' '))
    root.style.setProperty('--accent-ink', ink)
    root.style.setProperty('--on-accent', ink)
    root.style.setProperty('--accent-glyph', 1.05 / (l + 0.05) < 1.5 ? '#0a0a0d' : '#ffffff')
    if (accent === 'pink') {
      root.style.setProperty('--busy', 'var(--cyan)')
      root.style.setProperty('--busy-rgb', '0 210 255')
    }
  } else if (localStorage.getItem('accent') === 'pink') root.dataset.accent = 'pink'
  // The activity colours he picked (activity-colours.ts); none: the usual ones.
  var activity = localStorage.getItem('activityColours')
  if (/^(pink|blurple|cyan)-(orange|pink|blurple|cyan)$/.test(activity || '')) root.dataset.activity = activity
  // Reduced motion, from the switch or the system (motion.ts).
  if (localStorage.getItem('reduce-motion') === 'on' || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) root.dataset.motion = 'reduce'
  // The app had a V at rest on the screen before this page (36-loading.css).
  if (window.vocorumShell && window.vocorumShell.mark) root.dataset.mark = ''
  // A shape for each state, from the switch or the system (state-shapes.ts).
  if (localStorage.getItem('state-shapes') === 'on' || (window.matchMedia && matchMedia('(prefers-contrast: more), (forced-colors: active)').matches)) root.dataset.shapes = ''
  if (localStorage.getItem('chatDots') === 'on') root.dataset.dots = 'on'
  var chatGradient = localStorage.getItem('chatGradient')
  if (chatGradient === 'on' || chatGradient === 'off') root.dataset.gradient = chatGradient
  // The page before this one ended for an update he pressed (update-press.ts). The address and its entry are as they were, and
  // that page's picture stays, where the browser can keep it, until this one has opened where he was (styles/36-loading.css).
  // Where there is no picture, this is a start as any other, with its sign.
  var press = JSON.parse(localStorage.getItem('update:press') || sessionStorage.getItem('update:press'))
  if (press && press.back && Math.abs(Date.now() - press.at) < 1800000) {
    history.replaceState(press.back.state, '', press.back.url)
    var bare = function () { delete root.dataset.back }
    if ('onpagereveal' in window) {
      root.dataset.back = ''
      addEventListener('pagereveal', function (e) { if (e.viewTransition) e.viewTransition.ready.catch(bare); else bare() })
    }
    document.head.appendChild(document.createElement('style')).textContent = '@view-transition { navigation: auto }'
  }
} catch (e) {}
// What every start asks the hub first goes now, while the page's big script is still being read: who is signed in, the state,
// and the chat in the address. The page takes an answer only where it would have asked the same, word for word (ahead.ts).
// Not in a guest's page: its door to the hub (view.js) is not there yet.
if (!guest) (function () {
  var asked = window.askedAhead = {}
  var ask = function (path, headers) {
    if ('__TAURI_INTERNALS__' in window && typeof DecompressionStream !== 'undefined') headers['x-vocorum-packed'] = 'gzip'
    var stop = new AbortController(), answer = fetch(path, { headers: headers, credentials: 'same-origin', signal: stop.signal })
    answer.catch(function () {})
    asked[path] = { headers: headers, answer: answer, stop: stop }
  }
  try {
    // The line to the hub before them: what it says from here on waits for the page, so nothing falls between the state and
    // the line, and nothing is asked twice. In the apps it is the shell's, mostly open before (native.ts takes over what it
    // said); in a browser the hub keeps it under this name until the page opens it (src/held-line.ts).
    var app = window.__TAURI_INTERNALS__, line = 'app'
    if (app) {
      var joined = window.lineAhead = { heard: [] }
      joined.id = app.transformCallback(function (raw) { joined.take ? joined.take(raw) : joined.heard.push(raw) })
      app.invoke('events_subscribe', { channel: { id: joined.id, toJSON: function () { return '__CHANNEL__:' + joined.id } }, pieces: /Windows/.test(navigator.userAgent) })
        .catch(function () { delete window.lineAhead })
    }
    var owner = localStorage.getItem('messagesOwner'), next = JSON.parse(localStorage.getItem('askAhead'))
    if (!owner || !next || next.owner !== owner) return
    if (!('__TAURI_INTERNALS__' in window)) line = window.lineName = Array.prototype.join.call(crypto.getRandomValues(new Uint32Array(3)), '-')
    ask('/client/auth/status', {})
    ask('/client/state', { 'x-vocorum-state': next.state, 'x-vocorum-line': line })
    var chat = /^#\/c\/(\d+)$/.exec(location.hash), seen = JSON.parse(localStorage.getItem('seen:' + owner)) || {}
    if (chat) {
      // The page before may have handed this one what it had of that chat (held-answers.ts): then the hub tells only what differs.
      var page = '/client/channels/' + chat[1] + '/messages?limit=50', handed = JSON.parse(sessionStorage.getItem('held:handed'))
      var had = handed && handed[2] === owner && handed[3] === '1' && handed[1].filter(function (one) { return one[0] === page })[0]
      ask(page + '&read=' + (seen[chat[1]] || '0') + (next.more || ''), had ? { 'x-vocorum-had': had[1], 'x-vocorum-changes': '1' } : { 'x-vocorum-had': '' })
    }
    // What nobody has taken by then (ahead.ts) holds none of the browser's few connections any longer.
    setTimeout(function () { for (var path in asked) asked[path].stop.abort() }, 10000)
  } catch (e) {}
})()
