const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Removes control, bidirectional-override and zero-width characters that would break the layout. */
export function cleanName(name: string, fallback: string): string {
  const clean = name.normalize('NFC').replace(/[\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u3164]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean || fallback;
}

/** Shrinks the font first and only then shortens the text, never cutting inside a visible character. */
export function fitText(text: string, maxWidth: number, sizes: readonly number[], measure: (text: string, size: number) => number): { text: string; size: number } {
  for (const size of sizes) if (measure(text, size) <= maxWidth) return { text, size };
  const size = sizes[sizes.length - 1]!;
  const parts = [...graphemes.segment(text)].slice(0, 200).map((s) => s.segment);
  let low = 0, high = parts.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${parts.slice(0, middle).join('')}…`, size) <= maxWidth) low = middle; else high = middle - 1;
  }
  return { text: `${parts.slice(0, low).join('').trimEnd()}…`, size };
}
