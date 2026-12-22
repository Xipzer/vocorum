// What ":wo" offers in the message box: the emoji used before that match, newest first, as Discord ranks
// them, then the server's own, then the names that begin with it, then those that hold it.
const plain = (emoji: string) => emoji.replace(/\p{EMod}/gu, '').replaceAll('\uFE0F', '')
const slug = (name: string) => name.toLowerCase().replace(/[\s:]+/g, '_')

export function suggestEmoji(q: string, server: ReadonlyArray<{ emoji: string; name: string }>, standard: ReadonlyArray<readonly [emoji: string, name: string]>, used: readonly string[], toned: (emoji: string) => string) {
  const found = [
    ...server.filter((e) => e.name.toLowerCase().includes(q)).map((e) => ({ ...e, rank: 0 })),
    ...standard.flatMap(([emoji, name]) => {
      const at = slug(name).startsWith(q) ? 1 : name.toLowerCase().includes(q.replace(/_/g, ' ')) ? 2 : 0
      return at ? [{ emoji: toned(emoji), name: slug(name), rank: at }] : []
    }),
  ]
  const recent = new Map(used.map((emoji, i) => [plain(emoji), i - used.length] as const).reverse())
  return found.map((e) => ({ ...e, rank: recent.get(plain(e.emoji)) ?? e.rank })).sort((a, b) => a.rank - b.rank).slice(0, 10)
}
