// What only a command on the hub's or a machine's own computer can do: the command itself, copied by a press.
import { useCopyMark } from './clipboard.tsx'
import { Icon } from './icons.tsx'

export function CommandLine({ text }: { text: string }) {
  const { copied, copy } = useCopyMark()
  return (
    <button type="button" className="command-line" data-first-line="" onClick={() => void copy(text)} aria-label={`Copy ${text}`}>
      <code>{text}</code>
      <Icon name={copied ? 'check' : 'copy'} size={18} />
    </button>
  )
}
