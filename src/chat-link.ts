// The address of a chat or of one of its messages, as "Copy Link" and "Copy Message Link" give it (https://hub.example/#/c/1/2),
// or as Discord does. From whatever address of the hub it was copied: whether the chat is one of this hub's is asked by its id.
const AT = String.raw`https?:\/\/(?:(?:\w+\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/|[^\s/<>()#?]+\/#\/c\/)(\d+)(?:\/(\d+))?\/?`

/** Every such address in a text, with the brackets round it: 1 is the chat, 2 the message. */
export const CHAT_LINKS = new RegExp(`<?${AT}(?![\\w/])>?`, 'g')
const WHOLE = new RegExp(`^${AT}$`)
/** The chat, and the message in it, that an address leads to; null for any other address. */
export function chatLink(url: string): { channel: string; message?: string } | null {
  const at = WHOLE.exec(url)
  return at && { channel: at[1]!, ...(at[2] && { message: at[2] }) }
}
