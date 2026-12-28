import { z } from 'zod';
import { defineSettings } from '../../core/settings.js';

const optionalId = z.string().regex(/^(\d{17,20})?$/, 'is not a valid choice').nullable().default(null).transform((v) => v || null);

export const PROFILE_IDS = ['default', 'gaming', 'chill', 'party', 'focus', 'edm', 'lofi'] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export const musicSettings = defineSettings({
  id: 'music',
  title: 'Music',
  description: 'Who controls the player, how long the queue may get, and when I leave.',
  schema: z.object({
    musicChannelId: optionalId,
    djRoleId: optionalId,
    voteSkipPercent: z.number().int().min(0).max(99).default(50),
    defaultVolume: z.number().int().min(1).max(150).default(100),
    maxQueue: z.number().int().min(1).max(1000).default(500),
    maxPerUser: z.number().int().min(1).max(1000).default(100),
    leaveEmptySeconds: z.number().int().min(0).max(3600).default(120),
    leaveIdleSeconds: z.number().int().min(0).max(3600).default(300),
    djMode: z.boolean().default(false),
    djProfile: z.enum(PROFILE_IDS).default('default'),
  }),
  fields: [
    { key: 'musicChannelId', label: 'Music channel', type: 'channel', help: 'Members type a song name here and I play it, no prefix needed.' },
    { key: 'djRoleId', label: 'DJ role', type: 'role', help: 'When set, only this role and server managers control the player while others are listening.' },
    { key: 'voteSkipPercent', label: 'Skip vote (%)', type: 'number', min: 0, max: 99, help: 'More than this share of listeners must vote to skip.' },
    { key: 'defaultVolume', label: 'Starting volume (%)', type: 'number', min: 1, max: 150 },
    { key: 'maxQueue', label: 'Longest queue', type: 'number', min: 1, max: 1000 },
    { key: 'maxPerUser', label: 'Queued tracks per member', type: 'number', min: 1, max: 1000 },
    { key: 'leaveEmptySeconds', label: 'Leave an empty channel after (seconds)', type: 'number', min: 0, max: 3600 },
    { key: 'leaveIdleSeconds', label: 'Leave after the queue ends (seconds)', type: 'number', min: 0, max: 3600 },
    { key: 'djMode', label: 'DJ mode', type: 'toggle', help: 'Keeps adding similar tracks when the queue runs out.' },
    { key: 'djProfile', label: 'DJ mode profile', type: 'select', options: PROFILE_IDS.map((id) => ({ value: id, label: id === 'edm' ? 'EDM' : id[0]!.toUpperCase() + id.slice(1) })) },
  ],
});
export type MusicSettings = ReturnType<typeof musicSettings.schema.parse>;
