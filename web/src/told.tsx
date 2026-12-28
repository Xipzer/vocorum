// What a part shows by a measure of the page (where the list stands, what is in sight). Told to that part alone: as state of the
// whole chat it had every row of it gone through once more, as a rule before its first picture.
import { useSyncExternalStore, type ReactNode } from 'react'

export class Told<T> {
  private heard = new Set<() => void>()
  constructor(private value: T) {}
  get = () => this.value
  on = (tell: () => void) => {
    this.heard.add(tell)
    return () => void this.heard.delete(tell)
  }
  /** Before anything shows it. */
  start(value: T) { this.value = value }
  set(value: T) {
    if (value === this.value) return
    this.value = value
    for (const tell of this.heard) tell()
  }
}

export const useTold = <T,>(told: Told<T>) => useSyncExternalStore(told.on, told.get)

export function While<T>({ told, is, children }: { told: Told<T>; is: (value: T) => boolean; children: ReactNode }) {
  return is(useTold(told)) ? children : null
}
