import usual from '../../src/hub-ports.json' with { type: 'json' }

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

/** Where a hub is, from what was typed or pasted: a name or an IP address, alone, with a port, or in a web address. Null when it can be none of these. */
export function hubAddressOf(text: string): { host: string; port: string | null; web: 'http' | 'https' | null; code: string | null } | null {
  const t = text.trim()
  if (/^[0-9a-f]*(:[0-9a-f]*){2,}$/i.test(t)) return { host: t, port: null, web: null, code: null }
  const [, web, host, port, rest] = /^(?:(https?):\/\/)?(\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9._-]*)(?::(\d{1,5}))?([/?#].*)?$/i.exec(t) ?? []
  if (!host || Number(port ?? 1) < 1 || Number(port ?? 1) > 65535) return null
  return { host: host.replace(/^\[|\]$/g, ''), port: port ?? null, web: (web?.toLowerCase() as 'http' | 'https' | undefined) ?? null, code: /[?&]code=([a-z0-9]+)/i.exec(rest ?? '')?.[1] ?? null }
}

/** Whether a pasted text can be a code, or a part of one. */
export const canBeCode = (text: string) => /^[a-z0-9]{1,10}$/i.test(text.replace(/[\s-]/g, ''))

/** A port a hub may be on when nobody says otherwise: its own, or its setup page's. */
export const usualPort = (port: string): 'app' | 'setup' | null => {
  const at = usual.find((u) => u.app === Number(port) || u.setup === Number(port))
  return at ? (at.setup === Number(port) ? 'setup' : 'app') : null
}

/** A host with its port, as `hubAddressOf` reads it. */
export const withPort = (host: string, port: string | null) => (port ? `${host.includes(':') ? `[${host}]` : host}:${port}` : host)

/** What this tab remembers of a link he has seen: a sign of it, never the link, whose code lets a device in. The salt is the
 *  tab's own, so two links don't come to the same sign by chance. */
export function linkSign(link: string): string {
  const SALT = 'pair-link-salt', salt = sessionStorage.getItem(SALT) ?? crypto.getRandomValues(new Uint32Array(4)).join('.')
  sessionStorage.setItem(SALT, salt)
  let a = 0x811c9dc5, b = 5381
  for (const c of salt + link + salt) { const n = c.codePointAt(0)!; a = Math.imul(a ^ n, 0x01000193); b = Math.imul(b, 33) ^ n }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`
}
