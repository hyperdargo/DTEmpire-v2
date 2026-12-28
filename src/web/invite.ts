import { PermissionsBitField } from 'discord.js';

/** What the features need, without Administrator. */
const PERMISSIONS = new PermissionsBitField([
  'ViewChannel', 'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'EmbedLinks', 'AttachFiles', 'ReadMessageHistory', 'AddReactions', 'MentionEveryone',
  'ManageMessages', 'ManageChannels', 'ManageRoles', 'ManageGuild', 'ManageNicknames', 'ManageThreads', 'ManageEvents', 'CreateEvents', 'ViewAuditLog',
  'KickMembers', 'BanMembers', 'ModerateMembers', 'MoveMembers', 'MuteMembers', 'Connect', 'Speak',
]);

export function inviteUrlFor(clientId: string): string {
  return `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: clientId, scope: 'bot applications.commands', permissions: PERMISSIONS.bitfield.toString() })}`;
}
