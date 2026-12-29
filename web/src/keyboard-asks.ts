// What a field asks of a phone's keyboard. Without any of these it takes sentences: a capital at the start, words corrected,
// quotes and dashes made nicer.

/** A name in the program, a path, an address, a key: it stands there as it is typed. */
export const AS_TYPED = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const
/** What he looks for: the same, and Search on the Return key. */
export const FINDS = { ...AS_TYPED, enterKeyHint: 'search' } as const
/** What he calls somebody or something of his: no word of a language, so nothing corrects it. */
export const NAME = { autoCapitalize: 'words', autoCorrect: 'off' } as const
