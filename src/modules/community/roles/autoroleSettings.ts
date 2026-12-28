import { z } from 'zod';
import { defineSettings } from '../../../core/settings.js';
import { assertHas } from '../save.js';
import { idList } from '../settingTypes.js';

export const autoroleSettings = defineSettings({
  id: 'community.autorole', title: 'Automatic roles', description: 'Roles given to everyone who joins.',
  schema: z.object({ memberRoles: idList(10), botRoles: idList(10) }),
  fields: [
    { key: 'memberRoles', label: 'Roles for new members', type: 'roles', help: 'Given once they accept the server rules. Roles with moderation permissions are skipped.' },
    { key: 'botRoles', label: 'Roles for new bots', type: 'roles', help: 'Roles with moderation permissions are skipped.' },
  ],
  authorize: (actor) => assertHas(actor, 'ManageRoles', 'change automatic roles'),
});
