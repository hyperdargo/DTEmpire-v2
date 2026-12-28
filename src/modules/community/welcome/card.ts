import { cardFonts } from '../../../core/fonts.js';
import { createCanvas, GlobalFonts, loadImage, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import { formatNumber } from '../../../core/text.js';
import { cleanName, fitText } from './cardText.js';
import type { GreetingKind } from './template.js';

const WIDTH = 960, HEIGHT = 320, AVATAR = 184, LEFT = 64;
const TEXT_X = LEFT + AVATAR + 48, TEXT_WIDTH = WIDTH - TEXT_X - 56;
const BLUE = '#0061ff', BACKGROUND = '#0b0e14', TEXT = '#ffffff', MUTED = '#a3adbd';
const FONTS = cardFonts();

export interface CardInput { kind: GreetingKind; name: string; server: string; memberCount: number; avatar: Buffer | null }

/** A machine without any font would draw an empty card, so greetings fall back to text there. */
export const canDrawCards = (): boolean => (hasFonts ??= GlobalFonts.families.length > 0);
/** Listing the fonts takes a noticeable moment, so it happens once. */
let hasFonts: boolean | undefined;

export async function renderCard(input: CardInput): Promise<Buffer> {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');
  const name = cleanName(input.name, 'New member');
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = BLUE;
  ctx.fillRect(0, HEIGHT - 8, WIDTH, 8);
  drawAvatar(ctx, await decode(input.avatar), name);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const count = formatNumber(input.memberCount);
  line(ctx, input.kind === 'welcome' ? 'Welcome' : 'Goodbye', 112, [28], '600', MUTED);
  line(ctx, name, 176, [60, 52, 44, 38, 32], '700', TEXT);
  line(ctx, cleanName(input.server, 'this server'), 222, [28, 24], '400', MUTED);
  line(ctx, input.kind === 'welcome' ? `Member ${count}` : `${count} members`, 260, [22], '400', MUTED);
  return canvas.encode('png');
}

function line(ctx: SKRSContext2D, text: string, y: number, sizes: readonly number[], weight: string, color: string): void {
  const font = (size: number) => `${weight} ${size}px ${FONTS}`;
  const fitted = fitText(text, TEXT_WIDTH, sizes, (value, size) => { ctx.font = font(size); return ctx.measureText(value).width; });
  ctx.font = font(fitted.size);
  ctx.fillStyle = color;
  // maxWidth is a second guard for scripts whose drawn width differs from the measured one.
  ctx.fillText(fitted.text, TEXT_X, y, TEXT_WIDTH);
}

function drawAvatar(ctx: SKRSContext2D, image: Image | null, name: string): void {
  const top = (HEIGHT - 8 - AVATAR) / 2, x = LEFT + AVATAR / 2, y = top + AVATAR / 2;
  ctx.fillStyle = BLUE;
  ctx.beginPath(); ctx.arc(x, y, AVATAR / 2 + 6, 0, Math.PI * 2); ctx.fill();
  if (!image) {
    ctx.fillStyle = TEXT;
    ctx.font = `700 88px ${FONTS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText([...name][0]!.toUpperCase(), x, y);
    return;
  }
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, AVATAR / 2, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(LEFT, top, AVATAR, AVATAR);
  ctx.drawImage(image, LEFT, top, AVATAR, AVATAR);
  ctx.restore();
}

async function decode(avatar: Buffer | null): Promise<Image | null> {
  if (!avatar?.length) return null;
  try { return await loadImage(avatar); } catch { return null; }
}
