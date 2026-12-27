// The terminal's screen (xterm.js), loaded only when a terminal opens (terminal-live.ts imports this
// lazily). Its colours, font and size come from the active theme's tokens, read again whenever the
// theme or accent changes, never from xterm's own defaults.

import { copyText } from './clipboard.tsx'
import { isMac } from './columns.ts'
import { keyOf } from './shortcut-keys.ts'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
// xterm's own rules (sanctioned in tests/stylesheets.test.ts): every one is scoped to .xterm and
// carries no colour of ours, so loading after our sheets changes nothing else.
import '@xterm/xterm/css/xterm.css'

const token = (style: CSSStyleDeclaration, name: string) => style.getPropertyValue(name).trim()

function theme(): { theme: ITheme; fontFamily: string; fontSize: number; lineHeight: number } {
  const style = getComputedStyle(document.documentElement)
  const ansi = Array.from({ length: 16 }, (_, i) => token(style, `--ansi-${i}`))
  const [black, red, green, yellow, blue, magenta, cyan, white, brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = ansi
  const accent = token(style, '--accent-rgb').split(/\s+/).join(', ')
  const size = parseFloat(token(style, '--fs-small')) || 14
  const line = parseFloat(token(style, '--lh-small')) || size * 1.3
  return {
    theme: {
      background: token(style, '--code-bg') || token(style, '--bg-3'),
      foreground: token(style, '--text'),
      cursor: token(style, '--accent'),
      cursorAccent: token(style, '--code-bg') || token(style, '--bg-3'),
      selectionBackground: `rgba(${accent}, 0.3)`,
      black, red, green, yellow, blue, magenta, cyan, white, brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite,
    },
    fontFamily: token(style, '--mono'),
    fontSize: size,
    lineHeight: line / size,
  }
}

export type Screen = { write: (data: Uint8Array | string, drawn?: () => void) => void; clear: () => void; focus: () => void; size: () => { cols: number; rows: number }; paste: (text: string) => void; appCursor: () => boolean; text: () => string; dispose: () => void }

export function mount(el: HTMLElement, { onInput, onResize }: { onInput: (data: string) => void; onResize: (cols: number, rows: number) => void }): Screen {
  const look = theme()
  // Off the page (he looks at something else) it has no size: it keeps the one it had.
  const refit = () => { if (el.clientWidth && el.clientHeight) fit.fit() }
  const term = new Terminal({ ...look, cursorBlink: true, scrollback: 5000, allowProposedApi: false })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(el)
  fit.fit()
  // Copy and paste as a terminal has them: Ctrl+Shift+C, or Ctrl+C with something selected, copies; Ctrl+V (with or
  // without Shift) is left to the browser, whose paste xterm takes. On a Mac both are Command and never reach here.
  term.attachCustomKeyEventHandler((e) => {
    if (isMac || !e.ctrlKey || e.metaKey || e.altKey) return true
    if (keyOf(e) === 'v') return false
    if (keyOf(e) !== 'c' || !(e.shiftKey || term.hasSelection())) return true
    e.preventDefault()
    if (e.type === 'keydown' && term.hasSelection()) {
      void copyText(term.getSelection())
      term.clearSelection()
    }
    return false
  })
  term.onData(onInput)
  term.onResize(({ cols, rows }) => onResize(cols, rows))
  // The theme or accent changes on the root element: draw with the new tokens.
  const restyle = new MutationObserver(() => {
    const next = theme()
    term.options.theme = next.theme
    term.options.fontFamily = next.fontFamily
    term.options.fontSize = next.fontSize
    term.options.lineHeight = next.lineHeight
    refit()
  })
  restyle.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-theme-gradient', 'data-accent', 'style', 'class'] })
  const sized = new ResizeObserver(refit)
  sized.observe(el)
  return {
    write: (data, drawn) => term.write(data, drawn),
    clear: () => term.reset(),
    focus: () => term.focus(),
    size: () => ({ cols: term.cols, rows: term.rows }),
    paste: (text) => term.paste(text),
    appCursor: () => term.modes.applicationCursorKeysMode,
    text: () => {
      if (term.hasSelection()) return term.getSelection()
      const { buffer } = term, lines: string[] = []
      for (let y = buffer.active.baseY + buffer.active.cursorY; y >= 0 && lines.length < 30; y--) {
        const line = buffer.active.getLine(y)
        if (line) lines.unshift(line.translateToString(true))
      }
      return lines.join('\n').trim()
    },
    dispose: () => {
      restyle.disconnect()
      sized.disconnect()
      term.dispose()
    },
  }
}
