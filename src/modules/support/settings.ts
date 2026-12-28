import { z } from 'zod';
import { assertCanManageRole } from '../../core/permissions.js';
import { defineSettings, type SettingsDef } from '../../core/settings.js';
import { assertHas, assertMayPing } from './save.js';
import { TYPE_NAMES, type TicketType } from './types.js';

/** A Discord ID, or '' when not set. */
const id = z.string().regex(/^(\d{17,20})?$/, 'is not a valid choice').nullish().transform((v) => v ?? '');
/** One emoji: a custom server emoji, a flag, or a pictograph with modifiers. */
const EMOJI = /^(?:<a?:\w{2,32}:\d{17,20}>|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}[\p{Emoji_Modifier}\u200d\ufe0f\p{Extended_Pictographic}]{0,12})?$/u;

export const supportSettings = defineSettings({
  id: 'support',
  title: 'Tickets',
  description: 'Limits, logs and what happens after a ticket is closed.',
  schema: z.object({
    logChannel: id,
    maxOpenPerType: z.number().int().min(1).max(5).default(1),
    autoCloseHours: z.number().int().min(0).max(720).default(0),
    deleteAfterMinutes: z.number().int().min(0).max(10_080).default(60),
    closeOnLeave: z.boolean().default(true),
    dmTranscript: z.boolean().default(false),
    transcriptDays: z.number().int().min(1).max(365).default(90),
    panelTitle: z.string().trim().min(1).max(200).default('Open a ticket'),
    panelText: z.string().trim().min(1).max(2000).default('Pick a button below. Only you and the staff team can see your ticket.'),
  }),
  fields: [
    { key: 'logChannel', label: 'Log channel', type: 'channel', help: 'Closed tickets and transcripts are posted here. Keep it private to staff.' },
    { key: 'maxOpenPerType', label: 'Open tickets per member, per type', type: 'number', min: 1, max: 5 },
    { key: 'autoCloseHours', label: 'Close after hours without a message', type: 'number', min: 0, max: 720, help: '0 turns this off.' },
    { key: 'deleteAfterMinutes', label: 'Delete closed channels after minutes', type: 'number', min: 0, max: 10_080, help: 'Staff can reopen until then. 0 keeps the channel until staff delete it.' },
    { key: 'closeOnLeave', label: 'Close when the opener leaves the server', type: 'toggle' },
    { key: 'dmTranscript', label: 'Send the opener a transcript by DM', type: 'toggle' },
    { key: 'transcriptDays', label: 'Keep transcripts for days', type: 'number', min: 1, max: 365 },
    { key: 'panelTitle', label: 'Panel title', type: 'text' },
    { key: 'panelText', label: 'Panel text', type: 'textarea' },
  ],
  // Transcripts hold private conversations, so whoever picks the channel must already be able to read tickets.
  authorize: (actor, next, _previous, changed) => {
    if (next.logChannel && changed.includes('logChannel')) assertHas(actor, ['ManageChannels', 'ManageMessages'], 'choose where ticket transcripts are posted');
  },
});

export interface TypeSettings {
  enabled: boolean;
  category: string;
  staffRole: string;
  pingStaff: boolean;
  welcome: string;
  buttonLabel: string;
  buttonEmoji: string;
  buttonColor: 'blue' | 'grey' | 'green' | 'red';
  questions: string[];
}

function defineType(type: TicketType, defaults: Pick<TypeSettings, 'welcome' | 'buttonLabel' | 'buttonEmoji' | 'buttonColor' | 'questions'>): SettingsDef<TypeSettings> {
  return defineSettings<TypeSettings>({
    id: `support.${type}`,
    title: `Tickets: ${TYPE_NAMES[type].toLowerCase()}`,
    description: 'Post the panel again after changing the button.',
    schema: z.object({
      enabled: z.boolean().default(false),
      category: id,
      staffRole: id,
      pingStaff: z.boolean().default(false),
      welcome: z.string().trim().min(1).max(1500).default(defaults.welcome),
      buttonLabel: z.string().trim().min(1).max(80).default(defaults.buttonLabel),
      buttonEmoji: z.string().trim().regex(EMOJI, 'must be a single emoji').default(defaults.buttonEmoji),
      buttonColor: z.enum(['blue', 'grey', 'green', 'red']).default(defaults.buttonColor),
      questions: z.array(z.string().trim().min(1).max(45)).max(5).default(defaults.questions),
    }),
    fields: [
      { key: 'enabled', label: 'Accept these tickets', type: 'toggle' },
      { key: 'category', label: 'Category for new tickets', type: 'category' },
      { key: 'staffRole', label: 'Staff role', type: 'role', help: 'Can see and manage these tickets, along with anyone who has Manage Channels.' },
      { key: 'pingStaff', label: 'Ping the staff role on a new ticket', type: 'toggle' },
      { key: 'welcome', label: 'Welcome text', type: 'textarea', help: 'Placeholders: {user}, {server}, {number}.' },
      { key: 'buttonLabel', label: 'Button label', type: 'text' },
      { key: 'buttonEmoji', label: 'Button emoji', type: 'text' },
      { key: 'buttonColor', label: 'Button colour', type: 'select', options: [
        { value: 'blue', label: 'Blue' }, { value: 'grey', label: 'Grey' }, { value: 'green', label: 'Green' }, { value: 'red', label: 'Red' },
      ] },
      { key: 'questions', label: 'Form questions', type: 'list', help: 'Up to 5, one per line, 45 characters each. End one with (optional) to allow a blank answer. Leave empty for no form.' },
    ],
    authorize: (actor, next, _previous, changed) => {
      const role = changed.includes('staffRole') ? actor.guild.roles.cache.get(next.staffRole) : undefined;
      if (role) assertCanManageRole(actor, role);
      if (next.pingStaff && (changed.includes('pingStaff') || changed.includes('staffRole'))) assertMayPing(actor, next.staffRole);
    },
  });
}

export const typeSettings: Readonly<Record<TicketType, SettingsDef<TypeSettings>>> = {
  support: defineType('support', {
    welcome: 'Hello {user}! Our support team will be with you soon. Add screenshots or anything else that helps.',
    buttonLabel: 'Get support', buttonEmoji: '🎫', buttonColor: 'blue',
    questions: ['What do you need help with?'],
  }),
  staff: defineType('staff', {
    welcome: 'Hello {user}! Thanks for applying. The team will read your answers and reply here.',
    buttonLabel: 'Apply for staff', buttonEmoji: '📋', buttonColor: 'green',
    questions: ['Why do you want to be staff?', 'What experience do you have?', 'How active are you?', 'What would you improve on the server?', 'Any other information? (optional)'],
  }),
  bug: defineType('bug', {
    welcome: 'Hello {user}! Thanks for the report. Add screenshots or logs here if you have them.',
    buttonLabel: 'Report a bug', buttonEmoji: '🐛', buttonColor: 'red',
    questions: ['What happened?', 'Steps to reproduce', 'What should have happened?', 'How severe is it? (optional)'],
  }),
  reports: defineType('reports', {
    welcome: 'Hello {user}! Your report is private to you and the staff team. Add screenshots here if you have them.',
    buttonLabel: 'Report a user', buttonEmoji: '⚠️', buttonColor: 'red',
    questions: ['Reported user (name or ID)', 'Reason for the report', 'Evidence, such as links (optional)', 'Time of the incident (optional)', 'Additional details (optional)'],
  }),
};
