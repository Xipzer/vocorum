// What the app's pairing takes from a scanned QR code: the app's own link, or the hub's setup page
// address with the code and the hub's fingerprint in it (what Add a device shows).
export function pairLinkOf(text: string): string | null {
  const t = text.trim()
  if (t.startsWith('vocorum://pair')) return t
  try {
    const url = new URL(t)
    const q = url.searchParams
    const [code, name, port, fp] = [q.get('code'), q.get('h'), q.get('p'), q.get('fp')]
    if (url.protocol !== 'http:' || !code || !name || !port || !fp) return null
    const address = url.hostname.replace(/^\[|\]$/g, '')
    return `vocorum://pair?${new URLSearchParams({ h: name, a: address, p: port, hp: url.port || '80', fp, c: code })}`
  } catch {
    return null
  }
}
