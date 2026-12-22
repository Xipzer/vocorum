// Sign out. The session ends on the hub, and what this browser kept for the account goes
// with it, so the next person to sign in here starts clean: read marks, drafts, unsent voice
// notes, recent places and emoji, open boards, what was folded or dismissed, a share waiting
// to be sent, his chat wallpaper, the chats this device kept (message-cache.ts). What stays says how this device is set up and nothing about the person: theme,
// accent, text size and spacing, column widths, which speaker and microphone a call uses,
// the stall log (no text, no ids), and the fresh-build guard of this tab.

import { api } from './api.ts'
import { discardShare } from './Share.tsx'
import { forgetVoice } from './voiceDraft.ts'
import { forgetWallpaper } from './chat-wallpaper.ts'
import { forgetMessages } from './message-cache.ts'

// voice:input is where a microphone choice goes; today only the speaker has a picker.
const KEPT = new Set(['theme', 'themeAuto', 'themeGradient', 'accent', 'appIcon', 'homeIcon', 'accentColour', 'messageDisplay', 'groupSpace', 'chatFont', 'underlineLinks', 'timeFormat', 'column:rail', 'column:side', 'voice:output', 'voice:input', 'perf'])
const KEPT_SESSION = new Set(['fresh:tried'])

export async function signOut() {
  await api.logout()
  await Promise.allSettled([forgetVoice(), discardShare(), forgetWallpaper(), forgetMessages()])
  // Last and in one go: nothing on the page writes a key back before the reload.
  try {
    for (const key of Object.keys(localStorage)) if (!KEPT.has(key)) localStorage.removeItem(key)
    for (const key of Object.keys(sessionStorage)) if (!KEPT_SESSION.has(key)) sessionStorage.removeItem(key)
  } catch {
    // Storage is unavailable: nothing was kept.
  }
  location.reload()
}
