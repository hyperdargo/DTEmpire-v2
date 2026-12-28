import type { APIRoute } from 'astro';
import { PAGES, SITE } from '../site.ts';

export const GET: APIRoute = () => new Response(
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${PAGES.map(({ path }) => `  <url><loc>${SITE}${path}</loc></url>`).join('\n')}\n</urlset>\n`,
  { headers: { 'content-type': 'application/xml' } },
);
