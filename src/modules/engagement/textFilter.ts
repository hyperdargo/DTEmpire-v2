import type { GuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';

/** The bot must not publish what the member could not post there themselves. */
export function assertTextAllowed(app: App, member: GuildMember, channelId: string, ...texts: (string | null | undefined)[]): void {
  const text = texts.filter(Boolean).join('\n');
  const reason = text ? app.services.tryGet('textFilter')?.check(member, channelId, text) : null;
  if (reason) throw new UserError(reason);
}
