export {};
/** Search and group filter. Without this file the page is the complete list. */
const get = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
};
const form = get<HTMLFormElement>('finder');
const query = get<HTMLInputElement>('q');
const group = get<HTMLSelectElement>('cat');
const found = get('found');
const none = get('none');
const sections = [...document.querySelectorAll<HTMLElement>('[data-cat]')].map((element) => ({
  element,
  commands: [...element.querySelectorAll<HTMLElement>('[data-find]')].map((item) => ({
    item, text: item.dataset['find'] ?? '', details: item.querySelector('details'), subs: [...item.querySelectorAll<HTMLElement>('[data-sub]')],
  })),
}));

/** Opens the action list only when the match is inside it, and closes it again when the search is cleared. */
function showActions({ item, details, subs }: (typeof sections)[number]['commands'][number], words: readonly string[]): void {
  if (!details) return;
  const heading = item.querySelector('h3')?.textContent?.toLowerCase() ?? '';
  const inside = words.length > 0 && !words.every((w) => heading.includes(w));
  const hits = subs.filter((sub) => words.every((w) => sub.dataset['sub']?.includes(w)));
  const narrow = inside && hits.length > 0;
  for (const sub of subs) sub.hidden = narrow && !hits.includes(sub);
  details.open = narrow;
}

function filter(): void {
  const words = query.value.toLowerCase().replace(/[/^]/g, ' ').split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const { element, commands } of sections) {
    const inGroup = !group.value || element.id === group.value;
    let visible = 0;
    for (const command of commands) {
      const match = inGroup && words.every((w) => command.text.includes(w));
      command.item.hidden = !match;
      if (match) { visible += 1; showActions(command, words); }
    }
    element.hidden = visible === 0;
    shown += visible;
  }
  none.hidden = shown > 0;
  found.textContent = words.length || group.value ? `${shown} ${shown === 1 ? 'command' : 'commands'} found` : '';
}

function remember(): void {
  const url = new URL(location.href);
  for (const [key, value] of [['q', query.value.trim()], ['group', group.value]] as const) if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
  history.replaceState(null, '', url);
}
const update = (): void => { filter(); remember(); };

const params = new URLSearchParams(location.search);
query.value = params.get('q') ?? '';
group.value = params.get('group') ?? '';
if (group.selectedIndex < 0) group.value = '';
form.hidden = false;
get('cat-box').hidden = false;
filter();
let timer: ReturnType<typeof setTimeout> | undefined;
query.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 120); });
group.addEventListener('change', update);
form.addEventListener('submit', (event) => { event.preventDefault(); clearTimeout(timer); update(); });
get('clear').addEventListener('click', () => { query.value = ''; group.value = ''; update(); query.focus(); });
