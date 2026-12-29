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

// As it opens a file, WebKit's reading thread asks the page's for something, and waits. A player whose file is taken away right then
// waits for that thread in turn, and the page stands for good (webkit.org/b/330831). So none is ended before it is open.
const opening = new WeakMap<HTMLMediaElement, Promise<void>>()

/** Of a player that has just been emptied: when it can have its next file. None where it can at once, as in every other app. */
export const stillOpens = (player: HTMLMediaElement) => opening.get(player)

export function playFromBlobs() {
  const { play, pause, load } = HTMLMediaElement.prototype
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
    for (const [film, end] of covers) if (!film.isConnected) end()
    if (!films.size && !covers.size) leaves.disconnect()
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
      const left = player && one.shown && !player.isConnected && player.paused && !opening.has(player)
      if (player && !left && (opening.has(player) || player.getAttribute('src')?.startsWith(one.blob))) continue
      given.delete(one)
      if (left && player.getAttribute('src')?.startsWith(one.blob)) empty(player, one.from)
      URL.revokeObjectURL(one.blob)
    }
  }

  // Its place in the file, which it has only once its first picture is there: jumping there with its length alone, WebKit says at
  // once that it has, and a film then told to play stood still for good. Until then the page reads the place it will have.
  const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
  const places = new WeakMap<HTMLMediaElement, { src: string; time: number }>()
  const placeOf = (player: HTMLMediaElement) => {
    const place = places.get(player)
    return place?.src === player.getAttribute('src') ? place : undefined
  }
  // WebKit's clock of a film that goes round stands at 0 from its second round on, though the film runs. (Loaded whole it has a right
  // one, but there WebKit jumps to the start itself, and that can stop the whole page.) It tells of each start: counted from there.
  const rounds = new WeakMap<HTMLMediaElement, number>()
  const timeOf = (player: HTMLMediaElement) => {
    const time = placeOf(player)?.time ?? clock.get!.call(player) as number, began = rounds.get(player)
    return time || began === undefined ? time : Math.min(player.duration, (performance.now() - began) / 1000 * player.playbackRate)
  }
  window.addEventListener('seeking', (e) => {
    const player = e.target as HTMLMediaElement
    if (player.loop && !player.paused && !clock.get!.call(player)) rounds.set(player, performance.now())
  }, true)
  for (const type of ['pause', 'emptied']) window.addEventListener(type, (e) => { rounds.delete(e.target as HTMLMediaElement) }, true)

  const set = (player: HTMLMediaElement, blob: string, time: number) => {
    rounds.delete(player)
    player.src = blob
    // One told of a place before it had a file keeps that for the next one too, and would jump by itself.
    clock.set!.call(player, 0)
    if (time) places.set(player, { src: blob, time })
    else places.delete(player)
  }

  // The player has its length and its place, or an error of its own, or another file by now.
  // `late`: it was still loading its own address. WebKit can tell the failure of that one only now and holds it for the file's:
  // the file loads all the same, but play() is refused from then on. Given once more, the file has no error.
  const opened = (player: HTMLMediaElement, blob: string, time: number, late: boolean) => new Promise<void>((done) => {
    const news = ['loadedmetadata', 'loadeddata', 'seeked', 'error', 'emptied']
    let again = false, went: number | undefined, open = () => {}
    const opens = new Promise<void>((is) => { open = is }).then(() => {
      if (opening.get(player) !== opens) return
      opening.delete(player)
      free()
    })
    opening.set(player, opens)
    const see = (e: Event) => {
      const src = player.getAttribute('src'), has = src === blob
      // Told late, it is of the file before this one, also where this one is taken away already and waits for its end.
      if (e.target !== player || (e.type === 'emptied' && (has || (src === null && opening.get(player) === opens)))) return
      if (e.type === 'error' && late && has) {
        late = false
        again = true
        return e.stopImmediatePropagation()
      }
      if (e.type === 'loadedmetadata' && again && has) {
        again = false
        e.stopImmediatePropagation()
        return set(player, blob, placeOf(player)?.time ?? time)
      }
      open()
      const place = placeOf(player)
      if (place && !/error|emptied/.test(e.type)) {
        if (went === undefined ? player.readyState <= HTMLMediaElement.HAVE_METADATA : e.type !== 'seeked') return
        if (went !== place.time) return clock.set!.call(player, went = place.time)
      }
      if (place) places.delete(player)
      for (const type of news) player.removeEventListener(type, see, true)
      done()
    }
    for (const type of news) player.addEventListener(type, see, true)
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
  // A film's last picture, over it and as large, until it has its own. It goes before that if the film leaves the page (`left`) or
  // gets another size.
  const covers = new Map<HTMLVideoElement, () => void>()
  const stand = (film: HTMLVideoElement, left: () => void) => {
    covers.get(film)?.()
    const still = document.createElement('canvas'), around = film.parentElement!, { style } = film, { width, height } = style
    const box = film.getBoundingClientRect(), { objectFit, objectPosition, borderRadius, opacity } = getComputedStyle(film)
    still.width = film.videoWidth
    still.height = film.videoHeight
    still.getContext('2d')?.drawImage(film, 0, 0, still.width, still.height)
    const held = { width: `${box.width}px`, height: `${box.height}px` }
    Object.assign(still.style, { position: 'absolute', left: '0', top: '0', ...held, objectFit, objectPosition, borderRadius, opacity, pointerEvents: 'none' })
    film.after(still)
    const from = still.getBoundingClientRect()
    still.style.left = `${box.left - from.left}px`
    still.style.top = `${box.top - from.top}px`
    // One of unknown size has that of its picture.
    Object.assign(style, held)
    const size = () => [film.offsetWidth, film.offsetHeight, around.clientWidth, around.clientHeight].join(), was = size()
    const sizes = new ResizeObserver(() => { if (size() !== was) gone() })
    const gone = () => {
      still.remove()
      // Its memory now, not when the page next tidies up: 4 MB for each pause.
      still.width = still.height = 0
      sizes.disconnect()
      if (covers.get(film) !== end) return
      covers.delete(film)
      if (style.width === held.width) style.width = width
      if (style.height === held.height) style.height = height
    }
    const end = () => { gone(); left() }
    covers.set(film, end)
    leaves.observe(document, { childList: true, subtree: true })
    sizes.observe(film)
    sizes.observe(around)
    return gone
  }

  // Told to pause or to jump, a film that plays is on the same way into that stop as one that leaves. So it is given its file anew,
  // which ends what plays, and it stands at that place in it. After a jump it is then told to play.
  const renewed = new WeakMap<HTMLMediaElement, Promise<void>>(), jumps = new WeakSet<HTMLMediaElement>()
  const plays = (player: HTMLMediaElement): player is HTMLVideoElement => player instanceof HTMLVideoElement && !player.paused && player.readyState > 0 && player.videoWidth > 0 && player.isConnected && player.hasAttribute('src')
  const renew = (film: HTMLVideoElement, time: number, jump: boolean) => {
    const src = film.getAttribute('src')!.split('#')[0]!, { playbackRate } = film, preload = film.getAttribute('preload')
    let left = () => {}
    const gone = stand(film, () => left())
    film.autoplay = false
    film.preload = 'metadata'
    set(film, src, time)
    film.playbackRate = playbackRate
    if (!jump) window.setTimeout(() => film.dispatchEvent(new Event('pause')))
    const ready = Promise.race([opened(film, src, time, false), new Promise<void>((done) => { left = done })]).then(() => {
      if (film.getAttribute('src') !== src) return
      if (preload === null) film.removeAttribute('preload')
      else film.setAttribute('preload', preload)
    }).finally(() => { if (renewed.get(film) === ready) renewed.delete(film) })
    renewed.set(film, ready)
    void ready.then(() => {
      const drawn = () => requestAnimationFrame(() => requestAnimationFrame(gone))
      if (film.getAttribute('src') !== src || (!jump && film.controls)) return drawn()
      // Its new picture can be the one before the last he saw. So where no controls lie under it, that one stays until the film
      // goes on or is told of another place. One that goes on may show its still until then.
      const first = new AbortController()
      for (const type of ['playing', 'seeking', 'emptied', 'error']) film.addEventListener(type, () => { first.abort(); drawn() }, { signal: first.signal })
      if (jump) window.setTimeout(gone, 1000)
    })
  }
  const give = (player: HTMLMediaElement, { src, url }: { src: string; url: URL }) => {
    const under = loading.get(player)
    if (under?.src === src) return under.done
    const done = fetched(player, src, url).finally(() => { if (loading.get(player)?.done === done) loading.delete(player) })
    loading.set(player, { src, done })
    return done
  }

  HTMLMediaElement.prototype.play = async function () {
    const file = own(this), under = file ? give(this, file) : renewed.get(this)
    if (!under) return play.call(this)
    const turn = {}, shown = this.isConnected
    starting.set(this, turn)
    await under
    if (starting.get(this) !== turn || (shown && !this.isConnected)) throw new DOMException('The play() request was interrupted.', 'AbortError')
    starting.delete(this)
    jumps.delete(this)
    return play.call(this)
  }
  HTMLMediaElement.prototype.pause = function () {
    const stops = starting.delete(this) && jumps.delete(this)
    if (plays(this)) return renew(this, this.currentTime, false)
    pause.call(this)
    // It has stopped for its jump already, which nobody was told.
    if (stops) queueMicrotask(() => this.dispatchEvent(new Event('pause')))
  }
  HTMLMediaElement.prototype.load = function () {
    starting.delete(this)
    jumps.delete(this)
    const opens = opening.get(this), src = this.getAttribute('src')
    // Emptied in the moment it got its file, it has not begun to open it, and nothing more is told of that one.
    const begun = this.networkState === HTMLMediaElement.NETWORK_LOADING || this.networkState === HTMLMediaElement.NETWORK_IDLE
    if (!opens || !begun) {
      opening.delete(this)
      covers.get(this as HTMLVideoElement)?.()
      return load.call(this)
    }
    void opens.then(() => { if (this.getAttribute('src') === src) load.call(this) })
  }
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    ...clock,
    get(this: HTMLMediaElement) { return timeOf(this) },
    set(this: HTMLMediaElement, time: number) {
      const place = placeOf(this)
      if (!Number.isFinite(time) || (!place && !plays(this))) return clock.set!.call(this, time)
      if (place) return void (place.time = Math.max(0, time))
      renew(this as HTMLVideoElement, Math.max(0, time), true)
      jumps.add(this)
      void this.play().catch(() => {})
    },
  })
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
