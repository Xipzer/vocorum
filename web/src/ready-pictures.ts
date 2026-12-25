// Pictures fetched and decoded before they are shown. An <img> new on the page paints nothing until its file has come and is
// decoded; with one that is held here, it paints it in its next frame. So what is to come next is asked for here, and goes
// into the page only once it is here. Held for as long as it is wanted: a photo is tens of megabytes decoded.

type Held = { img: HTMLImageElement; here: boolean; done: Promise<boolean> }

export function readyPictures() {
  const held = new Map<string, Held>()
  return {
    /** Asked for once. Resolves with whether it can be shown. `ahead`: he may never come to it, so what he looks at goes first. */
    ask(src: string, ahead = false): Promise<boolean> {
      const known = held.get(src)
      if (known) return known.done
      const img = new Image()
      if (ahead) img.fetchPriority = 'low'
      img.src = src
      // A browser can refuse to decode ahead what it shows all the same (a very large one).
      const one: Held = { img, here: false, done: img.decode().catch(() => {}).then(() => (one.here = img.naturalWidth > 0)) }
      held.set(src, one)
      return one.done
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
