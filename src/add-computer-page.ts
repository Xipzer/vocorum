// What the hub's short address shows on a computer that is to be added (add-computer.ts): the line, to be copied there and not carried over.
// The page comes without a certificate, so no clipboard is given to it: the line is marked and copied as by hand.

import crypto from 'node:crypto'
import { firstPage } from './first-page.ts'
import { ENROL_CSS, systemOf } from './private-listener.ts'

const COPY = `(function(){[].forEach.call(document.querySelectorAll('.copy'),function(b){b.onclick=function(){
var r=document.createRange(),s=getSelection(),ok=false;r.selectNodeContents(b.parentNode.querySelector('code'));s.removeAllRanges();s.addRange(r)
try{ok=document.execCommand('copy')}catch(e){}
b.textContent=ok?'Copied':/Mac/.test(navigator.platform)?'Press Command and C':'Press Ctrl and C'}})})()`
const POLICY = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${crypto.createHash('sha256').update(COPY).digest('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
const CSS = `${ENROL_CSS}button.button{width:100%;margin:12px 0 0;border:0;font-family:inherit;cursor:pointer}`

const OPEN = {
  windows: ['PowerShell', 'Press the Windows key, type powershell, press Enter.'],
  darwin: ['Terminal', 'Press Command and Space, type terminal, press Return.'],
  linux: ['a terminal', ''],
}
const plain = (words: string) => words.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))

export const addPage = (lines: { unix: string; windows: string }, userAgent: string) => ({
  policy: POLICY,
  html: firstPage({
    title: 'Add this computer', userAgent, css: CSS, end: `<script>${COPY}</script>`,
    side: (agent) => {
      const system = systemOf(agent)
      if (!system) return '<h1>Open this page on the computer you want to add</h1>'
      const [name, how] = OPEN[system]
      return `<h1>Add this computer</h1><ol><li>Open ${name}.${how && `<span class="sub">${how}</span>`}</li>
<li>Paste this line there and press ${system === 'darwin' ? 'Return' : 'Enter'}.<button type="button" class="button copy">Copy the line</button><code class="cmd">${plain(system === 'windows' ? lines.windows : lines.unix)}</code></li>
<li>Type the code that Vocorum shows you.</li></ol>`
    },
  }),
})
