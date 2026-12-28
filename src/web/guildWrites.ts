import type { App } from '../core/app.js';
import { ALWAYS_ON, coreSettings } from '../core/coreSettings.js';
import type { BotModule } from '../core/types.js';
import type { Granted } from './access.js';
import { HttpError } from './errors.js';
import { findSettings, isOwnerOnly, listedModules, needsOwnerToDisable, visibleValues, type AnySettings } from './guildView.js';
import { authorizeChange, checkReferences } from './settingChecks.js';

const invalid = (message: string) => new HttpError(400, message);

export function updateSettings(app: App, granted: Granted, settingsId: string, body: unknown): Record<string, unknown> {
  const def = findSettings(app, settingsId);
  if (!def) throw new HttpError(404, 'There is no such setting.');
  if (isOwnerOnly(def.id) && !granted.isOwner) throw new HttpError(403, 'Only the server owner can change this.');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Send an object with the settings to change.');
  const current = app.settings.get(granted.guild.id, def) as Record<string, unknown>;
  const known = new Set(def.fields.map((f) => f.key));
  const patch = Object.entries(body);
  if (patch.some(([key]) => !known.has(key))) throw invalid('That setting does not exist.');
  const changes = Object.fromEntries(patch);
  if (def.id === coreSettings.id && !granted.isOwner) checkOwnerCommands(current.disabledCommands, changes.disabledCommands);
  checkChange(granted, def, current, changes);
  if (patch.length) app.settings.update(granted.guild.id, def, changes, granted.member.id);
  return visibleValues(app, granted.guild.id, def);
}

/** Judges the merged, parsed result: a harmless-looking key can arm something that was saved earlier. */
function checkChange(granted: Granted, def: AnySettings, current: Record<string, unknown>, changes: Record<string, unknown>): void {
  const parsed = def.schema.safeParse({ ...current, ...changes });
  if (!parsed.success) return; // `settings.update` refuses it with a sentence that names the field.
  const next = parsed.data as Record<string, unknown>;
  const changed = Object.keys(next).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(current[key]));
  if (!changed.length) return;
  checkReferences(granted, def, next, current, changed);
  authorizeChange(granted, def, next, current, changed);
}

/** Anti-nuke belongs to the owner, so only they may add or remove its command here. */
function checkOwnerCommands(before: unknown, after: unknown): void {
  if (!Array.isArray(after) || !Array.isArray(before)) return;
  if (before.includes('antinuke') !== after.includes('antinuke')) throw new HttpError(403, 'Only the server owner can turn the antinuke command on or off.');
}

export function setModuleEnabled(app: App, granted: Granted, moduleId: string, enabled: boolean): boolean {
  if (moduleId === 'core') { if (enabled) return true; throw alwaysOn(); }
  const module = listedModules(app).find((m) => m.id === moduleId);
  if (!module) throw new HttpError(404, 'There is no such module.');
  if (ALWAYS_ON.has(module.id)) { if (enabled) return true; throw alwaysOn(); }
  const guildId = granted.guild.id;
  if (app.dispatcher.moduleEnabled(guildId, module) === enabled) return enabled;
  if (!enabled && !granted.isOwner && needsOwnerToDisable(module)) throw new HttpError(403, 'Only the server owner can turn this off, because it includes anti-nuke.');
  if (enabled) authorizeSwitchOn(app, granted, module);
  const { disabledModules } = app.settings.get(guildId, coreSettings);
  const next = enabled ? disabledModules.filter((id) => id !== module.id) : [...disabledModules, module.id];
  app.settings.update(guildId, coreSettings, { disabledModules: next }, granted.member.id);
  return enabled;
}

/** Switching a module on puts all of its saved settings into effect, so each is judged as if all of it was new. */
function authorizeSwitchOn(app: App, granted: Granted, module: BotModule): void {
  for (const def of module.settings ?? []) {
    const next = app.settings.get(granted.guild.id, def) as Record<string, unknown>;
    authorizeChange(granted, def, next, def.schema.parse({}) as Record<string, unknown>, Object.keys(next));
  }
}

const alwaysOn = () => new HttpError(409, 'This module is always on.');
