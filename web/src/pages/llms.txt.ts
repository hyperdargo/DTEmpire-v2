import type { APIRoute } from 'astro';
import { categories, prefix } from '../data/commands.ts';
import { LINKS, NAME, PAGES, SITE } from '../site.ts';

export const GET: APIRoute = () => new Response(`# ${NAME}

> Open-source Discord bot for moderation, protection, tickets, levels, a play-money economy and music. It belongs to the DTEmpire community (${LINKS.main}) and is free to use. Most commands work as slash commands and with the prefix ${prefix}.

## Pages

${PAGES.map(({ path, title, about }) => `- [${title}](${SITE}${path}): ${about}`).join('\n')}

## Command groups

${categories.map((c) => `- ${c.name}: ${c.description} Commands: ${c.commands.map((cmd) => cmd.name).join(', ')}`).join('\n')}

## Links

- [Add to a server](${LINKS.invite})
- [Support server](${LINKS.support})
- [Source code](${LINKS.source})
`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
