// A walkthrough on the real app: which one runs, and at what step. It points and waits; it never presses, writes or sends.

import { useSyncExternalStore } from 'react'
import type { Found, Walk } from '../../../src/help/topics.ts'

export type Running = { topic: Found; walk: Walk; step: number; /** What he came for, once this is done. */ then?: Found }
let running: Running | null = null
const listeners = new Set<() => void>()
export function setWalk(next: Running | null) {
  running = next
  for (const hear of listeners) hear()
}
export const useWalk = () => useSyncExternalStore((hear) => (listeners.add(hear), () => void listeners.delete(hear)), () => running)
