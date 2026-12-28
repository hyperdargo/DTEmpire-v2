/** Remembers the `/` or `^` choice. The switching itself is CSS and works without this file. */
const KEY = 'dte-prefix';
const read = (): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } };
const save = (value: string): void => { try { localStorage.setItem(KEY, value); } catch { /* storage is blocked: the choice lasts for this page */ } };

const inputs = [...document.querySelectorAll<HTMLInputElement>('input[name="prefix"]')];
const stored = read();
for (const input of inputs) {
  if (input.value === stored) input.checked = true;
  input.addEventListener('change', () => {
    document.documentElement.classList.add('is-live');
    save(input.value);
  });
}
