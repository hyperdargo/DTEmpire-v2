import { defineConfig } from 'astro/config';
import { handleMock } from './dev/mock-api.mjs';

/** Example /api and /auth answers for `astro dev` only; a build never loads them. */
const mockApi = {
  name: 'dte-mock-api',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use((req, res, next) => { handleMock(req, res).then((done) => { if (!done) next(); }, next); });
  },
};

export default defineConfig({
  site: 'https://bot.dtempire.com',
  trailingSlash: 'ignore',
  // The server sends a strict CSP, so nothing small may be inlined into the pages.
  build: { inlineStylesheets: 'never', format: 'directory' },
  devToolbar: { enabled: false },
  vite: { plugins: [mockApi], build: { assetsInlineLimit: 0, sourcemap: false } },
});
