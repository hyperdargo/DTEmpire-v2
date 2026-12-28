<p align="center">
  <img src="https://i.imgur.com/exDGDGc.png" alt="DTEmpire banner" />
</p>

# DTEmpire v3

An all-in-one Discord bot with its own website and dashboard. TypeScript, discord.js 14, SQLite and Fastify.

[Invite](https://dsc.gg/dtempirev2) · [Support server](https://discord.gg/eVuKw3VrvX)

## Commands

73 commands. They work as slash commands, and the v2 `^` names still work. The website's Commands page lists every one with its usage.

| Category | Commands | What it covers |
| --- | ---: | --- |
| Utility | 19 | Help, reminders, announcements, custom commands, backups and server settings. |
| Moderation | 18 | Bans, timeouts, warnings, numbered cases, appeals and channel tools. |
| Protection | 5 | Automod, anti-raid, anti-nuke and verification. |
| Community | 6 | Logs, welcome messages, automatic and self-chosen roles, invite tracking and personal voice rooms. |
| Tickets | 1 | Private tickets with forms, claims and transcripts. |
| Economy | 1 | Play money with jobs, property, banking, a lottery and betting games. |
| Engagement | 7 | Levels, giveaways, polls, suggestions, birthdays and a starboard. |
| Music | 14 | Plays music in voice channels, with a queue, DJ mode and a music channel. |
| AI | 2 | AI chat and text to speech. |

After changing commands, run `npm run commands:export` to update the website's list.

## Set up

You need Node.js 22.12 or newer, and an application in the [Discord Developer Portal](https://discord.com/developers/applications) with the **Server Members** and **Message Content** intents turned on.

```bash
npm ci
npm --prefix web ci
cp .env.example .env    # then fill it in
npm run build
npm run build:web
npm start
```

`BOT_TOKEN` and `CLIENT_ID` are required. `.env.example` explains the other settings. Never commit `.env`.

### Website and dashboard

The bot serves the website itself, so both run as one process. Set `WEB_ENABLED=true`, `PUBLIC_URL`, `DISCORD_CLIENT_SECRET` and a `SESSION_SECRET` of at least 32 characters. In the Developer Portal, add `<PUBLIC_URL>/auth/callback` as an OAuth2 redirect. Set `TRUST_PROXY=true` only behind a reverse proxy such as nginx or Cloudflare.

### Optional services

Music needs a Lavalink server. AI chat needs an OpenAI-compatible endpoint. Text to speech and the YouTube and Twitch alerts each have their own settings in `.env.example`.

## Hosting

`deploy/vps/` has a systemd service, an nginx site and a deploy script for a Linux server. All data is in `DATA_DIR`: back that folder up.

### Pterodactyl

Use a Node 24 Docker image and `index.js` as the main file. The first start builds everything and imports v2 data found in `data/`, after backing it up. v2's `.env` names still work. For the website, add `DISCORD_CLIENT_SECRET` and `PUBLIC_URL`; it listens on the server's own port, so point a reverse proxy at that.

## Moving from v2

Stop both bots, then try the import without saving anything:

```bash
npm run import:legacy -- --from "<old data folder>" --dry-run
```

Read the report, then run it again without `--dry-run`. The old files are only read. Afterwards, repost ticket and reaction-role panels.

## Development

```bash
npm run dev
npm run typecheck
npm --prefix web run check
```

Bug reports and pull requests are welcome on GitHub. The v2 code is in the git history.

Special thanks to **davidbarnett0587** for the original polls, birthday and suggestion systems.

## License

MIT, see [LICENSE](LICENSE). Made by [DargoTamber](https://github.com/hyperdargo).
