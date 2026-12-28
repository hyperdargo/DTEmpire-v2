export {};
interface Status { online: boolean; pingMs: number | null; uptimeSec: number; guilds: number; version: string }
const TIMEOUT_MS = 10_000;
const REFRESH_MS = 60_000;
const get = (id: string): HTMLElement => { const el = document.getElementById(id); if (!el) throw new Error(`Missing #${id}`); return el; };
const root = get('status');
const again = get('again') as HTMLButtonElement;

const isStatus = (v: unknown): v is Status => {
  const s = v as Partial<Status> | null;
  return !!s && typeof s.online === 'boolean' && typeof s.uptimeSec === 'number' && typeof s.guilds === 'number' && typeof s.version === 'string' && (s.pingMs === null || typeof s.pingMs === 'number');
};

function duration(seconds: number): string {
  const parts = [[Math.floor(seconds / 86_400), 'day'], [Math.floor(seconds / 3600) % 24, 'hour'], [Math.floor(seconds / 60) % 60, 'minute']] as const;
  const used = parts.filter(([n]) => n > 0).slice(0, 2).map(([n, unit]) => `${n} ${unit}${n === 1 ? '' : 's'}`);
  return used.join(' ') || 'Less than a minute';
}

function show(state: 'online' | 'offline' | 'error', title: string, more: string): void {
  root.dataset['state'] = state;
  // Unchanged text is left alone, so screen readers do not hear it every minute.
  if (get('state-text').textContent !== title) get('state-text').textContent = title;
  get('state-more').textContent = more;
  get('facts').hidden = state !== 'online';
  get('checked').textContent = `Checked at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
}

async function load(): Promise<void> {
  again.disabled = true;
  try {
    const response = await fetch('/api/status', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const data: unknown = response.ok ? await response.json() : null;
    if (!isStatus(data)) throw new Error('Unexpected answer');
    if (!data.online) { show('offline', 'Not connected to Discord', 'The bot is running but has lost its connection. It reconnects by itself, usually within a few minutes.'); return; }
    get('ping').textContent = data.pingMs === null ? 'Measuring' : `${data.pingMs} ms`;
    get('uptime').textContent = duration(data.uptimeSec);
    get('guilds').textContent = data.guilds.toLocaleString();
    get('version').textContent = data.version;
    show('online', 'Online', 'The bot is connected to Discord and answering commands.');
  } catch {
    show('error', 'No answer', 'The bot’s server did not respond. It may be restarting, or your connection may be down.');
  } finally {
    again.disabled = false;
    again.hidden = false;
  }
}

again.addEventListener('click', () => { void load(); });
setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
void load();
