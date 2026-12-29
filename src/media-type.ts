// What a file is, by the type it was sent with, for the hub's search and every place of the app that draws, lists
// or names one. A bot's type is a guess from the file's first bytes (discord.js), and an M4A begins as a video
// does: it comes as video/mp4. An ending that only a sound has is right then.

/** Endings only a sound has. */
export const SOUND = /\.(?:m4a|m4b|weba|mp3|oga|opus|wav|flac|aac)$/i

/** Picture, video or sound by its type; '' when the type says none of them, and its name may. */
export function mediaType(a: { filename?: string; content_type?: string }): 'image' | 'video' | 'audio' | '' {
  const kind = /^(image|video|audio)\//i.exec(a.content_type ?? '')?.[1]?.toLowerCase() as 'image' | 'video' | 'audio' | undefined
  return kind === 'video' && SOUND.test(a.filename ?? '') ? 'audio' : kind ?? ''
}

/** The same, and where the type says none of them, by the name's ending. */
export function mediaKind(a: { filename?: string; content_type?: string }): 'image' | 'video' | 'audio' | '' {
  const name = a.filename ?? ''
  return mediaType(a) || (/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name) ? 'image' : /\.(mp4|webm|mov|m4v)$/i.test(name) ? 'video' : /\.ogg$/i.test(name) || SOUND.test(name) ? 'audio' : '')
}
