/** Invented servers for trying the dashboard. The settings in modules.json are the bot's real definitions. */
import { readFileSync } from 'node:fs';

const modules = JSON.parse(readFileSync(new URL('./modules.json', import.meta.url), 'utf8'));
const id = (n) => String(100000000000000000n + BigInt(n));

export const USER = { id: id(1), name: 'Asha', avatarUrl: '/img/mark.webp' };
export const GUILDS = [
  { id: id(10), name: 'Himal Gamers', iconUrl: null, installed: true },
  { id: id(11), name: 'Weekend Minecraft & Friends, a server with a very long name', iconUrl: null, installed: true },
  { id: id(12), name: 'Study Hall <b>bold?</b>', iconUrl: null, installed: false },
];

const CHANNELS = [
  ['category', 'Information', null], ['text', 'rules', 0], ['text', 'announcements', 0], ['category', 'Chat', null], ['text', 'general', 3], ['text', 'introductions', 3], ['text', 'bot-commands', 3], ['text', 'music', 3],
  ['category', 'Staff', null], ['text', 'mod-log', 8], ['text', 'message-log', 8], ['text', 'appeals', 8], ['category', 'Voice', null], ['voice', 'Lounge', 12], ['voice', 'Create a room', 12], ['text', 'a-channel-with-an-extremely-long-name-that-has-to-wrap-somewhere', null],
].map(([kind, name, parent], i) => ({ id: id(100 + i), name, kind, parentId: parent === null ? null : id(100 + parent) }));

const ROLES = [
  ['Owner', '#e6b647', false, true], ['Moderator', '#2fa866', true, true], ['Nitro Booster', '#f47fff', false, false], ['Ticket team', '#8fb8ff', true, false], ['DJ', '#5b3fa0', true, false], ['Level 10', '#e0a030', true, false], ['Member', '#000000', true, false],
  ...Array.from({ length: 14 }, (_, i) => [`Colour ${i + 1}`, `#${(0x3060a0 + i * 0x0a0903).toString(16)}`, true, false]),
].map(([name, color, assignable, privileged], i) => ({ id: id(200 + i), name, color, assignable, privileged }));

const extra = {
  id: 'example', name: 'Field test', description: 'Only in the mock: the field types no module uses yet, and awkward values.', enabled: true, locked: false,
  settings: [{
    id: 'example.fields', title: 'Awkward values', description: 'A colour, a deleted channel, a role the bot cannot give, and text that looks like HTML.',
    fields: [
      { key: 'accent', label: 'Accent colour', type: 'color', help: 'Used for the bar beside each embed.' }, { key: 'accentNumber', label: 'Accent stored as a number', type: 'color' },
      { key: 'gone', label: 'Deleted channel', type: 'channel' }, { key: 'staff', label: 'Staff role', type: 'role' }, { key: 'html', label: 'Text', type: 'text', max: 60 },
    ],
    values: { accent: '#0061ff', accentNumber: 0xe6b647, gone: id(999), staff: ROLES[1].id, html: '<img src=x onerror=alert(1)>' },
  }],
};

const given = { moderation: { warnTimeoutAt: 3, appealsEnabled: true, appealsChannelId: CHANNELS[11].id }, 'community.logs': { moderation: CHANNELS[9].id, message: CHANNELS[10].id, ignoredChannels: [CHANNELS[7].id] }, 'community.autorole': { memberRoles: [ROLES[6].id] } };
const withValues = (module) => ({ ...module, settings: module.settings.map((s) => ({ ...s, values: { ...s.values, ...given[s.id] } })) });

export const guildDetail = (guild) => ({
  id: guild.id, name: guild.name, iconUrl: guild.iconUrl, memberCount: 1284, channels: CHANNELS, roles: ROLES,
  modules: [...modules.map(withValues), extra].map((m) => (m.id === 'music' ? { ...m, enabled: false } : m)),
});

const TYPES = ['warn', 'timeout', 'ban', 'kick', 'unban', 'untimeout', 'softban'];
const REASONS = ['Posting the same invite link in four channels', 'Spam', '', 'Insulting another member after being asked to stop. This reason is long on purpose, so that the table has to wrap it over more than one line on every screen width.', '<script>alert(1)</script>'];
const NAMES = ['Kiran', 'Bibek', 'Sita', 'someone_with_a_really_long_username_32'];
const START = Date.UTC(2026, 11, 20, 9);
export const CASES = Array.from({ length: 63 }, (_, i) => {
  const number = 63 - i;
  return { number, type: TYPES[number % TYPES.length], userId: id(300 + (number % 4)), userName: NAMES[number % 4], moderatorId: USER.id, moderatorName: USER.name, reason: REASONS[number % 5], createdAt: START - i * 7_400_000, active: number % 3 !== 0 };
});
const CHANGES = [
  { userId: USER.id, userName: 'Asha', action: 'settings.moderation', detail: 'warnTimeoutAt, appealsEnabled', createdAt: START },
  { userId: USER.id, userName: 'Asha', action: 'settings.core', detail: 'disabledModules', createdAt: START - 90_000_000 },
  { userId: id(301), userName: 'Bibek', action: 'settings.community.logs', detail: 'moderation, message', createdAt: START - 400_000_000 },
];
export const AUDIT = Array.from({ length: 40 }, (_, i) => ({ ...CHANGES[i % 3], id: 40 - i, createdAt: START - i * 40_000_000 }));
