import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GlobalFonts } from '@napi-rs/canvas';

/** Same relative place from src/core and dist/core. */
const FOLDER = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));
const families = new Set<string>();
let loaded = false;

/**
 * Bundled Noto Sans, so image cards work on hosts without any fonts. Each script file is its own
 * family, because the canvas falls back between families and not between files of one family.
 */
export function cardFonts(): string {
  if (!loaded) {
    loaded = true;
    for (const file of readdirSync(FOLDER).sort()) {
      const script = /^noto-sans-(?:devanagari-)?([a-z-]+)-(?:400|700)-normal\.woff2$/.exec(file)?.[1];
      if (!script) continue;
      const family = `DTE Noto ${script}`;
      if (GlobalFonts.registerFromPath(FOLDER + file, family)) families.add(family);
    }
  }
  const latinFirst = [...families].sort((a, b) => Number(b.endsWith(' latin')) - Number(a.endsWith(' latin')));
  return [...latinFirst.map((f) => `"${f}"`), '"Noto Sans CJK SC"', '"Microsoft YaHei"', '"Yu Gothic"', '"Malgun Gothic"', '"Noto Sans Arabic"', '"Segoe UI"', '"DejaVu Sans"', '"Noto Color Emoji"', '"Segoe UI Emoji"', 'sans-serif'].join(', ');
}
