import type { KeyboardEvent } from 'react'

/** What a line or a picture needs to be pressed with a pointer and with a key alike, where a `<button>` cannot stand. */
export const pressable = (run: () => void) => ({
  role: 'button' as const,
  tabIndex: 0,
  onClick: run,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    run()
  },
})
