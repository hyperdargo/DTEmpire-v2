import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { fromHex, parseList, parseNumber, rangeText, roleBlock, toHex } from './forms.ts';
import type { Channel, Guild, Role, SettingField } from './types.ts';
import { Icon } from './ui.tsx';

export interface FieldProps { id: string; field: SettingField; value: unknown; saved: unknown; guild: Guild; error?: string | undefined; onChange: (value: unknown) => void }
type Control = FieldProps & { described: string | undefined };

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const aria = ({ id, described, error }: Control) => ({ id, 'aria-describedby': described, 'aria-invalid': error ? true : undefined });
const FILTER_FROM = 9;

const TextField = (p: Control) => <input {...aria(p)} type="text" value={text(p.value)} autocomplete="off" onInput={(e) => p.onChange(e.currentTarget.value)} />;
const AreaField = (p: Control) => <textarea {...aria(p)} rows={Math.min(8, Math.max(3, text(p.value).split('\n').length + 1))} value={text(p.value)} onInput={(e) => p.onChange(e.currentTarget.value)} />;
const ToggleField = (p: Control) => <input {...aria(p)} type="checkbox" role="switch" class="switch" checked={p.value === true} onChange={(e) => p.onChange(e.currentTarget.checked)} />;

/** Number and list fields keep the typed text, so that "1." or an empty line is not rewritten under the cursor. */
function NumberField(p: Control) {
  const [typed, setTyped] = useState(text(p.value));
  return <input {...aria(p)} type="text" inputMode="decimal" class="short num" autocomplete="off" value={typed} onInput={(e) => { setTyped(e.currentTarget.value); p.onChange(parseNumber(e.currentTarget.value)); }} />;
}
function ListField(p: Control) {
  const [typed, setTyped] = useState(strings(p.value).join('\n'));
  return <textarea {...aria(p)} rows={Math.min(10, Math.max(3, typed.split('\n').length + 1))} spellcheck={false} value={typed} onInput={(e) => { setTyped(e.currentTarget.value); p.onChange(parseList(e.currentTarget.value)); }} />;
}

