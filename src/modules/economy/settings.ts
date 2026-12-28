import { z } from 'zod';
import { defineSettings } from '../../core/settings.js';

const channelId = z.string().regex(/^(\d{17,20})?$/, 'is not a channel').nullable().default(null);

export const economySettings = defineSettings({
  id: 'economy',
  title: 'Economy',
  description: 'Play money, betting, lottery and tax giveaways.',
  schema: z.object({
    currencySymbol: z.string().trim().min(1).max(10).regex(/^[^@<>`\\\n]*$/, 'can\'t contain mentions or backticks').default('$'),
    dailyAmount: z.number().int().min(1).max(1_000_000).default(50),
    gambling: z.boolean().default(true),
    maxBet: z.number().int().min(0).max(1_000_000_000_000).default(0),
    stealing: z.boolean().default(true),
    fullTaxes: z.boolean().default(false),
    lotteryChannelId: channelId,
    taxChannelId: channelId,
    taxAutoStart: z.boolean().default(false),
    taxDrawSeconds: z.number().int().min(30).max(86_400).default(3_600),
  }),
  fields: [
    { key: 'currencySymbol', label: 'Currency symbol', type: 'text' },
    { key: 'dailyAmount', label: 'Daily check-in reward', type: 'number', min: 1, max: 1_000_000, help: 'Before the streak bonus.' },
    { key: 'gambling', label: 'Allow betting games and the lottery', type: 'toggle' },
    { key: 'maxBet', label: 'Highest bet', type: 'number', min: 0, max: 1_000_000_000_000, help: '0 means no limit.' },
    { key: 'stealing', label: 'Allow stealing', type: 'toggle' },
    { key: 'fullTaxes', label: 'Tax rent, thefts, bets and lottery wins', type: 'toggle', help: 'Off by default, as in v2, which never charged these. Salaries and payments are always taxed.' },
    { key: 'lotteryChannelId', label: 'Lottery results channel', type: 'channel' },
    { key: 'taxChannelId', label: 'Tax giveaway channel', type: 'channel' },
    { key: 'taxAutoStart', label: 'Start tax giveaways automatically', type: 'toggle', help: 'Otherwise a manager starts them with /economy tax trigger.' },
    { key: 'taxDrawSeconds', label: 'Tax giveaway length in seconds', type: 'number', min: 30, max: 86_400 },
  ],
});
