// Pictures fetched and decoded before they are shown. An <img> new on the page paints nothing until its file has come and is
// decoded; with one that is held here, it paints it in its next frame. So what is to come next is asked for here, and goes
// into the page only once it is here. Held for as long as it is wanted: a photo is tens of megabytes decoded.

type Held = { img: HTMLImageElement; here: boolean; done?: Promise<boolean> }

export function readyPictures() {
  const held = new Map<string, Held>()
  const get = (src: string, ahead: boolean) => {
    const known = held.get(src)
    if (known) return known
    const img = new Image(), one: Held = { img, here: false }
    if (ahead) img.fetchPriority = 'low'
    img.src = src
    held.set(src, one)
    return one
  }
  return {
    /** Fetched, not decoded: it can be asked for next. */
    fetch: (src: string) => void get(src, true),
    /** Asked for once. Resolves with whether it can be shown. `ahead`: he may never come to it, so what he looks at goes first. */
    ask(src: string, ahead = false): Promise<boolean> {
      const one = get(src, ahead)
      // A browser can refuse to decode ahead what it shows all the same (a very large one).
      return one.done ??= one.img.decode().catch(() => {}).then(() => (one.here = one.img.naturalWidth > 0))
    },
    holds: (src: string) => held.has(src),
    /** The picture itself, once it is decoded. */
    here: (src: string) => (held.get(src)?.here ? held.get(src)!.img : undefined),
    /** Lets go of all but these; one still on its way is called off. */
    keep(wanted: string[]) {
      for (const [src, { img }] of held) if (!wanted.includes(src)) { held.delete(src); img.removeAttribute('src') }
    },
  }
}
export type ReadyPictures = ReturnType<typeof readyPictures>
