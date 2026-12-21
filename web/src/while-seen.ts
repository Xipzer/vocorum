// Something read again and again only while the page can be seen: at once, then every `ms`; not at
// all while its window is hidden, and at once again when it is back.
export function whileSeen(run: () => void, ms: number): () => void {
  let timer: number | undefined
  const sync = () => {
    window.clearInterval(timer)
    if (document.visibilityState !== 'visible') return
    run()
    timer = window.setInterval(run, ms)
  }
  document.addEventListener('visibilitychange', sync)
  sync()
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', sync)
  }
}
