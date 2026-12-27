// Makes a picture smaller off the page's own thread, so nothing on screen waits for it (photo-size.ts).
type Ask = { n: number; picture: Blob; longest: number; quality: number; large: boolean }
const at = self as unknown as { onmessage: ((e: MessageEvent<Ask>) => void) | null; postMessage: (said: { n: number; small?: Blob; as?: true }) => void }

at.onmessage = async ({ data: { n, picture, longest, quality, large } }) => {
  try {
    const whole = await createImageBitmap(picture)
    if (large && Math.max(whole.width, whole.height) <= longest) {
      whole.close()
      return at.postMessage({ n, as: true })
    }
    const by = Math.min(1, longest / Math.max(whole.width, whole.height)), width = Math.round(whole.width * by), height = Math.round(whole.height * by)
    const canvas = new OffscreenCanvas(width, height), pen = canvas.getContext('2d')!
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(whole, 0, 0, width, height)
    whole.close()
    at.postMessage({ n, small: await canvas.convertToBlob({ type: 'image/jpeg', quality }) })
  } catch {
    at.postMessage({ n })
  }
}
// It is there: a page that never hears this makes its pictures itself.
at.postMessage({ n: 0 })
