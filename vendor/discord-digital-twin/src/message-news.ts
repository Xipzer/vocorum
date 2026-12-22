// What clients are told of a message, in one place.
//
// A change is stored first and told here after. One message's news go out one at a time, and each
// says the message as it is stored when its turn comes: whoever keeps the last thing it was told
// has what is kept, whichever change was the slower to tell. After a deletion nothing more is said.
import { GatewayDispatchEvents, type APIMessage } from 'discord-api-types/v10'
import type { Message, PrismaClient } from './generated/client.js'
import type { DiscordGateway } from './gateway.js'
import { messageToAPI } from './serializers.js'

export type Give = (message: APIMessage, guildId: string | undefined) => unknown

export class MessageNews {
  private turns = new Map<string, Promise<unknown>>()

  constructor(private prisma: PrismaClient) {}

  // Runs `task` once everything asked before for this message is told.
  turn<T>(id: string, task: () => Promise<T>): Promise<T> {
    const mine = (this.turns.get(id) ?? Promise.resolve()).then(task)
    const over = mine.then(() => undefined, () => undefined)
    this.turns.set(id, over)
    void over.then(() => {
      if (this.turns.get(id) === over) this.turns.delete(id)
    })
    return mine
  }

  // The message as it is stored now, or null when it is gone (then `give` is not called).
  tell(id: string, give: Give): Promise<APIMessage | null> {
    return this.turn(id, async () => {
      const row = await this.prisma.message.findUnique({ where: { id } })
      if (!row) return null
      const { message, guildId } = await this.read(row)
      await give(message, guildId)
      return message
    })
  }

  created(gateway: DiscordGateway, id: string): Promise<APIMessage | null> {
    return this.tell(id, (message, guildId) => gateway.broadcastMessageCreate(message, guildId ?? ''))
  }

  changed(gateway: DiscordGateway, id: string): Promise<APIMessage | null> {
    return this.tell(id, (message, guildId) => gateway.broadcast(GatewayDispatchEvents.MessageUpdate, { ...message, guild_id: guildId }))
  }

  deleted(gateway: DiscordGateway, id: string, channelId: string, guildId: string | null | undefined): Promise<void> {
    return this.turn(id, async () => {
      gateway.broadcast(GatewayDispatchEvents.MessageDelete, { id, channel_id: channelId, guild_id: guildId ?? undefined })
    })
  }

  async read(row: Message): Promise<{ message: APIMessage; guildId: string | undefined }> {
    const author = await this.prisma.user.findUniqueOrThrow({ where: { id: row.authorId } })
    const channel = await this.prisma.channel.findUnique({ where: { id: row.channelId } })
    const guildId = channel?.guildId ?? undefined
    const member = guildId ? await this.prisma.guildMember.findUnique({ where: { guildId_userId: { guildId, userId: row.authorId } }, include: { user: true } }) : null
    return { message: messageToAPI(row, author, guildId, member ?? undefined), guildId }
  }
}
