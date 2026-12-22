// Sound and video in the Linux app. WebKitGTK's player loads nothing from the app's own `hub:`
// address (error 4; it takes http, file and blob), while fetch reads it as any other. There a player
// gets the same file as a `blob:` at the moment it would load it, and not before. It is done here for
// every player of the page, so none needs to know. Nothing of this is installed anywhere else.

type Given = { player: WeakRef<HTMLMediaElement>; from: string; blob: string; shown: boolean }

const own = (player: HTMLMediaElement) => {
  const src = player.getAttribute('src')
  if (!src) return null
  const url = new URL(src, location.href)
  return url.protocol === location.protocol && url.host === location.host ? { src, url } : null
}

export function playFromBlobs() {
  const { play, pause } = HTMLMediaElement.prototype
  const given = new Set<Given>()
  const loading = new WeakMap<HTMLMediaElement, { src: string; done: Promise<boolean> }>()
  // Those told to play while their file is fetched; a pause in the meantime holds.
  const starting = new WeakMap<HTMLMediaElement, object>()
  // Its file could not be read either: the player's own error is let through, once.
  const refused = new WeakMap<HTMLMediaElement, string>()

  // A file goes with its player: when the player has another, or has left the page.
  const free = () => {
    for (const one of given) {
      const player = one.player.deref()
      const left = player && one.shown && !player.isConnected && player.paused
      if (player && !left && player.getAttribute('src')?.startsWith(one.blob)) continue
      given.delete(one)
      if (left && player.getAttribute('src')?.startsWith(one.blob)) {
        // Its own address again, should it come back; that this fails out there is no error of its file.
        player.addEventListener('error', (e) => { if (!player.isConnected) e.stopImmediatePropagation() }, { capture: true, once: true })
        player.setAttribute('src', one.from)
      }
      URL.revokeObjectURL(one.blob)
    }
  }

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
    player.src = blob + url.hash
    if (time) player.currentTime = time
    free()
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
    const player = e.target
    if (!(player instanceof HTMLMediaElement)) return
    const file = own(player)
    if (!file) return
    if (refused.get(player) === file.src) return void refused.delete(player)
    e.stopImmediatePropagation()
    const playing = !player.paused
    void give(player, file).then((ok) => {
      if (!ok) player.dispatchEvent(new Event('error'))
      else if (playing) void play.call(player).catch(() => {})
    })
  }, true)
  window.addEventListener('emptied', free, true)
}
