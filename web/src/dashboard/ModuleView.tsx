import type { Drafts, Problem } from './forms.ts';
import { Field } from './fields.tsx';
import type { Guild, Module, Settings } from './types.ts';

interface Props { guild: Guild; module: Module; drafts: Drafts; problems: readonly Problem[]; version: number; switching: boolean; onSwitch: (enabled: boolean) => void; onChange: (settings: Settings, key: string, value: unknown) => void }

/** Protection is locked for everyone but the server owner. Other locked groups are always on. */
const ownerLock = (module: Module): boolean => module.locked && module.id === 'protection';
const ownerOnly = (settings: Settings): boolean => settings.id.startsWith('protection.antinuke');
export const fieldId = (settingsId: string, key: string): string => `f-${settingsId}-${key}`.replaceAll('.', '-');

function SwitchRow({ module, switching, onSwitch }: Pick<Props, 'module' | 'switching' | 'onSwitch'>) {
  if (module.locked && !ownerLock(module)) return <p class="soft">This group is always on.</p>;
  const note = ownerLock(module) ? 'Only the server owner can turn this off, because it includes anti-nuke.' : 'This takes effect at once. Settings are kept while it is off.';
  return (
    <div class="module-switch">
      <input type="checkbox" role="switch" class="switch" id="module-on" aria-describedby="module-note" checked={module.enabled} disabled={switching || module.locked} onChange={(e) => { const wanted = e.currentTarget.checked; e.currentTarget.checked = module.enabled; onSwitch(wanted); }} />
      <div><label for="module-on">{module.name} is {module.enabled ? 'on' : 'off'}</label><p class="soft" id="module-note">{switching ? 'Changing…' : note}</p></div>
    </div>
  );
}

function Block({ settings, locked, same, moduleDescription, ...props }: { settings: Settings; locked: boolean; same: boolean; moduleDescription: string } & Pick<Props, 'guild' | 'drafts' | 'problems' | 'version' | 'onChange'>) {
  const draft = props.drafts[settings.id] ?? {};
  const own = props.problems.filter((p) => p.settingsId === settings.id);
  const general = own.find((p) => !p.key);
  return (
    <section class="block" aria-labelledby={`s-${settings.id}`} id={`block-${settings.id.replaceAll('.', '-')}`} tabIndex={-1}>
      <h3 id={`s-${settings.id}`} class={same ? 'sr' : undefined}>{settings.title}</h3>
      {settings.description && !(same && settings.description === moduleDescription) && <p class="soft">{settings.description}</p>}
      {locked && <p class="note">Only the server owner can change these.</p>}
      {general && <p class="error" role="alert">{general.message}</p>}
      <fieldset class="plain" disabled={locked}><legend class="sr">{settings.title}</legend>
        {settings.fields.map((field) => <Field key={`${field.key}-${props.version}`} id={fieldId(settings.id, field.key)} field={field} guild={props.guild} saved={settings.values[field.key]} value={field.key in draft ? draft[field.key] : settings.values[field.key]} error={own.find((p) => p.key === field.key)?.message} onChange={(value) => props.onChange(settings, field.key, value)} />)}
      </fieldset>
    </section>
  );
}

export function ModuleView(props: Props) {
  const { module } = props;
  return (
    <>
      {module.id !== 'core' && <SwitchRow module={module} switching={props.switching} onSwitch={props.onSwitch} />}
      {module.settings.map((settings) => <Block moduleDescription={module.description} key={settings.id} settings={settings} same={settings.title === module.name} locked={ownerLock(module) && ownerOnly(settings)} guild={props.guild} drafts={props.drafts} problems={props.problems} version={props.version} onChange={props.onChange} />)}
      {!module.settings.length && <p>There is nothing to set up for this group. See <a href="/commands">all commands</a>.</p>}
    </>
  );
}
