// The chat's backdrop, on every theme and saved on this device: a dot pattern and the hue gradient
// (drawn above the dots). Until he chooses, the Vocorum theme shows its gradient and no dots, and
// every other theme shows neither. A choice holds in every theme. Only a choice sets an attribute
// on <html> (data-dots=on, data-gradient=on|off); CSS decides the rest, and /theme.js applies it
// before the first paint.
import { fromOtherWindow } from './other-window.ts'

export type ChatBackground = { dots: boolean; gradient: boolean }

/** What the theme shows when he has not chosen: the gradient is Vocorum's own. */
const themeGradient = () => !document.documentElement.dataset['theme']

export function savedChatBackground(): ChatBackground {
  const gradient = localStorage.getItem('chatGradient')
  return { dots: localStorage.getItem('chatDots') === 'on', gradient: gradient === 'on' || (gradient !== 'off' && themeGradient()) }
}

function apply() {
  const root = document.documentElement
  if (localStorage.getItem('chatDots') === 'on') root.dataset['dots'] = 'on'
  else delete root.dataset['dots']
  const gradient = localStorage.getItem('chatGradient')
  if (gradient === 'on' || gradient === 'off') root.dataset['gradient'] = gradient
  else delete root.dataset['gradient']
}

/** A switch he moved: kept as his choice, whatever the theme's own would be. */
export function saveChatBackground(value: ChatBackground, was: ChatBackground) {
  if (value.dots !== was.dots) {
    if (value.dots) localStorage.setItem('chatDots', 'on')
    else localStorage.removeItem('chatDots')
  }
  if (value.gradient !== was.gradient) localStorage.setItem('chatGradient', value.gradient ? 'on' : 'off')
  apply()
}

apply()
fromOtherWindow(['chatDots', 'chatGradient'], apply)
