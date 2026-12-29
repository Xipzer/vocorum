// What only a command on the hub's or a machine's own computer can do: the command itself, copied by a press.
import { useGrows } from './card-grows.ts'
import { useCopyMark } from './clipboard.tsx'
import { Icon } from './icons.tsx'

export function CommandLine({ text }: { text: string }) {
  // Another command in its place can be longer: what stands below it goes with it.
  const { copied, copy } = useCopyMark(), grows = useGrows<HTMLButtonElement>()
  return (
    <button ref={grows} type="button" className="command-line" onClick={() => void copy(text)} aria-label={`Copy ${text}`}>
      <code>{text}</code>
      <Icon name={copied ? 'check' : 'copy'} size={18} />
    </button>
  )
}
