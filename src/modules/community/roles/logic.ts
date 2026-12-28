export type PanelStyle = 'buttons' | 'menu' | 'emoji';
export type PanelMode = 'toggle' | 'unique';
export interface PanelRole { roleId: string; emoji: string | null; label: string }
export interface Panel { id: number; guildId: string; channelId: string; messageId: string; style: PanelStyle; mode: PanelMode; title: string; description: string; roles: PanelRole[] }

/** Five rows of five buttons, 25 menu entries, or Discord's 20 different reactions. */
export const maxRoles = (style: PanelStyle): number => (style === 'emoji' ? 20 : 25);

export interface RoleChange { add: string[]; remove: string[] }
/** What a click does. `chosen` is untrusted: ids that are not on the panel are ignored. */
export function decideClick(mode: PanelMode, panelRoles: readonly string[], held: ReadonlySet<string>, chosen: readonly string[]): RoleChange {
  const valid = [...new Set(chosen)].filter((id) => panelRoles.includes(id));
  if (mode === 'toggle') return { add: valid.filter((id) => !held.has(id)), remove: valid.filter((id) => held.has(id)) };
  const pick = valid[0];
  if (!pick) return { add: [], remove: [] };
  if (held.has(pick)) return { add: [], remove: [pick] };
  return { add: [pick], remove: panelRoles.filter((id) => id !== pick && held.has(id)) };
}

/** Reactions say directly whether the role is wanted, so they never toggle. */
export function decideReaction(mode: PanelMode, panelRoles: readonly string[], held: ReadonlySet<string>, roleId: string, added: boolean): RoleChange {
  if (!panelRoles.includes(roleId)) return { add: [], remove: [] };
  if (!added) return { add: [], remove: held.has(roleId) ? [roleId] : [] };
  return { add: held.has(roleId) ? [] : [roleId], remove: mode === 'unique' ? panelRoles.filter((id) => id !== roleId && held.has(id)) : [] };
}

const CUSTOM = /^<(a?):(\w{2,32}):(\d{17,20})>$/;
const UNICODE = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3|\p{Extended_Pictographic}[\p{Emoji_Modifier}\ufe0f\u200d\p{Extended_Pictographic}\u2640\u2642\u{e0020}-\u{e007f}]*)$/u;
export function parseEmoji(input: string): { text: string; key: string; customId: string | null } | null {
  const text = input.trim();
  const custom = CUSTOM.exec(text);
  if (custom) return { text, key: custom[3]!, customId: custom[3]! };
  return text.length <= 40 && UNICODE.test(text) ? { text, key: emojiKey(null, text), customId: null } : null;
}
/** Same key for a typed emoji and for the one in a reaction event. */
export const emojiKey = (id: string | null, name: string | null): string => id ?? (name ?? '').replaceAll('\ufe0f', '');
export const findByEmoji = (panel: Panel, key: string): PanelRole | undefined => panel.roles.find((r) => r.emoji && parseEmoji(r.emoji)?.key === key);

/** v2 listed the roles after the texts: `create "Title" "Text" @role:emoji @role:emoji`. */
export function splitRoleTokens(input: string): { text: string; roles: { roleId: string; emoji: string | null }[] } {
  const words = input.trim().split(/\s+/), roles: { roleId: string; emoji: string | null }[] = [];
  let text = input.trim();
  for (let word = words.pop(); word !== undefined; word = words.pop()) {
    const match = /^<@&(\d{17,20})>(?::(\S+)?)?$/.exec(word);
    if (!match) break;
    if (!roles.some((r) => r.roleId === match[1])) roles.unshift({ roleId: match[1]!, emoji: match[2] ?? null });
    text = text.slice(0, -word.length).trimEnd();
  }
  return { text: /^"([^"]*)"$/.exec(text)?.[1] ?? text, roles };
}

/** A message link or a bare id. */
export function parseMessageRef(input: string): { guildId?: string; channelId?: string; messageId: string } | null {
  const text = input.trim();
  if (/^\d{17,20}$/.test(text)) return { messageId: text };
  const link = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})$/.exec(text);
  return link ? { guildId: link[1]!, channelId: link[2]!, messageId: link[3]! } : null;
}
