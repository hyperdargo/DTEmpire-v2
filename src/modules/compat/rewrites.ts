/** Old path (1 to 3 lowercase words) -> what it means now. The rest of the line follows unchanged. */
type Rewrites = Readonly<Record<string, string>>;

/** Every name of an old command, combined with its old subcommands. An empty key is the name itself. */
function each(names: readonly string[], subs: Rewrites): Rewrites {
  return Object.fromEntries(names.flatMap((name) => Object.entries(subs).map(([sub, to]) => [sub ? `${name} ${sub}` : name, to])));
}

const BADWORDS: Rewrites = {
  list: 'automod words list', add: 'automod words add', remove: 'automod words remove',
  enable: 'automod enable', disable: 'automod disable', warnings: 'warnings list', resetwarn: 'warnings clear',
};

/** v2 had one command with the names mod, moderation and admin. Only `mod` still has its own aliases. */
const MODERATION: Rewrites = {
  ban: 'ban', kick: 'kick', mute: 'timeout', unmute: 'untimeout', warn: 'warn', clear: 'cleanup', addrole: 'addrole', removerole: 'removerole',
  badwords: 'automod', settings: 'modsettings', logs: 'logs', linkchannel: 'links', linkprotection: 'links',
  '': 'help moderation',
};
const MOD_SHARED: Rewrites = {
  help: 'help moderation', test: 'automod view', forcesync: 'automod words global yes',
};

const moderation: Rewrites = {
  ...each(['moderation', 'admin'], MODERATION),
  ...each(['mod', 'moderation', 'admin'], MOD_SHARED),
  ...each(['badwords', 'mod badwords', 'moderation badwords', 'admin badwords'], BADWORDS),
  // Old modes that are gone. As plain text they would delete every message that contains the word.
  ...each(['cleanup', 'clean', 'clear', 'purge'], {
    messages: 'cleanup', purge: 'cleanup', user: 'cleanup',
    all: 'help cleanup', channel: 'help cleanup', before: 'help cleanup', after: 'help cleanup', between: 'help cleanup', help: 'help cleanup',
  }),
  ...each(['globalbadwords', 'gbadwords', 'globalbad', 'gbw'], { stats: 'globalbadwords list' }),
};

const server: Rewrites = {
  ...each(['welcome', 'welcomesetup', 'greetings'], { role: 'autorole add', embed: 'welcome style both' }),
  ...each(['autoroom', 'autovc', 'voicecreator'], { test: 'autoroom view' }),
  ...each(['setsuggestionchannel', 'setsuggest', 'suggestchannel', 'setsuggestions'], { off: 'suggestions disable', remove: 'suggestions disable' }),
  ...each(['setchannel', 'configchannel', 'channelset'], {
    log: 'logs set moderation', welcome: 'welcome setup welcome', leave: 'welcome setup leave', ai: 'aichat setup', music: 'setmusicchannel set',
    suggestions: 'suggestions setup', levelup: 'level channel', starboard: 'starboard setup',
  }),
  ...each(['ticket', 'tickets'], { 'setup-bug': 'ticket setup bug', 'setup-all': 'ticket setup all' }),
  // In v2 `support` answered with the support server. Followed by a ticket subcommand it means tickets.
  support: 'supportserver',
  ...each(['support'], Object.fromEntries(
    ['setup', 'panel', 'disable', 'logs', 'close', 'reopen', 'claim', 'unclaim', 'add', 'remove', 'rename', 'transcript', 'delete', 'search', 'stats'].map((sub) => [sub, `ticket ${sub}`]),
  )),
};

const members: Rewrites = {
  ...each(['snipe', 'deleted', 'ghostping'], { ghost: 'snipe show', ping: 'snipe show', bulk: 'snipe show', list: 'snipe show', all: 'snipe show' }),
  ...each(['giveaway', 'ga', 'giveaways'], { 'setpingrole none': 'giveaway pingrole off', 'pingrole none': 'giveaway pingrole off' }),
  ...each(['birthday', 'bday', 'bd'], { today: 'birthday upcoming 0' }),
  ...each(['errorlog', 'errors', 'crashlog'], {
    errors: 'errorlog view', error: 'errorlog view', crashes: 'errorlog view', crash: 'errorlog view', stats: 'errorlog view', status: 'errorlog view',
  }),
};

const music: Rewrites = {
  ...each(['music', 'musichelp', 'mhelp', 'music help'], { '': 'help music' }),
  ...each(['loop', 'repeat'], { off: 'loop none', disable: 'loop none', song: 'loop single', track: 'loop single', all: 'loop queue', playlist: 'loop queue' }),
  ...each(['djmode', 'dj', 'djprofile'], { true: 'djmode on', false: 'djmode off' }),
};

export const rewrites: Record<string, string> = { ...moderation, ...server, ...members, ...music };
