// What an agent asks, in one line: the lists (web/src) and the alerts say the same.

/** "A", "A and B", "A, B and C". */
export const together = (names: string[], word = 'and') => [names.slice(0, -1).join(', '), ...names.slice(-1)].filter(Boolean).join(` ${word} `)

/** The message a question's words are in: its buttons can be a message of their own. */
export const saidIn = (ask: { messageId: string; saidIn?: string } | undefined) => ask && (ask.saidIn ?? ask.messageId)

/** Where nobody has the words: its computer says only that it waits. */
export const ASKS_BARE = 'Asks you something'
/** Its words; with buttons alone what was said above them, or else the answers they offer. */
export const askWords = (ask: { text: string; before?: string; choices?: Array<{ label: string }> } | undefined) => ask && (ask.text || ask.before || together(ask.choices?.map((c) => c.label) ?? [], 'or'))
