import { z } from 'zod';
import { defineSettings } from '../../core/settings.js';
import { assertHas, assertMayPing } from './save.js';
import { DEFAULT_EMOJI, parseStarEmoji } from './starboard/logic.js';
import { isTimeZone } from './birthdays/dates.js';

/** An unset channel or role is stored as ''; null is accepted too, so a form can clear the field either way. */
const snowflake = z.string().regex(/^(\d{17,20})?$/, 'is not a valid Discord ID').nullish().transform((v) => v ?? '');
const snowflakes = z.array(z.string().regex(/^\d{17,20}$/, 'contains an invalid Discord ID')).max(50).default([]);

export const levelingSettings = defineSettings({
  id: 'engagement.leveling',
  title: 'Leveling',
  description: 'XP for chatting and talking, level-up messages and exceptions.',
  schema: z.object({
    enabled: z.boolean().default(true),
    messageXp: z.number().int().min(0).max(1_000).default(15),
    cooldownSeconds: z.number().int().min(5).max(86_400).default(60),
    voiceXp: z.number().int().min(0).max(1_000).default(5),
    multiplier: z.number().min(0.1).max(10).default(1),
    announce: z.enum(['off', 'current', 'channel']).default('off'),
    announceChannel: snowflake,
    message: z.string().trim().min(1).max(500).default('{user} reached **level {level}**!'),
    stackRewards: z.boolean().default(true),
    noXpChannels: snowflakes,
    noXpRoles: snowflakes,
  }),
  fields: [
    { key: 'enabled', label: 'Members earn XP', type: 'toggle' },
    { key: 'messageXp', label: 'XP per message', type: 'number', min: 0, max: 1_000 },
    { key: 'cooldownSeconds', label: 'Seconds between messages that count', type: 'number', min: 5, max: 86_400 },
    { key: 'voiceXp', label: 'XP per minute in voice', type: 'number', min: 0, max: 1_000, help: 'Not earned alone, deafened or in the AFK channel.' },
    { key: 'multiplier', label: 'Server XP multiplier', type: 'number', min: 0.1, max: 10 },
    { key: 'announce', label: 'Level-up message', type: 'select', options: [{ value: 'off', label: 'Off' }, { value: 'current', label: 'Where the member is chatting' }, { value: 'channel', label: 'In the channel below' }] },
    { key: 'announceChannel', label: 'Level-up channel', type: 'channel' },
    { key: 'message', label: 'Level-up text', type: 'textarea', help: 'You can use {user}, {username}, {level} and {server}.' },
    { key: 'stackRewards', label: 'Keep earlier reward roles', type: 'toggle', help: 'Off: members only keep the role of their highest reward level.' },
    { key: 'noXpChannels', label: 'Channels without XP', type: 'channels' },
    { key: 'noXpRoles', label: 'Roles without XP', type: 'roles' },
  ],
});

export const giveawaySettings = defineSettings({
  id: 'engagement.giveaways',
  title: 'Giveaways',
  description: 'Options shared by every giveaway in the server.',
  schema: z.object({ pingRole: snowflake }),
  fields: [{ key: 'pingRole', label: 'Role to ping for new giveaways', type: 'role' }],
  authorize: (actor, next) => assertMayPing(actor, next.pingRole),
});

export const suggestionSettings = defineSettings({
  id: 'engagement.suggestions',
  title: 'Suggestions',
  description: 'Where member suggestions are posted.',
  schema: z.object({ channel: snowflake }),
  fields: [{ key: 'channel', label: 'Suggestion channel', type: 'channel' }],
});

export const birthdaySettings = defineSettings({
  id: 'engagement.birthdays',
  title: 'Birthdays',
  description: 'A daily announcement and an optional role for the day.',
  schema: z.object({
    channel: snowflake,
    role: snowflake,
    timeZone: z.string().trim().refine(isTimeZone, 'must be a time zone such as Europe/Copenhagen').default('UTC'),
    hour: z.number().int().min(0).max(23).default(9),
    message: z.string().trim().min(1).max(500).default('Happy birthday {users}!'),
  }),
  fields: [
    { key: 'channel', label: 'Announcement channel', type: 'channel' },
    { key: 'role', label: 'Birthday role', type: 'role', help: 'Given for 24 hours. It must not have moderation permissions.' },
    { key: 'timeZone', label: 'Time zone', type: 'text', help: 'For example Europe/Copenhagen or America/New_York.' },
    { key: 'hour', label: 'Hour to announce (0-23)', type: 'number', min: 0, max: 23 },
    { key: 'message', label: 'Announcement text', type: 'textarea', help: 'You can use {users} and {server}.' },
  ],
  authorize: (actor, next, _previous, changed) => { if (next.role && changed.includes('role')) assertHas(actor, 'ManageRoles', 'choose the birthday role'); },
});

export const starboardSettings = defineSettings({
  id: 'engagement.starboard',
  title: 'Starboard',
  description: 'Reposts messages that members react to with a star.',
  schema: z.object({
    enabled: z.boolean().default(false),
    channel: snowflake,
    emoji: z.string().trim().refine((v) => parseStarEmoji(v) !== null, 'must be one emoji').default(DEFAULT_EMOJI),
    threshold: z.number().int().min(1).max(100).default(3),
    ignoredChannels: snowflakes,
  }),
  fields: [
    { key: 'enabled', label: 'Starboard on', type: 'toggle' },
    { key: 'channel', label: 'Starboard channel', type: 'channel' },
    { key: 'emoji', label: 'Emoji', type: 'text' },
    { key: 'threshold', label: 'Reactions needed', type: 'number', min: 1, max: 100 },
    { key: 'ignoredChannels', label: 'Channels to leave out', type: 'channels' },
  ],
});
