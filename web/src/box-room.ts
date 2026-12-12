// The room a form standing in the message box has (a command's fields): from the end of the
// chat's header to the end of the box where the box rests, keyboard up or down. Written on the
// box as --box-room; the stylesheet sizes the form from it and, from what the form leaves, the
// list that opens above it (styles/33-slash-commands.css). The room does not depend on how tall
// the form is, so nothing is measured again when the form grows, shrinks or opens its list.
//
// Where the keyboard lies over the page (the iPhone app, keyboard.ts) the box rises over it by a
// transform on the keyboard's own clock: its resting place is reckoned from the keyboard's height,
// never read while it moves. Elsewhere the keyboard makes the chat itself shorter.

import { useLayoutEffect, type RefObject } from 'react'
import { KEYBOARD_EVENT, keyboardLift } from './keyboard.ts'

/** `inside`: an element in the box. */
export function useBoxRoom(inside: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = inside.current
    const chat = el?.closest<HTMLElement>('.chat'), footer = el?.closest<HTMLElement>('.footer'), box = el?.closest<HTMLElement>('.composer-box')
    const header = chat?.querySelector<HTMLElement>('.chat-header')
    if (!chat || !footer || !box || !header) return
    const measure = () => {
      // A wide window has no box of its own (its parts are the footer's): nothing to size there.
      const edge = box.getClientRects()[0]
      const value = edge ? `${Math.floor(chat.getBoundingClientRect().bottom - keyboardLift(chat) - (footer.getBoundingClientRect().bottom - edge.bottom) - header.getBoundingClientRect().bottom)}px` : ''
      if (box.style.getPropertyValue('--box-room') === value) return
      if (value) box.style.setProperty('--box-room', value)
      else box.style.removeProperty('--box-room')
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(chat)
    watch.observe(header)
    window.addEventListener(KEYBOARD_EVENT, measure)
    return () => {
      watch.disconnect()
      window.removeEventListener(KEYBOARD_EVENT, measure)
      box.style.removeProperty('--box-room')
    }
  }, [inside])
}
