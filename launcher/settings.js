/** Turns v2 and Pterodactyl setting names into v3 ones. Values already set always win. */
const SNOWFLAKE = /^\d{17,20}$/;

/** @returns {{ add: Record<string, string>, warnings: string[] }} */
export function panelSettings(env, sessionSecret) {
  const add = {};
  const warnings = [];
  const put = (name, value) => { if (!env[name]?.trim() && value) add[name] = String(value); };

  if (!env.OWNER_IDS?.trim() && env.BOT_OWNER_ID?.trim()) {
    const ids = env.BOT_OWNER_ID.split(',').map((id) => id.trim()).filter((id) => SNOWFLAKE.test(id));
    put('OWNER_IDS', ids.join(','));
    if (!ids.length) warnings.push('BOT_OWNER_ID is not a Discord user ID, so owner commands are off. Set OWNER_IDS to your user ID.');
  }

  const wantsWeb = env.DISCORD_CLIENT_SECRET?.trim() && env.PUBLIC_URL?.trim();
  if (wantsWeb) put('WEB_ENABLED', 'true');
  else if (!env.WEB_ENABLED?.trim()) warnings.push('The website is off. Set DISCORD_CLIENT_SECRET and PUBLIC_URL to turn it on.');

  if ((env.WEB_ENABLED?.trim() || add.WEB_ENABLED) === 'true') {
    put('WEB_PORT', env.SERVER_PORT?.trim());
    if (env.PUBLIC_URL?.startsWith('https://')) put('TRUST_PROXY', 'true');
    if (!env.SESSION_SECRET?.trim()) put('SESSION_SECRET', sessionSecret());
  }
  return { add, warnings };
}
