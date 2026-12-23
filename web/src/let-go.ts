/** A player that goes off the page gives up its file first. WebKit keeps one with preload="none" that was never played,
 *  and with it all the rows around it, for as long as the app is open. */
export function letGo(player: HTMLMediaElement) {
  if (!player.hasAttribute('src')) return
  player.removeAttribute('src')
  player.load()
}
