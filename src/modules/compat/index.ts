import type { BotModule } from '../../core/types.js';
import { rewrites } from './rewrites.js';

/** Keeps v2 prefix commands working where the v3 path is different. */
export const compatModule: BotModule = {
  id: 'compat',
  name: 'Old command names',
  description: 'Lets v2 prefix commands keep working.',
  rewrites,
};
