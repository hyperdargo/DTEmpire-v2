import type { GuildMember, PartialGuildMember } from 'discord.js';
import type { App } from '../../core/app.js';
import { on, type EventDef } from '../../core/types.js';
import { describeSource, UNKNOWN } from './invites/logic.js';
import { joinOf, recordLeave } from './invites/store.js';
import { logEmbed, who } from './logs/describe.js';
import { autoroleOnJoin, autoroleOnUpdate, forgetPending } from './roles/autorole.js';
import { stateOf } from './state.js';
import { sendGreeting } from './welcome/deliver.js';

const time = (ms: number | null) => (ms ? `<t:${Math.floor(ms / 1000)}:R>` : 'unknown');

export async function onJoin(app: App, member: GuildMember): Promise<void> {
  const { invites, logs } = stateOf(app);
  // Each part stands alone: a missing permission for one must not stop the others.
  app.safely('community:autorole', () => autoroleOnJoin(app, member));
  const source = member.user.bot ? UNKNOWN : await invites.join(member);
  const inviter = source.kind === 'vanity' ? 'the server link' : source.inviterName;
  app.safely('community:welcome', () => sendGreeting(app, 'welcome', member, inviter));
  await logs.send(member.guild.id, 'member', logEmbed('added', member.user.bot ? 'Bot added' : 'Member joined', [
    `**Member:** ${who(member.user)}`, `**Account created:** ${time(member.user.createdTimestamp)}`, `**Invited by:** ${member.user.bot ? 'a server manager' : describeSource(source)}`,
  ]));
}

function inviterName(app: App, member: GuildMember | PartialGuildMember): string | null {
  const row = joinOf(app.db, member.guild.id, member.id);
  if (row?.kind === 'vanity') return 'the server link';
  return row?.inviterId ? app.client.users.cache.get(row.inviterId)?.displayName ?? null : null;
}

export async function onLeave(app: App, member: GuildMember | PartialGuildMember): Promise<void> {
  if (member.id === app.client.user?.id) return;
  recordLeave(app.db, member.guild.id, member.id, Date.now());
  forgetPending(app, member);
  if (member.user) app.safely('community:leave', () => sendGreeting(app, 'leave', member, inviterName(app, member)));
  const roles = member.partial ? [] : [...member.roles.cache.keys()].filter((id) => id !== member.guild.id).slice(0, 30);
  await stateOf(app).logs.send(member.guild.id, 'member', logEmbed('removed', 'Member left', [
    `**Member:** ${who(member.user ?? { id: member.id })}`, `**Joined:** ${time(member.joinedTimestamp)}`, ...(roles.length ? [`**Roles:** ${roles.map((id) => `<@&${id}>`).join(' ')}`] : []),
  ]));
}

export const joinEvents: EventDef[] = [
  on('guildMemberAdd', onJoin),
  on('guildMemberRemove', onLeave),
  on('guildMemberUpdate', (app, _before, after) => autoroleOnUpdate(app, after)),
  on('inviteCreate', (app, invite) => { if (invite.guild) stateOf(app).invites.created(invite.guild.id, invite); }),
  on('inviteDelete', (app, invite) => { if (invite.guild) stateOf(app).invites.deleted(invite.guild.id, invite.code); }),
  on('guildCreate', (app, guild) => stateOf(app).invites.load(guild)),
];
