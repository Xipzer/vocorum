/** Keeps words of his on this device. A full one has room again without the page's own timings (perf.ts), which are
 *  only a help to us. Throws where there is none even so. */
export function keepText(key: string, text: string) {
  try { localStorage.setItem(key, text) } catch (full) {
    if (localStorage.getItem('perf') === null) throw full
    localStorage.removeItem('perf')
    localStorage.setItem(key, text)
  }
}
