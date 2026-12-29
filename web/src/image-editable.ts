/** A picture the editor can open: one in the page (not a photo the app holds), of a kind a canvas writes back. */
export const editable = (file: File | undefined) => Boolean(file && /^image\/(png|jpeg|webp|heic|heif|bmp)$/.test(file.type))
