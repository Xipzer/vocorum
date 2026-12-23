// Vocorum deliberately labels bot accounts BOT wherever a name is shown.
export function BotTag() {
  return <span className="bot-tag">BOT</span>
}
/** A person who reads only what the owner shares. */
export function GuestTag() {
  return <span className="bot-tag guest-tag">GUEST</span>
}
