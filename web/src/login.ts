import { failureText } from './failure.ts'

/** The hub answers, and refuses the Tailscale account this device is on: whose it is there, and the one way on. */
export function accountRefused(message: string): { title: string; note: string } | undefined {
  if (/not on an allowed tailscale account/i.test(message)) return { title: 'Tailscale account not allowed', note: "This device's Tailscale account is not allowed on this hub. Sign in to Tailscale with your own account, or ask the hub's owner to share the hub with you." }
  if (/tailscale account belongs to someone else/i.test(message)) return { title: 'Another person’s Tailscale account', note: 'On this hub, this device’s Tailscale account belongs to someone else. Sign in to Tailscale with your own account.' }
}

// Errors a person can act on, in plain words; the browser's own passkey messages are long
// and technical.
export function loginError(e: unknown) {
  const name = e instanceof Error ? e.name : ''
  const message = e instanceof Error ? e.message : String(e)
  // The browser says the same thing for "cancelled" and "this device has no passkey here".
  if (name === 'NotAllowedError' || name === 'AbortError') return 'No passkey was used. On a new device, pair it with a code below.'
  if (name === 'InvalidStateError') return 'This device already has a passkey for the hub. Sign in instead.'
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "Can't reach the hub. Check this device is on your network."
  // Each with its one fix (the hub says which; an older hub only says "unknown or expired").
  if (/pairing code expired/i.test(message)) return 'This code has expired. Ask who invited you for a new one, or use Add a device on your other device.'
  if (/pairing code already used/i.test(message)) return 'This code was already used. Ask who invited you for a new one, or use Add a device on your other device.'
  if (/unknown pairing code/i.test(message)) return 'That code is not right. Check it against the other screen.'
  if (/(unknown or expired|already used or expired) pairing code/i.test(message)) return 'Expired, used or not found. Ask who invited you for a new one, or use Add a device on your other device.'
  if (/too many wrong pairing codes/i.test(message)) return 'Too many wrong codes. Wait 10 minutes, then try again.'
  const refused = accountRefused(message)
  if (refused) return refused.note
  if (/challenge expired/i.test(message)) return 'That took too long. Try again.'
  if (/not enrolled or its device was revoked/i.test(message)) return 'This device was signed out. Pair it again with a new code.'
  // A hub that broke off, or is just closing, and gave no reason: its number says nothing to him.
  if (/^The hub answered \d+\.?$/.test(message)) return 'The hub could not do that now. Try again in a moment.'
  return failureText(e, 'Sign-in did not work. Try again.')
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
