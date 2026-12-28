// What the app shows of a Discord server while its history comes: its picture, and how long it still takes.

const icons = new Map<string, Promise<string | null>>()

// Fetched here, as nothing of the person's is shown by an address of Discord's before the server is brought over.
export const iconOf = (server: string, icon: string) => {
  const url = `https://cdn.discordapp.com/icons/${server}/${icon}.png?size=96`
  const kept = icons.get(url)
  if (kept) return kept
  const read = fetch(url, { signal: AbortSignal.timeout(10_000) }).then(async (r) => (r.ok ? `data:image/png;base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}` : null)).catch(() => null)
  icons.set(url, read)
  void read.then((got) => got ?? icons.delete(url))
  return read
}

const pace = new Map<string, { at: number; read: number }>()
// Honest only once enough was read to go by.
export function minutesLeft(server: string, read: number, of: number): number | null {
  const from = pace.get(server), now = Date.now()
  if (!from || read < from.read) return void pace.set(server, { at: now, read }), null
  if (read >= of || now - from.at < 20_000 || read - from.read < 10) return null
  return Math.max(1, Math.ceil(((of - read) * (now - from.at)) / (read - from.read) / 60_000))
}
