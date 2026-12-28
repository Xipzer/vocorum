// The address of a topic of Help. From whatever address of the hub it was written, the app opens it in itself: an agent writes the one
// it knows, and he reads it on a phone that has another.
const WHOLE = /^https?:\/\/[^\s/<>()#?]+\/#\/x\/help(?:\/([a-z-]+))?\/?$/
export const helpAddress = (hub: string, id: string) => `${hub}/#/x/help/${id}`
/** The way in the app that an address leads to; null for any other address. */
export function helpLink(url: string): string | null {
  const at = WHOLE.exec(url)
  return at && `#/x/help${at[1] ? `/${at[1]}` : ''}`
}
