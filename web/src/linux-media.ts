// Sound and video in the Linux app. WebKitGTK's player loads nothing from the app's own `hub:`
// address (error 4; it takes http, file and blob), while fetch reads it as any other. There a player
// gets the same file as a `blob:` at the moment it would load it, and not before. It is done here for
// every player of the page, so none needs to know. Nothing of this is installed anywhere else.
//
// A player that asks for the whole file at once (`preload` auto, which playing by itself or before its length is
// known means too) gets a buffer of 2 MB that wraps round, and GStreamer goes on reading there what it has written
// over: after a jump back a video of more than that stands still, or is at its end (gstreamer issues 208 and 3505).
// Asked for the length only, WebKit makes no such buffer. So each file is loaded that way first, and then as asked.

type Given = { player: WeakRef<HTMLMediaElement>; from: string; blob: string; shown: boolean }

/** The file it is told to play, where that is the page's own. One that names several forms of it (`<source>`) is told the first that
 *  can be played here: from then on it is as any other. */
const own = (player: HTMLMediaElement) => {
  const named = player.getAttribute('src'), src = named ?? [...player.querySelectorAll<HTMLSourceElement>(':scope > source')].find((one) => !one.type || player.canPlayType(one.type))?.getAttribute('src')
  if (!src) return null
  const url = new URL(src, location.href)
  if (url.protocol !== location.protocol || url.host !== location.host) return null
  if (named === null) player.setAttribute('src', src)
  return { src, url }
}

export function playFromBlobs() {
  const { play, pause } = HTMLMediaElement.prototype
  const given = new Set<Given>()
  const loading = new WeakMap<HTMLMediaElement, { src: string; done: Promise<boolean> }>()
  // Those told to play while their file is fetched; a pause in the meantime holds.
  const starting = new WeakMap<HTMLMediaElement, object>()
  // Its file could not be read either: the player's own error is let through, once.
  const refused = new WeakMap<HTMLMediaElement, string>()

  // Its own address again, should it come back; that this fails out there is no error of its file.
  const empty = (player: HTMLMediaElement, src: string) => {
    player.addEventListener('error', (e) => { if (!player.isConnected) e.stopImmediatePropagation() }, { capture: true, once: true })
    player.preload = 'none'
    player.setAttribute('src', src)
  }

  // A film that plays as it leaves the page is paused by WebKit, and about once in five hundred times nothing of the page moved again:
  // told to stop, the film's thread could still begin to wait for the page to paint its next picture, while the page waited for that
  // thread (as in webkit.org/b/170003; only where the page is painted without the graphics card, as this app's is). A player that is
  // told another file ends the one it had without such a wait. So it is told before WebKit's pause, which comes with the next task.
  const films = new Set<HTMLVideoElement>()
  const leaves = new MutationObserver(() => {
    for (const film of films) {
      if (film.isConnected) continue
      films.delete(film)
      const src = [...given].find((one) => one.player.deref() === film)?.from ?? film.getAttribute('src')
      if (src !== null) empty(film, src)
    }
    if (!films.size) leaves.disconnect()
  })
  window.addEventListener('play', (e) => {
    if (!(e.target instanceof HTMLVideoElement)) return
    films.add(e.target)
    leaves.observe(document, { childList: true, subtree: true })
  }, true)
  for (const type of ['pause', 'emptied']) window.addEventListener(type, (e) => { films.delete(e.target as HTMLVideoElement) }, true)

  // A file goes with its player: when the player has another, or has left the page.
  const free = () => {
    for (const one of given) {
      const player = one.player.deref()
      const left = player && one.shown && !player.isConnected && player.paused
      if (player && !left && player.getAttribute('src')?.startsWith(one.blob)) continue
      given.delete(one)
      if (left && player.getAttribute('src')?.startsWith(one.blob)) empty(player, one.from)
      URL.revokeObjectURL(one.blob)
    }
  }

  const set = (player: HTMLMediaElement, blob: string, time: number) => {
    player.src = blob
    if (time) player.currentTime = time
  }

  // The player has its length, or an error of its own, or another file by now.
  // `late`: it was still loading its own address. WebKit can tell the failure of that one only now and holds it for the file's:
  // the file loads all the same, but play() is refused from then on. Given once more, the file has no error.
  const opened = (player: HTMLMediaElement, blob: string, time: number, late: boolean) => new Promise<void>((done) => {
    const see = (e: Event) => {
      if (e.target !== player || (e.type === 'emptied' && player.getAttribute('src') === blob)) return
      if (e.type === 'error' && late && player.getAttribute('src') === blob) {
        late = false
        e.stopImmediatePropagation()
        return set(player, blob, time)
      }
      for (const type of ['loadedmetadata', 'error', 'emptied']) player.removeEventListener(type, see, true)
      done()
    }
    for (const type of ['loadedmetadata', 'error', 'emptied']) player.addEventListener(type, see, true)
  })

  const fetched = async (player: HTMLMediaElement, src: string, url: URL) => {
    const time = player.currentTime
    const file = await fetch(url.pathname + url.search, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
    if (player.getAttribute('src') !== src) return true
    if (!file) {
      refused.set(player, src)
      return false
    }
    const blob = URL.createObjectURL(file)
    given.add({ player: new WeakRef(player), from: src, blob, shown: player.isConnected })
    const { autoplay } = player, preload = player.getAttribute('preload'), late = player.networkState === HTMLMediaElement.NETWORK_LOADING
    player.autoplay = false
    player.preload = 'metadata'
    set(player, blob + url.hash, time)
    free()
    await opened(player, blob + url.hash, time, late)
    const now = player.getAttribute('src')
    // With another file it has been told anew how to load.
    if (now !== null && now !== blob + url.hash) return true
    if (preload === null) player.removeAttribute('preload')
    else player.setAttribute('preload', preload)
    player.autoplay = autoplay
    if (autoplay && now) void play.call(player).catch(() => {})
    return true
  }
  const give = (player: HTMLMediaElement, { src, url }: { src: string; url: URL }) => {
    const under = loading.get(player)
    if (under?.src === src) return under.done
    const done = fetched(player, src, url).finally(() => { if (loading.get(player)?.done === done) loading.delete(player) })
    loading.set(player, { src, done })
    return done
  }

  HTMLMediaElement.prototype.play = async function () {
    const file = own(this)
    if (!file) return play.call(this)
    const turn = {}, shown = this.isConnected
    starting.set(this, turn)
    await give(this, file)
    if (starting.get(this) !== turn || (shown && !this.isConnected)) throw new DOMException('The play() request was interrupted.', 'AbortError')
    starting.delete(this)
    return play.call(this)
  }
  HTMLMediaElement.prototype.pause = function () {
    starting.delete(this)
    pause.call(this)
  }
  // Loaded by itself, or played by its own controls: it has just failed, and gets the file now.
  window.addEventListener('error', (e) => {
    // Of several forms each says for itself that it failed.
    const player = e.target instanceof HTMLSourceElement ? e.target.parentElement : e.target
    if (!(player instanceof HTMLMediaElement)) return
    // Asked first: a player that is told its file stops.
    const playing = !player.paused, file = own(player)
    if (!file) return
    if (refused.get(player) === file.src) return void refused.delete(player)
    e.stopImmediatePropagation()
    void give(player, file).then((ok) => {
      if (!ok) player.dispatchEvent(new Event('error'))
      else if (playing) void play.call(player).catch(() => {})
    })
  }, true)
  window.addEventListener('emptied', free, true)
}
