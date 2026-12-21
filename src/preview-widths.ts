// The widths the hub makes a picture's smaller copies in (attachments.ts). The page asks in the same ones
// (Media.tsx), so a picture drawn a few pixels wider or narrower is the copy it already has.
// Bound the disk variants, but keep the extra decoded width below 30% even on narrow tiles.
const PREVIEW_WIDTHS = [80, 100, 128, 160, 200, 256, 320, 400, 480, 560, 640, 800, 960, 1120, 1280, 1600, 1920]

/** The smallest copy at least this wide; null past the widest. */
export const previewSize = (width: number) => PREVIEW_WIDTHS.find((size) => size >= width) ?? null
