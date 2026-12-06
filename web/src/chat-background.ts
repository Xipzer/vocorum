// The Vocorum theme's chat backdrop, saved on this device: a dot pattern (off by default) and
// the hue gradient (on by default), drawn above the dots. Only a change from the default sets
// an attribute on <html>; CSS decides the rest, and /theme.js applies it before the first paint.

export type ChatBackground = { dots: boolean; gradient: boolean }

export function savedChatBackground(): ChatBackground {
  return { dots: localStorage.getItem('chatDots') === 'on', gradient: localStorage.getItem('chatGradient') !== 'off' }
}

export function applyChatBackground(value: ChatBackground) {
  const root = document.documentElement
  if (value.dots) root.dataset['dots'] = 'on'
  else delete root.dataset['dots']
  if (value.gradient) delete root.dataset['gradient']
  else root.dataset['gradient'] = 'off'
}

export function saveChatBackground(value: ChatBackground) {
  if (value.dots) localStorage.setItem('chatDots', 'on')
  else localStorage.removeItem('chatDots')
  if (value.gradient) localStorage.removeItem('chatGradient')
  else localStorage.setItem('chatGradient', 'off')
  applyChatBackground(value)
}

applyChatBackground(savedChatBackground())
