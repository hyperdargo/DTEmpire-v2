import { randomInt } from 'node:crypto';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';

/** 5x7 dot letters, drawn by hand so the image never depends on fonts installed on the server. */
const GLYPHS: Readonly<Record<string, string>> = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110', C: '01111 10000 10000 10000 10000 10000 01111', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000', G: '01111 10000 10000 10011 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  J: '00111 00010 00010 00010 00010 10010 01100', K: '10001 10010 10100 11000 10100 10010 10001', M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10101 10011 10001 10001',
  P: '11110 10001 10001 11110 10000 10000 10000', Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001', S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100', U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100', W: '10001 10001 10001 10101 10101 11011 10001',
  X: '10001 10001 01010 00100 01010 10001 10001', Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  2: '01110 10001 00001 00110 01000 10000 11111', 3: '11110 00001 00001 01110 00001 00001 11110', 4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000', 8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110',
};
export const canDraw = (code: string): boolean => [...code].every((c) => c in GLYPHS);

const WIDTH = 360, HEIGHT = 120, DOT = 8;
const between = (min: number, max: number) => randomInt(min, max + 1);

function drawGlyph(g: SKRSContext2D, char: string, x: number): void {
  g.save();
  g.translate(x, HEIGHT / 2 + between(-10, 10));
  g.rotate(between(-16, 16) / 100);
  g.transform(1, 0, between(-12, 12) / 100, 1, 0, 0);
  g.fillStyle = `hsl(${between(195, 235)} 90% ${between(68, 82)}%)`;
  GLYPHS[char]!.split(' ').forEach((line, row) => [...line].forEach((bit, column) => {
    if (bit === '1') g.fillRect((column - 2.5) * DOT - 1.5, (row - 3.5) * DOT - 1.5, DOT + 3, DOT + 3);
  }));
  g.restore();
}

function drawNoise(g: SKRSContext2D): void {
  for (let i = 0; i < 5; i++) {
    g.strokeStyle = `hsla(${between(195, 235)} 80% ${between(50, 80)}% / 0.75)`;
    g.lineWidth = between(1, 3);
    g.beginPath();
    g.moveTo(0, between(0, HEIGHT));
    g.bezierCurveTo(WIDTH / 3, between(0, HEIGHT), (WIDTH * 2) / 3, between(0, HEIGHT), WIDTH, between(0, HEIGHT));
    g.stroke();
  }
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `hsla(${between(195, 235)} 70% 75% / 0.5)`;
    g.fillRect(between(0, WIDTH), between(0, HEIGHT), between(1, 3), between(1, 3));
  }
}

export function drawCode(code: string): Promise<Buffer> {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const g = canvas.getContext('2d');
  g.fillStyle = '#10151f';
  g.fillRect(0, 0, WIDTH, HEIGHT);
  const step = WIDTH / (code.length + 0.5);
  [...code].forEach((char, i) => drawGlyph(g, char, step * (i + 0.75)));
  drawNoise(g);
  return canvas.encode('png');
}
