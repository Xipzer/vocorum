import type { GuildMember, HubState } from './api.ts'
import { Feedback, useFeedback } from './SettingsKit.tsx'
import { RoleChips, rolesToChange, useGuild } from './SettingsPeople.tsx'
/** Discord's Roles: what the person holds in the server the card was opened in, and what the reader may give and take of it. */
export function ProfileRoles({ state, guild, member, name }: { state: HubState; guild: string; member: GuildMember; name: string }) {
  const ctx = useGuild(state, guild)
  const feedback = useFeedback({ target: `roles:${guild}:${member.user_id}` })
  const { held, addable } = rolesToChange(ctx, member)
  if (!held.length && !addable.length && !feedback.text) return null
  return (
    <div className="profile-roles">
      <div className="profile-heading">Roles</div>
      <RoleChips ctx={ctx} member={member} name={name} label="Roles" run={feedback.run} />
      <Feedback text={feedback.text} />
    </div>
  )
}
