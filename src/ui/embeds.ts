import { EmbedBuilder } from 'discord.js';

export const COLORS = { brand: 0x0061ff, success: 0x2fa866, error: 0xd8453e, warning: 0xe0a030, neutral: 0x5c6470 } as const;

export function embed(title?: string, description?: string): EmbedBuilder {
  const result = new EmbedBuilder().setColor(COLORS.brand);
  if (title) result.setTitle(title);
  if (description) result.setDescription(description);
  return result;
}
export const successEmbed = (text: string): EmbedBuilder => new EmbedBuilder().setColor(COLORS.success).setDescription(text);
export const errorEmbed = (text: string): EmbedBuilder => new EmbedBuilder().setColor(COLORS.error).setDescription(text);
export const warningEmbed = (text: string): EmbedBuilder => new EmbedBuilder().setColor(COLORS.warning).setDescription(text);
