export const SITE = 'https://bot.dtempire.com';
export const NAME = 'DTEmpire Bot';
export const LINKS = {
  invite: 'https://dsc.gg/dtempirev2',
  support: 'https://discord.gg/S6zbVQD5eh',
  source: 'https://github.com/hyperdargo/DTEmpire-v2',
  main: 'https://dtempire.com',
} as const;
/** Pages for the sitemap and llms.txt. The dashboard is private and stays out. */
export const PAGES = [
  { path: '/', title: 'Home', about: 'What the bot does, shown through example commands and replies' },
  { path: '/commands', title: 'Commands', about: 'Every public command with its usage and required permissions' },
  { path: '/docs', title: 'Docs', about: 'Setup, permissions, feature guides and self-hosting' },
  { path: '/status', title: 'Status', about: 'Whether the bot is online right now' },
  { path: '/privacy', title: 'Privacy', about: 'What the bot stores and why' },
  { path: '/terms', title: 'Terms', about: 'Rules for using the bot' },
] as const;