function SelectField(p: Control) {
  const options = p.field.options ?? [];
  const value = text(p.value);
  return <select {...aria(p)} value={value} onChange={(e) => p.onChange(e.currentTarget.value)}>{!options.some((o) => o.value === value) && <option value={value}>{value || 'Not set'}</option>}{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
}

function ColorField(p: Control) {
  const hex = toHex(p.value);
  const valid = /^#[\da-f]{6}$/i.test(hex);
  return (
    <div class="color">
      <input type="color" aria-label={`${p.field.label}: colour picker`} value={valid ? hex : '#000000'} onInput={(e) => p.onChange(fromHex(e.currentTarget.value, p.saved))} />
      <input {...aria(p)} type="text" class="short" autocomplete="off" spellcheck={false} value={hex} onInput={(e) => p.onChange(fromHex(e.currentTarget.value, p.saved))} />
    </div>
  );
}

const KIND = { channel: 'text', channels: 'text', voice: 'voice', category: 'category' } as const;
const channelsFor = (guild: Guild, type: keyof typeof KIND): Channel[] => guild.channels.filter((c) => c.kind === KIND[type]);
const labelOf = (c: Channel): string => (c.kind === 'text' ? `# ${c.name}` : c.name);

function ChannelField(p: Control) {
  const type = p.field.type as 'channel' | 'voice' | 'category';
  const channels = channelsFor(p.guild, type);
  const value = text(p.value);
  const groups = [null, ...p.guild.channels.filter((c) => c.kind === 'category').map((c) => c.id)]
    .map((parent) => ({ parent, name: p.guild.channels.find((c) => c.id === parent)?.name ?? '', items: channels.filter((c) => (type === 'category' ? null : c.parentId) === parent) })).filter((g) => g.items.length);
  return (
    <select {...aria(p)} value={value} onChange={(e) => p.onChange(e.currentTarget.value)}>
      <option value="">None</option>
      {value && !channels.some((c) => c.id === value) && <option value={value}>Deleted channel ({value})</option>}
      {groups.map(({ parent, name, items }) => { const options = items.map((c) => <option key={c.id} value={c.id}>{labelOf(c)}</option>); return parent === null ? options : <optgroup key={parent} label={name}>{options}</optgroup>; })}
    </select>
  );
}

function RoleField(p: Control) {
  const value = text(p.value);
  return (
    <select {...aria(p)} value={value} onChange={(e) => p.onChange(e.currentTarget.value)}>
      <option value="">None</option>
      {value && !p.guild.roles.some((r) => r.id === value) && <option value={value}>Deleted role ({value})</option>}
      {p.guild.roles.map((r) => { const block = roleBlock(r); return <option key={r.id} value={r.id} disabled={!!block && r.id !== value}>{block ? `${r.name} (${block})` : r.name}</option>; })}
    </select>
  );
}

interface Choice { id: string; name: string; color?: string; block?: string | undefined }
const roleChoice = (r: Role): Choice => ({ id: r.id, name: r.name, block: roleBlock(r), ...(r.color !== '#000000' && { color: r.color }) });

/** Several channels or roles: a list of check boxes. One that was deleted stays visible, so it can be removed. */
function ManyField(p: Control) {
  const [filter, setFilter] = useState('');
  const isRole = p.field.type === 'roles';
  const chosen = strings(p.value);
  const known: Choice[] = isRole ? p.guild.roles.map(roleChoice) : channelsFor(p.guild, 'channels').map((c) => ({ id: c.id, name: labelOf(c) }));
  const gone: Choice[] = chosen.filter((id) => !known.some((c) => c.id === id)).map((id) => ({ id, name: `Deleted ${isRole ? 'role' : 'channel'} (${id})` }));
  const shown = [...gone, ...known].filter((c) => c.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const toggle = (id: string, on: boolean): void => p.onChange(on ? [...chosen, id] : chosen.filter((c) => c !== id));
  return (
    <div class="many" id={p.id} tabIndex={-1}>
      {known.length >= FILTER_FROM && <input type="text" class="many-find" aria-label={`Filter ${p.field.label}`} placeholder="Filter by name" autocomplete="off" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} />}
      <div class="many-list">
        {shown.map((c) => <label key={c.id} class={c.block ? 'blocked' : undefined}><input type="checkbox" checked={chosen.includes(c.id)} disabled={!!c.block && !chosen.includes(c.id)} onChange={(e) => toggle(c.id, e.currentTarget.checked)} />{isRole && <i class="swatch" style={{ background: c.color ?? 'transparent' }} aria-hidden="true" />}<span>{c.name}{c.block && <small> ({c.block})</small>}</span></label>)}
        {!shown.length && <p class="soft">{filter ? 'Nothing matches that name.' : 'There is nothing to choose from.'}</p>}
      </div>
      <p class="soft many-count" role="status">{chosen.length} chosen</p>
    </div>
  );
}

const CONTROLS: Record<SettingField['type'], (props: Control) => ComponentChildren> = {
  toggle: ToggleField, text: TextField, textarea: AreaField, number: NumberField, select: SelectField, channel: ChannelField, voice: ChannelField, category: ChannelField, role: RoleField, channels: ManyField, roles: ManyField, list: ListField, color: ColorField,
};

function hintOf({ type, max, help }: SettingField, value: unknown): string {
  if (type === 'list') return /per line/i.test(help ?? '') ? '' : 'One per line.';
  return (type === 'textarea' || type === 'text') && max !== undefined ? `${text(value).length} of ${max.toLocaleString('en')} characters` : '';
}

export function Field(props: FieldProps) {
  const { id, field, value, error } = props;
  const Input = CONTROLS[field.type] ?? TextField;
  const hint = field.type === 'number' ? rangeText(field) : hintOf(field, value);
  const described = [field.help && `${id}-help`, hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  const many = field.type === 'channels' || field.type === 'roles';
  const Box = many ? 'fieldset' : 'div';
  const Label = many ? 'legend' : 'label';
  return (
    <Box class={`field field-${field.type}${error ? ' has-error' : ''}`} {...(many && { 'aria-describedby': described })}>
      <Label class="field-label" {...(!many && { for: id })}>{field.label}</Label>
      {field.help && <p class="soft" id={`${id}-help`}>{field.help}</p>}
      <Input {...props} described={described} />
      {hint && <p class="soft hint num" id={`${id}-hint`}>{hint}</p>}
      {error && <p class="error" id={`${id}-error`}><Icon name="alert" /> {error}</p>}
    </Box>
  );
}

