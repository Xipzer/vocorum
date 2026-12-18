// One line of text cut to the room it has, at a word where one fits, ending in an ellipsis. A
// textarea's placeholder cannot be given one by CSS (text-overflow does not reach it), so the
// message box's long names were cut by its edge mid-letter with nothing to say they went on.
import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'

let pen: CanvasRenderingContext2D | null | undefined
export function fitLine(text: string, room: number, font: string): string {
  pen ??= document.createElement('canvas').getContext('2d')
  if (!pen || room <= 0) return text
  pen.font = font
  const fits = (t: string) => pen!.measureText(t).width <= room
  if (fits(text)) return text
  const bare = text.replace(/…$/, '')
  const words = bare.split(' ')
  for (let n = words.length - 1; n > 1; n--) {
    const cut = `${words.slice(0, n).join(' ').replace(/[\s"'“‘.,:;·-]+$/, '')}…`
    if (fits(cut)) return cut
  }
  let n = bare.length
  while (n > 1 && !fits(`${bare.slice(0, n)}…`)) n--
  return `${bare.slice(0, n)}…`
}

/** `text` fitted to the inner width of the field, again whenever the field or its font changes; as
 *  it is where `on` is false (a computer's box keeps the whole name, cut by CSS where it can be). */
export function useFittedLine(text: string, field: RefObject<HTMLTextAreaElement | HTMLInputElement | null>, on = true): string {
  const [room, setRoom] = useState<{ width: number; font: string } | null>(null)
  useLayoutEffect(() => {
    const el = field.current
    if (!el || !on) return setRoom(null)
    const measure = () => {
      const s = getComputedStyle(el)
      const width = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
      const font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
      setRoom((r) => (r && r.width === width && r.font === font ? r : { width, font }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    let live = true
    void document.fonts?.ready.then(() => { if (live) { setRoom(null); measure() } })
    return () => { live = false; observer.disconnect() }
  }, [field, on])
  return useMemo(() => (room ? fitLine(text, room.width, room.font) : text), [text, room])
}
