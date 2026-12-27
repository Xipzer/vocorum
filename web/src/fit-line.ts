// One line of text cut to the room it has, at a word where one fits, ending in an ellipsis. A
// textarea's placeholder cannot be given one by CSS (text-overflow does not reach it), so the
// message box's long names were cut by its edge mid-letter with nothing to say they went on.
import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { signsOf } from '../../src/signs.ts'

let pen: CanvasRenderingContext2D | null | undefined
export function fitLine(text: string, room: number, font: string): string {
  pen ??= document.createElement('canvas').getContext('2d')
  // No room known (a field not laid out, or not on the page): the text as it is, never cut to nothing.
  if (!pen || !(room > 0)) return text
  pen.font = font
  const fits = (t: string) => pen!.measureText(t).width <= room
  if (fits(text)) return text
  const bare = text.replace(/…$/, '')
  const words = bare.split(' ')
  for (let n = words.length - 1; n > 1; n--) {
    const cut = `${words.slice(0, n).join(' ').replace(/[\s"'“‘.,:;·-]+$/, '')}…`
    if (fits(cut)) return cut
  }
  const signs = signsOf(bare)
  while (signs.length > 1 && !fits(`${signs.join('')}…`)) signs.pop()
  return `${signs.join('')}…`
}

/** `text` fitted to the inner width of the field, again whenever the field or its font changes; as
 *  it is where `on` is false (a computer's box keeps the whole name, cut by CSS where it can be).
 *  The field is whichever element the ref holds now: a box can put a new one in its row (the message box
 *  does after a voice note), and the old one, off the page, has no width to fit to. */
export function useFittedLine(text: string, field: RefObject<HTMLTextAreaElement | HTMLInputElement | null>, on = true): string {
  const [room, setRoom] = useState<{ width: number; font: string } | null>(null)
  const [el, setEl] = useState<HTMLTextAreaElement | HTMLInputElement | null>(null)
  useLayoutEffect(() => { if (field.current !== el) setEl(field.current) })
  useLayoutEffect(() => {
    if (!el || !on) return setRoom(null)
    const measure = () => {
      if (!el.isConnected) return
      const s = getComputedStyle(el)
      const width = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
      const font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
      if (!(width > 0)) return setRoom(null)
      setRoom((r) => (r && r.width === width && r.font === font ? r : { width, font }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    let live = true
    void document.fonts?.ready.then(() => { if (live) { setRoom(null); measure() } })
    return () => { live = false; observer.disconnect() }
  }, [el, on])
  return useMemo(() => (room ? fitLine(text, room.width, room.font) : text), [text, room])
}
