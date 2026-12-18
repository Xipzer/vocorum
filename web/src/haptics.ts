// Taps felt in the hand. iOS's WebKit ignores navigator.vibrate, so in the iPhone and iPad app
// (it lists "haptics") every tap goes to the app's own Haptics.swift through its `haptic` command;
// elsewhere navigator.vibrate where there is one (Android), else nothing.
//
// Kinds, as UIKit's: 'selection' (a value or a choice changes under the finger), 'light' /
// 'medium' / 'heavy' / 'soft' / 'rigid' (an impact: a hold that took, a detent reached, a swipe
// past its point), 'success' / 'warning' / 'error' (an outcome).

import { appCan, invoke } from './native.ts'

export type HapticKind = 'selection' | 'light' | 'medium' | 'heavy' | 'soft' | 'rigid' | 'success' | 'warning' | 'error'

const PULSE: Record<HapticKind, number | number[]> = { selection: 4, light: 6, medium: 10, heavy: 16, soft: 6, rigid: 8, success: [8, 40, 8], warning: [12, 60, 12], error: [16, 50, 16, 50, 16] }

/** Plays a tap now. */
export function haptic(kind: HapticKind) {
  if (typeof document === 'undefined' || document.hidden) return
  if (appCan('haptics')) return void invoke('haptic', { kind }).catch(() => {})
  try { navigator.vibrate?.(PULSE[kind]) } catch { /* not allowed here */ }
}

/** Gets the engine ready for a tap about to come (a finger has come down on a hold or a drag),
 *  so the tap is on time. Only the app has anything to prepare. */
export function prepareHaptic(kind: HapticKind) {
  if (appCan('haptics')) void invoke('haptic_prepare', { kind }).catch(() => {})
}

// Only sends requested here give feedback. A socket echo, the HTTP receipt and recovery
// all settle the same nonce. Background history and another device's sends stay quiet.
const pending = new Map<string, 'sending' | 'uploaded'>()
export function sendFeedback(nonce: string, stage: 'sending' | 'uploaded' | 'success' | 'error' | 'cancel') {
  if (stage === 'sending') {
    if (pending.has(nonce)) return
    if (pending.size >= 128) pending.delete(pending.keys().next().value!)
    pending.set(nonce, stage)
    haptic('light')
  } else if (stage === 'uploaded') {
    if (pending.get(nonce) !== 'sending') return
    pending.set(nonce, stage)
    haptic('soft')
  } else if (pending.delete(nonce) && stage !== 'cancel') haptic(stage)
}
