// Sign out. The session ends on the hub, and what this browser kept for the account goes
// with it, so the next person to sign in here starts clean: read marks, drafts, unsent voice
// notes, recent places and emoji, open boards, what was folded or dismissed, a share waiting
// to be sent, his chat wallpaper, the chats this device kept (message-cache.ts). What stays says how this device is set up and nothing about the person: theme,
// accent, text size and spacing, reduced motion, column widths, which speaker and microphone a call uses, every
// other choice Settings keeps on this device (a new one is named below),
// the stall log (no text, no ids), and the fresh-build guard of this tab.

import { api } from './api.ts'
import { discardShare } from './share-kept.ts'
import { forgetVoice } from './voiceDraft.ts'
import { forgetWallpaper } from './chat-wallpaper.ts'
import { forgetMessages } from './message-cache.ts'
import { forgetJustSent } from './just-sent.ts'

const KEPT = new Set(['theme', 'themeAuto', 'themeGradient', 'accent', 'appIcon', 'homeIcon', 'accentColour', 'activityColours', 'messageDisplay', 'groupSpace', 'chatFont', 'underlineLinks', 'timeFormat', 'themeBefore', 'themeGradientBefore', 'chatDots', 'chatGradient', 'linkedList', 'reduce-motion', 'state-shapes', 'haptics', 'video:playOnOpen', 'photos:quality', 'voice:noise', 'developer-mode', 'send:hold', 'send:join', 'column:rail', 'column:side', 'column:thread', 'membersList', 'voice:output', 'voice:input', 'perf'])
const WHY_OUT = 'out:why'
const KEPT_SESSION = new Set(['fresh:tried', WHY_OUT])

/** Why he is on the sign-in page without having logged out, said there until he is in again. */
export const whyOut = () => {
  try { return sessionStorage.getItem(WHY_OUT) } catch { return null }
}
export const setWhyOut = (words: string | null) => {
  try { if (words) sessionStorage.setItem(WHY_OUT, words); else sessionStorage.removeItem(WHY_OUT) } catch {}
}

let leaving = false
/** His own Log Out is under way. The hub ends the connection at once; that is no news to him, and a page that starts
 *  anew on it would cut off the clearing below. */
export const loggingOut = () => leaving
export async function signOut() {
  leaving = true
  try {
    await api.logout()
  } catch (e) {
    leaving = false
    throw e
  }
  await clearDevice()
  return startAnew()
}

/** The page starts anew. What waits for this waits until it is gone: a question that closed meanwhile would take its step
 *  out of the history, and that ends the reload. */
export function startAnew(): Promise<never> {
  location.reload()
  return new Promise(() => {})
}

/** What this device kept for the account goes, all of it. */
export async function clearDevice() {
  await Promise.allSettled([forgetVoice(), discardShare(), forgetWallpaper(), forgetMessages(), forgetJustSent()])
  // Last and in one go: nothing on the page writes a key back before the reload.
  try {
    for (const key of Object.keys(localStorage)) if (!KEPT.has(key)) localStorage.removeItem(key)
    for (const key of Object.keys(sessionStorage)) if (!KEPT_SESSION.has(key)) sessionStorage.removeItem(key)
  } catch {
    // Storage is unavailable: nothing was kept.
  }
}
