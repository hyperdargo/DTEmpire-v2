import { z } from 'zod';
import { defineSettings } from '../../core/settings.js';
import { assertHas } from './save.js';

export const snipeSettings = defineSettings({
  id: 'utility.snipe',
  title: 'Snipe',
  description: 'Lets moderators view recently deleted messages. Kept in memory for up to one hour, never on disk.',
  schema: z.object({ enabled: z.boolean().default(false) }),
  fields: [{ key: 'enabled', label: 'Remember deleted messages', type: 'toggle', help: 'Off by default for privacy. Members can opt out with /snipe privacy.' }],
  authorize: (actor, next) => { if (next.enabled) assertHas(actor, 'ManageMessages', 'turn on snipe'); },
});

export const mediaSettings = defineSettings({
  id: 'utility.media',
  title: 'Media notifications',
  description: 'Where new videos and live streams are announced. Add creators with /medianotifi add.',
  schema: z.object({ channel: z.string().regex(/^(\d{17,20})?$/, 'must be a channel').default('') }),
  fields: [{ key: 'channel', label: 'Notification channel', type: 'channel', help: 'Used for every creator that has no channel of its own.' }],
});
