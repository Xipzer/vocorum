// A browser checks the spelling of a whole sentence again at the end of each word typed into it. A pasted line of a log or
// of data has no sentence ends: in WebKit each word after one of 7,000 letters held the box for half a second. Such a text
// is not checked, and is again once the long run is gone.

const RUN = 1000

export const longRun = (text: string) => text.length > RUN && text.split(/\n|[.!?]\s/).some((run) => run.length > RUN)

export function installSpelling() {
  // Only what was switched off here is switched on again: a field that is never checked stays so.
  const long = new WeakSet<HTMLTextAreaElement>()
  document.addEventListener('input', (e) => {
    const field = e.target
    if (!(field instanceof HTMLTextAreaElement)) return
    const was = long.has(field)
    if (!was && !field.spellcheck) return
    const is = longRun(field.value)
    if (is === was) return
    if (is) {
      field.setAttribute('spellcheck', 'false')
      long.add(field)
    } else {
      field.removeAttribute('spellcheck')
      long.delete(field)
    }
  }, true)
}
