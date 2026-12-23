// What a person says of themselves on their profile: Discord's Bio, 190 characters, plain words with line breaks.
// Cleaned in one place, for the page to know what the hub will keep and to confirm it.
export const BIO_FEATURE = 'bio'
export const BIO_MAX = 190

/** The words as they are kept: line breaks as one character, no other control character, none that turns the order of
 *  what follows round (a link would read as another address), and at most one empty line between two. '' : none. */
export const bioText = (value: string) => value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '')
  // Line by line, not with / +$/: that one's time grows with the square of a row of spaces, and anybody may send a megabyte.
  .split('\n').map((line) => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
