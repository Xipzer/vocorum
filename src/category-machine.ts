// Which computer a category is of. Kimaki names its category after the computer's own name ("Kimaki web-1.example.com"),
// the hub after what is left of it in small letters, digits and dashes ("web-1-example-com"). The hub and the app ask here.

/** A computer's own name as the hub writes one; empty when nothing of it is left. */
export const plainName = (hostname: string) =>
  hostname.replace(/\.(local|lan|home)$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '')

/** `aliases`: other names of a computer, in small letters, which go before a likeness. */
export function categoryMachine(category: string, machines: readonly string[], aliases: Readonly<Record<string, string>> = {}): string | null {
  const name = category.trim().toLowerCase(), own = /^kimaki\s+(.+)$/.exec(name)?.[1]
  const is = (said: string | undefined) => (said ? machines.find((m) => m.toLowerCase() === said) : undefined)
  const alias = [own, name].find((n) => n !== undefined && Object.hasOwn(aliases, n))
  return is(name) ?? is(own) ?? (alias === undefined ? undefined : aliases[alias]) ?? (own ? is(plainName(own)) : undefined) ?? null
}
