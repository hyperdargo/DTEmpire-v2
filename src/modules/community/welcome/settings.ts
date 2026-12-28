import { z } from 'zod';
import { defineSettings, type SettingField } from '../../../core/settings.js';
import { optionalId } from '../settingTypes.js';

const PLACEHOLDERS = 'You can use {user}, {username}, {server}, {membercount} and {inviter}.';
const fields = (what: string): SettingField[] => [
  { key: 'channelId', label: `${what} channel`, type: 'channel', help: 'Leave empty to turn this off.' },
  { key: 'message', label: `${what} message`, type: 'textarea', help: PLACEHOLDERS, max: 1500 },
  { key: 'embed', label: 'Show the message in an embed', type: 'toggle' },
  { key: 'card', label: 'Add an image card', type: 'toggle' },
];
const shape = (message: string) => ({
  channelId: optionalId,
  message: z.string().trim().max(1500, 'can be at most 1500 characters').default(message),
  embed: z.boolean().default(false),
  card: z.boolean().default(true),
});

export const welcomeSettings = defineSettings({
  id: 'community.welcome', title: 'Welcome messages', description: 'Greets people when they join.',
  schema: z.object({
    ...shape('Welcome {user} to **{server}**! You are member number {membercount}.'),
    dm: z.boolean().default(false),
    dmMessage: z.string().trim().max(1500, 'can be at most 1500 characters').default('Welcome to {server}!'),
  }),
  fields: [
    ...fields('Welcome'),
    { key: 'dm', label: 'Also send a direct message', type: 'toggle' },
    { key: 'dmMessage', label: 'Direct message text', type: 'textarea', help: PLACEHOLDERS, max: 1500 },
  ],
});
export const leaveSettings = defineSettings({
  id: 'community.leave', title: 'Leave messages', description: 'Says goodbye when someone leaves.',
  schema: z.object(shape('**{username}** left {server}. We are now {membercount} members.')),
  fields: fields('Leave'),
});
export type GreetingSettings = ReturnType<typeof leaveSettings.schema.parse>;
