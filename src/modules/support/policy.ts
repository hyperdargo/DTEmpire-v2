import { PermissionFlagsBits, type GuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import { UserError } from '../../core/errors.js';
import { typeSettings } from './settings.js';
import { TICKET_TYPES, type Ticket, type TicketStatus, type TicketType } from './types.js';

export type TicketAction = 'close' | 'reopen' | 'claim' | 'unclaim' | 'add' | 'remove' | 'rename' | 'transcript' | 'delete';
export interface Standing { manager: boolean; staff: boolean; opener: boolean; claimer: boolean }

const OPEN: readonly TicketStatus[] = ['open'];
const EITHER: readonly TicketStatus[] = ['open', 'closed'];
const ALLOWED_IN: Readonly<Record<TicketAction, readonly TicketStatus[]>> = {
  close: OPEN, reopen: ['closed'], claim: OPEN, unclaim: OPEN, add: OPEN, remove: OPEN, rename: EITHER, transcript: EITHER, delete: EITHER,
};

/** Why the action is refused, or null when it is allowed. */
export function refusal(action: TicketAction, who: Standing, status: TicketStatus): string | null {
  const allowed = who.manager || who.staff || (action === 'close' && who.opener);
  if (!allowed) return action === 'close' ? 'Only the person who opened this ticket or the staff team can close it.' : 'Only the staff team for this ticket can do that.';
  if (!ALLOWED_IN[action].includes(status)) return status === 'open' ? 'This ticket is still open.' : 'This ticket is already closed.';
  if (action === 'unclaim' && !who.claimer && !who.manager) return 'Only the person who claimed this ticket can release it.';
  return null;
}

export const isManager = (member: GuildMember): boolean => member.permissions.has(PermissionFlagsBits.ManageChannels);

export function isStaffFor(app: App, member: GuildMember, type: TicketType): boolean {
  const { staffRole } = app.settings.get(member.guild.id, typeSettings[type]);
  return isManager(member) || (!!staffRole && staffRole !== member.guild.id && member.roles.cache.has(staffRole));
}
export function staffTypes(app: App, member: GuildMember): TicketType[] {
  return TICKET_TYPES.filter((type) => isStaffFor(app, member, type));
}

export function assertAllowed(app: App, member: GuildMember, ticket: Ticket, action: TicketAction): void {
  if (ticket.guild_id !== member.guild.id) throw new UserError('That ticket is not in this server.');
  const reason = refusal(action, {
    manager: isManager(member),
    staff: isStaffFor(app, member, ticket.type),
    opener: ticket.user_id === member.id,
    claimer: ticket.claimed_by === member.id,
  }, ticket.status);
  if (reason) throw new UserError(reason);
}
