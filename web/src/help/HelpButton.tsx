import { Icon } from '../icons.tsx'
import { goTo } from '../layers.ts'

export const HOME = '#/x/help'
export const goHelp = () => goTo(HOME)
export function HelpButton() {
  return <button className="icon-button help-button" title="Help" aria-label="Help" onClick={goHelp}><Icon name="help" /></button>
}
