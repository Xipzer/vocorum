// The open thread's linked sessions in the channel list: folded behind a count on its row, or
// always unfolded under it. Saved on this device.

import { useSyncExternalStore } from 'react'
import { fromOtherWindow } from './other-window.ts'

export type LinkedList = 'folded' | 'shown'

const listeners = new Set<() => void>()
const saved = (): LinkedList => (localStorage.getItem('linkedList') === 'shown' ? 'shown' : 'folded')

export function saveLinkedList(value: LinkedList) {
  if (value === 'shown') localStorage.setItem('linkedList', 'shown')
  else localStorage.removeItem('linkedList')
  tell()
}
const tell = () => { for (const fn of listeners) fn() }
fromOtherWindow(['linkedList'], tell)

export function useLinkedList() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }, saved)
}
