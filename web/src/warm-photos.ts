import { THUMB, type Photo, type PhotoAccess, type PhotoLibrary } from './photos.ts'

export const PAGE = 60
// The library's first page as last listed, and the access it was listed with, kept while the page
// lives: the grid opens with it, as Discord's does, and is listed again behind it. Listed afresh on
// each opening, it opened on the camera alone for 300 to 430 ms every time (item 69).
export const kept: { now: { library: PhotoLibrary; access: PhotoAccess; photos: Photo[] } | null } = { now: null }
let warmed: PhotoLibrary | null = null
/** Reads that page, and the pictures of the rows it opens on, before the sheet is asked for (the
 *  message box takes the focus, a finger comes down on +): its first opening since the app started
 *  showed the camera alone, the photos popping in after it had risen (film 1, X031). Never asks for
 *  access: only where the person has given it. Tried once: from then on the sheet knows better. */
export async function warmPhotos(library: PhotoLibrary | null) {
  if (!library || warmed === library || kept.now?.library === library) return
  warmed = library
  try {
    const access = await library.status()
    if (access !== 'granted' && access !== 'limited') return
    const photos = await library.recent({ limit: PAGE })
    if (kept.now?.library === library) return
    kept.now = { library, access, photos }
    for (const p of photos.slice(0, 15)) new Image().src = library.thumb(p.id, THUMB)
  } catch { /* the sheet lists them itself */ }
}
