// Where the sheets of a folder take an amber that is not for that: --warn is for fills and edges, --warn-text for words and
// --warn-icon for what is drawn thin. In the light theme they are three.
import fs from 'node:fs'
import path from 'node:path'

/** The rules that write `words` in the pale amber, and those in which something is `drawn` in it or in that of words, as "file: selector". */
export function ambers(folder: string) {
  const giving = (what: RegExp) => fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')).flatMap((f) =>
    [...fs.readFileSync(path.join(folder, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
      .filter(([, , rule]) => what.test(rule!)).map(([, of]) => `${f}: ${of!.trim().replace(/\s+/g, ' ')}`)).sort()
  return {
    words: giving(/(^|[\s;])color:\s*var\(--warn\)/),
    drawn: giving(/(^|[\s;])((background(-color)?|fill|stroke|border(-[a-z]+)?):[^;(]*var\(--warn(-text)?\)|--(state|signal):\s*var\(--warn\))/),
  }
}
