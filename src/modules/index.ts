import type { BotModule } from '../core/types.js';
import { aiModule } from './ai/index.js';
import { communityModule } from './community/index.js';
import { compatModule } from './compat/index.js';
import { economyModule } from './economy/index.js';
import { engagementModule } from './engagement/index.js';
import { moderationModule } from './moderation/index.js';
import { musicModule } from './music/index.js';
import { protectionModule } from './protection/index.js';
import { supportModule } from './support/index.js';
import { utilityModule } from './utility/index.js';
import { webModule } from '../web/index.js';

/** Load order. Services are provided in `setup`, which runs in this order. */
export const modules: readonly BotModule[] = [
  utilityModule, moderationModule, protectionModule, communityModule, supportModule,
  economyModule, engagementModule, musicModule, aiModule, webModule, compatModule,
];
