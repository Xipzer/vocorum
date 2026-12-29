/** The system of the computer this page is open on, or null on a phone or tablet. */
export function thisSystem(userAgent = navigator.userAgent): 'windows' | 'darwin' | 'linux' | null {
  if (/iPhone|iPad|iPod|Android/.test(userAgent) || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1)) return null
  return /Windows/.test(userAgent) ? 'windows' : /Macintosh/.test(userAgent) ? 'darwin' : /Linux|X11|CrOS/.test(userAgent) ? 'linux' : null
}
