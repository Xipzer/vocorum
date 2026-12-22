// What an agent asks, in one line: the lists (web/src) and the alerts say the same.

/** "A", "A and B", "A, B and C". */
export const together = (names: string[], word = 'and') => [names.slice(0, -1).join(', '), ...names.slice(-1)].filter(Boolean).join(` ${word} `)

/** Its words, or the answers it offers when it only sent buttons. */
export const askWords = (ask: { text: string; choices?: Array<{ label: string }> } | undefined) => ask && (ask.text || together(ask.choices?.map((c) => c.label) ?? [], 'or'))
