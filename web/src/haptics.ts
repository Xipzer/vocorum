// Taps felt in the hand. iOS's WebKit ignores navigator.vibrate, so in the iPhone and iPad app
// (it lists "haptics") every tap goes to the app's own Haptics.swift through its `haptic` command;
// elsewhere navigator.vibrate where there is one (Android), else nothing.
//
// Kinds, as UIKit's: 'selection' (a value or a choice changes under the finger), 'light' /
// 'medium' / 'heavy' / 'soft' / 'rigid' (an impact: a hold that took, a detent reached, a swipe
// past its point), 'success' / 'warning' / 'error' (an outcome).
//
// The shared controls give their own, so a new screen has them without asking: a switch 'light', a
// choice in a group, a mark of a slider and an emoji 'selection', a reaction, a copy and a profile that opens 'light'.

import { appCan, invoke } from './native.ts'
import { fits } from './window-fits.ts'

export type HapticKind = 'selection' | 'light' | 'medium' | 'heavy' | 'soft' | 'rigid' | 'success' | 'warning' | 'error'

const PULSE: Record<HapticKind, number | number[]> = { selection: 4, light: 6, medium: 10, heavy: 16, soft: 6, rigid: 8, success: [8, 40, 8], warning: [12, 60, 12], error: [16, 50, 16, 50, 16] }

// On unless he turned it off on this device (Settings, Accessibility).
const KEY = 'haptics'
export const hapticsOn = () => localStorage.getItem(KEY) !== 'off'
export function setHaptics(on: boolean) {
  if (on) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, 'off')
}
/** Whether this device can be felt at all: the iPhone app, or a browser that can vibrate a phone. */
export const canFeel = () => appCan('haptics') || (typeof navigator.vibrate === 'function' && fits('(pointer: coarse)'))

/** One tap the page asked the app for. `at`: when (performance.now). `ms`: until the app had played it; none where it did not say so in a second. */
export type Tap = { s: HapticKind; at: number; ms?: number }
const listeners = new Set<(tap: Tap) => void>()
/** Each tap asked of the app, for the device's log (telemetry.ts): one asked for and not felt is then iOS's. */
export function onTap(fn: (tap: Tap) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** Plays a tap now. */
export function haptic(kind: HapticKind) {
  if (typeof document === 'undefined' || document.hidden || !hapticsOn()) return
  if (appCan('haptics')) {
    const from = performance.now()
    let told = false
    const tell = (ms?: number) => {
      if (told) return
      told = true
      clearTimeout(late)
      for (const fn of listeners) fn({ s: kind, at: from, ...(ms !== undefined && { ms }) })
    }
    const late = setTimeout(tell, 1_000)
    return void invoke('haptic', { kind }).then(() => tell(performance.now() - from), () => tell())
  }
  try { navigator.vibrate?.(PULSE[kind]) } catch { /* not allowed here */ }
}

/** Gets the engine ready for a tap about to come (a finger has come down on a hold or a drag),
 *  so the tap is on time. Only the app has anything to prepare. */
export function prepareHaptic(kind: HapticKind) {
  if (appCan('haptics') && hapticsOn()) void invoke('haptic_prepare', { kind }).catch(() => {})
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
