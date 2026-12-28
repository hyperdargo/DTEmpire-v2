import type { Role } from 'discord.js';
import { isPrivilegedRole } from '../../../core/permissions.js';

/** Why a saved role may not be handed out right now, or null when it may. */
export function roleProblem(role: Role | undefined): string | null {
  if (!role) return 'That role no longer exists. Tell a server manager.';
  if (role.id === role.guild.id || role.managed) return 'That role can\'t be assigned.';
  if (isPrivilegedRole(role)) return 'That role now has moderation permissions, so it can\'t be handed out any more. Tell a server manager.';
  if (!role.editable) return 'I can\'t manage that role: I need **Manage Roles** and my role must be above it.';
  return null;
}
