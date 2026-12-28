import { z } from 'zod';
import { defineSettings } from '../../core/settings.js';

export const aiSettings = defineSettings({
  id: 'ai',
  title: 'AI',
  description: 'The AI chat channel, its tone and a daily limit.',
  schema: z.object({
    channel: z.string().regex(/^(\d{17,20})?$/, 'is not a valid channel').nullish().transform((v) => v ?? ''),
    personality: z.string().trim().max(500).default(''),
    dailyLimit: z.number().int().min(1).max(2000).default(200),
  }),
  fields: [
    { key: 'channel', label: 'AI chat channel', type: 'channel', help: 'The bot answers every message here. Messages are sent to the AI provider the bot owner set up.' },
    { key: 'personality', label: 'Personality', type: 'textarea', help: 'Tone and style, up to 500 characters. It can\'t change the safety rules.' },
    { key: 'dailyLimit', label: 'AI requests per day for the whole server', type: 'number', min: 1, max: 2000 },
  ],
});
