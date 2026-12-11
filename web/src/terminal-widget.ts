// The terminal's screen (xterm.js), loaded only when a terminal opens (Terminal.tsx imports this
// lazily). Its colours, font and size come from the active theme's tokens, read again whenever the
// theme or accent changes, never from xterm's own defaults.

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

export type Screen = { write: (data: Uint8Array | string) => void; focus: () => void; size: () => { cols: number; rows: number }; dispose: () => void }

export function mount(el: HTMLElement, { onInput, onResize }: { onInput: (data: string) => void; onResize: (cols: number, rows: number) => void }): Screen {
  const look = theme()
  const term = new Terminal({ ...look, cursorBlink: true, scrollback: 5000, allowProposedApi: false })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(el)
  fit.fit()
  term.onData(onInput)
  term.onResize(({ cols, rows }) => onResize(cols, rows))
  // The theme or accent changes on the root element: draw with the new tokens.
  const restyle = new MutationObserver(() => {
    const next = theme()
    term.options.theme = next.theme
    term.options.fontFamily = next.fontFamily
    term.options.fontSize = next.fontSize
    term.options.lineHeight = next.lineHeight
    fit.fit()
  })
  restyle.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-theme-gradient', 'data-accent', 'style', 'class'] })
  const sized = new ResizeObserver(() => fit.fit())
  sized.observe(el)
  return {
    write: (data) => term.write(data),
    focus: () => term.focus(),
    size: () => ({ cols: term.cols, rows: term.rows }),
    dispose: () => {
      restyle.disconnect()
      sized.disconnect()
      term.dispose()
    },
  }
}
