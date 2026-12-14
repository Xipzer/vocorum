// Every stylesheet of the app, in cascade order. Between rules of equal weight the later sheet
// wins, so a surface's or a component's own sheet overrides the base without a longer selector,
// and a theme overrides them all. Components do not import CSS themselves: a new sheet goes here.

// 1. Base: tokens, the shell and every surface that has no sheet of its own. These were one file,
// written as a first build and then several passes over it, and they load in that file's order:
// a later file here often settles a tie with an earlier one, so the numbers are the order and a
// file must not move without checking what it wins and loses. One surface can sit in several
// files (its first build, its metrics, its states); the name says which part each one holds.
// Tokens, fonts and resets.
import './styles/01-tokens-base.css'
// The first build of each surface: rail and sidebar, chat, messages, composer, dialogs, phones, sheets, panels.
import './styles/02-rail-sidebar.css'
import './styles/03-user-panel.css'
import './styles/04-chat-header.css'
import './styles/05-messages.css'
import './styles/06-markdown.css'
import './styles/07-buttons-containers.css'
import './styles/08-composer.css'
import './styles/09-dialogs.css'
import './styles/10-login.css'
import './styles/11-phone-stack.css'
import './styles/12-status-dots.css'
import './styles/13-sheets-menus.css'
import './styles/14-overview.css'
import './styles/15-side-panels.css'
import './styles/16-linked-output-services.css'
import './styles/17-links-new-divider.css'
import './styles/18-columns.css'
import './styles/19-header-crumbs-search.css'
import './styles/20-chat-start-thread-cards.css'
import './styles/21-members-presence.css'
import './styles/22-desktop-frame.css'
// Discord's metrics, measured: geometry laid over the first build, desktop then phones.
import './styles/23-metrics-desktop.css'
import './styles/24-metrics-phone.css'
import './styles/25-metrics-hover-toolbar.css'
// The review pass: settles conflicts between the blocks above.
import './styles/26-review-pass.css'
// States: one spec per kind of control (hover, pressed, open, focus), and the tooltip.
import './styles/27-states.css'
import './styles/28-tooltip.css'
// Surfaces written after those passes, each whole in its file.
import './styles/29-panel-head-empty-states.css'
import './styles/30-message-rows.css'
import './styles/31-reactions.css'
import './styles/32-emoji-picker.css'
import './styles/33-slash-commands.css'
import './styles/34-warnings-inbox-errors.css'
import './styles/35-code-colours-status-shapes.css'
import './styles/36-loading.css'
import './styles/37-agent-markdown.css'
import './styles/38-composer-aids.css'
import './styles/39-threads-popout-relay.css'
import './styles/40-workspace.css'
// Discord's block rhythm in messages: the numbers that beat the earlier markdown and container rules.
import './styles/41-tables-block-rhythm.css'
// More surfaces, each whole in its file.
import './styles/42-list-pills-step-lines.css'
import './styles/43-inbox-requests.css'
import './styles/44-sign-in-welcome.css'
import './styles/45-switcher-shortcuts.css'
import './styles/46-share.css'
import './styles/47-direct-messages.css'
import './styles/48-reminders.css'
import './styles/49-member-rows-approvals.css'
// Late passes over the header, labels, the title bar and accessibility.
import './styles/50-narrow-header-admin.css'
import './styles/51-title-bar.css'
import './styles/52-accessibility.css'
// Surfaces added last.
import './styles/53-offline-skeleton-gaps.css'
import './styles/54-forum.css'
import './styles/55-voice.css'
import './styles/56-notifications.css'
import './styles/57-select-messages.css'
// Popouts, wide panels and wide screens, then the compact message display.
import './styles/58-popouts.css'
import './styles/59-wide.css'
import './styles/60-compact-messages.css'
import './styles/61-vocorum-commands.css'
import './styles/62-search-page.css'
import './styles/63-preview-info.css'
import './styles/64-secret-guard.css'
import './styles/65-job-card.css'
import './styles/66-dashboard.css'
import './styles/67-thread-card-bulk.css'
// 2. Surfaces.
import './running.css'
import './media.css'
import './composer.css'
import './attach-sheet.css'
import './image-editor.css'
import './settings.css'
// The chat on a phone, measured against Discord's iPhone app: after the surfaces it adjusts.
import './phone-chat.css'
// The channel list on a phone (the You bar, the list's head), measured the same way.
import './phone-list.css'
// 3. Components.
import './threads-panel.css'
import './thread-filter.css'
import './profile.css'
import './voice-note.css'
import './voice-room.css'
import './call-bubble.css'
import './agent-board.css'
import './board-blocks.css'
import './hub-update.css'
import './update-check.css'
import './card-edges.css'
import './send-way.css'
import './send-mark.css'
import './send-choices.css'
import './board-requests.css'
import './resume.css'
import './rename-thread.css'
import './calm-lists.css'
import './inbox-cards.css'
import './self-card.css'
import './history-buttons.css'
import './replicas.css'
import './channel-start.css'
// 4. Themes: Discord's Dark, then its Ash, Onyx and Light.
import './theme-discord-dark.css'
import './theme-discord-ash.css'
import './theme-discord-onyx.css'
import './theme-discord-light.css'
