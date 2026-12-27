import { appSaid, failureText } from './failure.ts'
import { atHub } from './why-away.ts'

/** What to look at when the hub cannot be reached. */
export const checkFirst = () => (atHub() ? 'Check that Vocorum is running on this computer.' : 'Check this device is on your network.')

/** The hub answers, and refuses the Tailscale account this device is on: whose it is there, and the one way on.
 *  `whole` says both where no title stands above it. */
export function accountRefused(message: string): { title: string; note: string; whole: string } | undefined {
  if (/not on an allowed tailscale account/i.test(message)) return { title: 'Tailscale account not allowed', note: 'Sign in to Tailscale with your own account, or ask the owner to share the hub.', whole: 'Tailscale account not allowed. Sign in with your own, or ask the owner.' }
  if (/tailscale account belongs to someone else/i.test(message)) return { title: 'Another person’s Tailscale account', note: 'Sign in to Tailscale with your own account.', whole: 'Another person’s Tailscale account. Sign in to Tailscale with your own.' }
}

// Errors a person can act on, in plain words; the browser's own passkey messages are long
// and technical. What the app says of its own machinery is a plain string, and not his to read: then `what` he did not get.
export function loginError(e: unknown, what = 'Sign-in did not work. Try again.') {
  const name = e instanceof Error ? e.name : ''
  const message = e instanceof Error ? e.message : String(e)
  // The browser says the same thing for "cancelled" and "this device has no passkey here".
  if (name === 'NotAllowedError' || name === 'AbortError') return 'No passkey was used. On a new device, pair it with a code below.'
  if (name === 'InvalidStateError') return 'This device already has a passkey for the hub. Sign in instead.'
  if (/failed to fetch|networkerror|load failed/i.test(message)) return `Can't reach the hub. ${checkFirst()}`
  // Each with its one fix (the hub says which; an older hub only says "unknown or expired").
  if (/pairing code expired/i.test(message)) return 'This code has expired. Ask for a new one.'
  if (/pairing code already used/i.test(message)) return 'This code was already used. Ask for a new one.'
  if (/unknown pairing code/i.test(message)) return 'That code is not right. Check it against the other screen.'
  if (/(unknown or expired|already used or expired) pairing code/i.test(message)) return 'Expired, used or not found. Ask for a new code.'
  if (/too many wrong pairing codes/i.test(message)) return 'Too many wrong codes. Wait 10 minutes, then try again.'
  const refused = accountRefused(message)
  if (refused) return refused.whole
  if (/challenge expired/i.test(message)) return 'That took too long. Try again.'
  if (/not enrolled or its device was revoked/i.test(message)) return 'This device was signed out. Pair it again with a new code.'
  // Of the system's key store the app says what that said.
  if (/device key is missing/i.test(message)) return 'The sign-in key is gone from this device. Add it again with a new code.'
  if (/key store|keychain/i.test(message)) return 'Vocorum needs its sign-in key. Unlock this device, then try again.'
  // A hub that broke off, or is just closing, and gave no reason: its number says nothing to him.
  if (/^The hub(['’]s enrolment page)? answered \d+\b/.test(message)) return 'The hub could not do that now. Try again in a moment.'
  return typeof e === 'string' ? (appSaid(e) ?? what) : failureText(e, what)
}

// Approving with a passkey on a device that is already signed in.
export function approvalError(e: unknown) {
  const name = e instanceof Error ? e.name : ''
  if (name === 'NotAllowedError' || name === 'AbortError') return 'No passkey was used, so nothing changed. Approve again when ready.'
  if (name === 'InvalidStateError' || name === 'SecurityError') return "This device can't approve here. Approve on another of your devices."
  return failureText(e, 'Not approved. Try again.')
}

// What this device is called when its pairing code left the name to it: the kind of device and
// the browser, which is what tells two of one person's devices apart in Settings, Devices.
export function deviceName(ua = navigator.userAgent) {
  const kind = /iPad|Macintosh.*Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux computer' : 'Device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) && !/Chromium/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null
  return browser ? `${kind} (${browser})` : kind
}
