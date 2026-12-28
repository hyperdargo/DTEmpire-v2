import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import type { User } from 'discord.js';
import type { App } from '../../../core/app.js';
import { cardFonts } from '../../../core/fonts.js';
import { safeFetch } from '../../../core/safeFetch.js';
import { formatNumber } from '../../../core/text.js';
import type { Progress } from './maths.js';

export interface CardData { name: string; rank: number | null; xp: number; progress: Progress; avatar: Buffer | null }

const WIDTH = 900, HEIGHT = 260, PAD = 40, AVATAR = 180;
const COLOR = { background: '#0e1116', track: '#232a34', brand: '#0061ff', text: '#f4f6f9', muted: '#a3adba' } as const;
const FONT = cardFonts();

/** Without any system font the text would be invisible, so the caller sends an embed instead. */
export const canRenderText = (): boolean => GlobalFonts.families.length > 0;

/** Only Discord's CDN is contacted. Null on any problem: the card then shows an initial. */
export async function fetchAvatar(app: App, user: User): Promise<Buffer | null> {
  const url = user.displayAvatarURL({ extension: 'png', size: 256 });
  try {
    if (new URL(url).hostname !== 'cdn.discordapp.com') return null;
    const response = await safeFetch(url, { maxBytes: 2_000_000, timeoutMs: 4_000, maxRedirects: 0 });
    return response.status === 200 && String(response.headers['content-type']).startsWith('image/') ? response.body : null;
  } catch (err) {
    app.log.debug({ err }, 'avatar download failed');
    return null;
  }
}

export async function renderRankCard(data: CardData): Promise<Buffer> {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = COLOR.background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  await drawAvatar(ctx, data);
  drawText(ctx, data);
  drawBar(ctx, data.progress.ratio);
  return canvas.encode('png');
}

async function drawAvatar(ctx: SKRSContext2D, { avatar, name }: CardData): Promise<void> {
  const x = PAD, y = (HEIGHT - AVATAR) / 2, radius = AVATAR / 2;
  const image = avatar ? await loadImage(avatar).catch(() => null) : null;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + radius, y + radius, radius, 0, Math.PI * 2);
  ctx.clip();
  if (image) ctx.drawImage(image, x, y, AVATAR, AVATAR);
  else {
    ctx.fillStyle = COLOR.brand;
    ctx.fillRect(x, y, AVATAR, AVATAR);
    ctx.fillStyle = COLOR.text;
    ctx.font = `600 84px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(([...name][0] ?? '?').toUpperCase(), x + radius, y + radius);
  }
  ctx.restore();
}

const LEFT = PAD + AVATAR + PAD, RIGHT = WIDTH - PAD;

function drawText(ctx: SKRSContext2D, { name, rank, xp, progress }: CardData): void {
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'right';
  ctx.fillStyle = COLOR.text;
  ctx.font = `600 34px ${FONT}`;
  const level = `Level ${formatNumber(progress.level)}`;
  ctx.fillText(level, RIGHT, 88);
  const levelWidth = ctx.measureText(level).width;
  ctx.textAlign = 'left';
  ctx.font = `600 38px ${FONT}`;
  ctx.fillText(fit(ctx, name, RIGHT - LEFT - levelWidth - 30), LEFT, 88);
  ctx.fillStyle = COLOR.muted;
  ctx.font = `400 24px ${FONT}`;
  ctx.fillText(rank ? `Rank ${formatNumber(rank)}` : 'Not ranked yet', LEFT, 134);
  ctx.textAlign = 'right';
  ctx.fillText(`${formatNumber(xp)} XP in total`, RIGHT, 134);
  ctx.fillText(`${formatNumber(progress.into)} of ${formatNumber(progress.needed)} XP to level ${formatNumber(progress.level + 1)}`, RIGHT, 220);
}

function drawBar(ctx: SKRSContext2D, ratio: number): void {
  const y = 158, height = 26, width = RIGHT - LEFT;
  const bar = (length: number, color: string) => {
    ctx.beginPath();
    ctx.roundRect(LEFT, y, length, height, height / 2);
    ctx.fillStyle = color;
    ctx.fill();
  };
  bar(width, COLOR.track);
  if (ratio > 0) bar(Math.max(height, width * ratio), COLOR.brand);
}

function fit(ctx: SKRSContext2D, text: string, max: number): string {
  const letters = [...text.replace(/\p{Cc}|\p{Cf}/gu, '')].slice(0, 64);
  if (ctx.measureText(letters.join('')).width <= max) return letters.join('');
  while (letters.length && ctx.measureText(`${letters.join('')}…`).width > max) letters.pop();
  return `${letters.join('')}…`;
}
