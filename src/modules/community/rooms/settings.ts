import { z } from 'zod';
import { defineSettings } from '../../../core/settings.js';
import { assertHas } from '../save.js';
import { optionalId } from '../settingTypes.js';

export const autoroomSettings = defineSettings({
  id: 'community.autoroom', title: 'Personal voice rooms', description: 'Joining the hub channel creates a voice room that belongs to that person and disappears when empty.',
  schema: z.object({
    hubChannelId: optionalId,
    categoryId: optionalId,
    nameTemplate: z.string().trim().min(1, 'can\'t be empty').max(100, 'can be at most 100 characters').default('{username}\'s room'),
    userLimit: z.number().int().min(0).max(99).default(0),
    bitrate: z.number().int().min(8).max(384).default(64),
    private: z.boolean().default(false),
  }),
  fields: [
    { key: 'hubChannelId', label: 'Hub voice channel', type: 'voice', help: 'Leave empty to turn this off.' },
    { key: 'categoryId', label: 'Category for new rooms', type: 'category', help: 'Leave empty to use the category of the hub.' },
    { key: 'nameTemplate', label: 'Room name', type: 'text', help: 'You can use {username} and {count}.' },
    { key: 'userLimit', label: 'User limit', type: 'number', help: '0 means no limit.', min: 0, max: 99 },
    { key: 'bitrate', label: 'Bitrate in kbps', type: 'number', help: 'Lowered to what the server allows.', min: 8, max: 384 },
    { key: 'private', label: 'Lock new rooms', type: 'toggle', help: 'The owner can unlock the room with a button.' },
  ],
  authorize: (actor) => assertHas(actor, 'ManageChannels', 'change personal rooms'),
});
