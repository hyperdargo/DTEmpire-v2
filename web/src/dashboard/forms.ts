import type { Module, Role, SettingField, Settings, Values } from './types.ts';

/** Changed values only, by settings id. A key that goes back to its saved value disappears. */
export type Drafts = Readonly<Record<string, Values>>;
export interface Problem { settingsId: string; key?: string; message: string }

/** Modules store "nothing chosen" as null or as an empty string. Both mean the same. */
const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === '';

export function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

export function withChange(drafts: Drafts, settings: Settings, key: string, value: unknown): Drafts {
  const { [key]: _old, ...others } = drafts[settings.id] ?? {};
  const changed = sameValue(value, settings.values[key]) ? others : { ...others, [key]: value };
  const { [settings.id]: _settings, ...rest } = drafts;
  return Object.keys(changed).length ? { ...rest, [settings.id]: changed } : rest;
}

/** After a save: drops what was sent, but keeps anything edited while the request was running. */
export function withoutSaved(drafts: Drafts, settingsId: string, sent: Values): Drafts {
  const { [settingsId]: current = {}, ...rest } = drafts;
  const left = Object.fromEntries(Object.entries(current).filter(([key, value]) => !(key in sent) || !sameValue(value, sent[key])));
  return Object.keys(left).length ? { ...rest, [settingsId]: left } : rest;
}

export const countChanges = (drafts: Drafts): number => Object.values(drafts).reduce((sum, values) => sum + Object.keys(values).length, 0);
export const changedIn = (module: Module, drafts: Drafts): number => module.settings.reduce((sum, s) => sum + Object.keys(drafts[s.id] ?? {}).length, 0);

/** "7" and "0.5" become numbers. Anything else stays text, which `checkField` then reports. */
export function parseNumber(text: string): number | string {
  const trimmed = text.trim();
  return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed;
}
export const parseList = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);

export function toHex(value: unknown): string {
  if (typeof value === 'number' && value >= 0 && value <= 0xffffff) return `#${Math.floor(value).toString(16).padStart(6, '0')}`;
  return typeof value === 'string' ? value : '';
}
/** Keeps the stored type: a colour saved as a number is sent back as a number. */
export function fromHex(text: string, saved: unknown): unknown {
  const hex = /^#?([\da-f]{6})$/i.exec(text.trim())?.[1]?.toLowerCase();
  if (!hex) return text.trim();
  return typeof saved === 'number' ? Number.parseInt(hex, 16) : `#${hex}`;
}

const range = ({ min, max }: SettingField): string => {
  if (min !== undefined && max !== undefined) return `from ${min.toLocaleString('en')} to ${max.toLocaleString('en')}`;
  if (min !== undefined) return `of ${min.toLocaleString('en')} or more`;
  return max !== undefined ? `of ${max.toLocaleString('en')} or less` : '';
};
export const rangeText = (field: SettingField): string => range(field) && `Enter a number ${range(field)}.`;

/** Catches what the browser can know. The server has the last word. */
export function checkField(field: SettingField, value: unknown): string | undefined {
  if (field.type === 'number') {
    const outside = typeof value === 'number' && ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max));
    return typeof value !== 'number' || outside ? rangeText(field) || 'Enter a number.' : undefined;
  }
  if (field.type === 'color' && typeof value === 'string' && value && !/^#[\da-f]{6}$/i.test(value)) return 'Enter a colour such as #0061ff.';
  if ((field.type === 'text' || field.type === 'textarea') && field.max !== undefined && String(value ?? '').length > field.max) return `Use at most ${field.max} characters.`;
  return undefined;
}

export function findProblems(modules: readonly Module[], drafts: Drafts): Problem[] {
  return modules.flatMap((m) => m.settings).flatMap((s) => s.fields.flatMap((field) => {
    const draft = drafts[s.id];
    const message = draft && field.key in draft ? checkField(field, draft[field.key]) : undefined;
    return message ? [{ settingsId: s.id, key: field.key, message }] : [];
  }));
}

/** The server writes "<Field label>: <what is wrong>". The longest matching label wins. */
export function problemFrom(settings: Settings, message: string): Problem {
  const field = settings.fields.filter((f) => message.startsWith(`${f.label}: `)).sort((a, b) => b.label.length - a.label.length)[0];
  if (!field) return { settingsId: settings.id, message };
  const text = message.slice(field.label.length + 2);
  return { settingsId: settings.id, key: field.key, message: `${text.charAt(0).toUpperCase()}${text.slice(1)}` };
}

/** Why a role cannot be picked, or undefined when it can. */
export function roleBlock(role: Role): string | undefined {
  if (role.privileged) return 'has moderation permissions';
  return role.assignable ? undefined : 'above the bot’s role or yours, or managed by Discord';
}
