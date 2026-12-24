// The pieces /admin's pages are made of: the components of ui/, dressed as Jellyfin's dashboard. A label over each
// field and what it does under it, one wide Save.
import { cn } from 'cn';
import { createContext, use, type ReactNode } from 'react';
import { Button, type ButtonProps } from '../ui/button.tsx';
import { Checkbox } from '../ui/checkbox.tsx';
import { Field, FieldDescription, FieldError, FieldLabel } from '../ui/field.tsx';
import { Icon } from '../ui/icon.tsx';
import { Input, Textarea } from '../ui/input.tsx';
import { useStore } from '../ui/use-store.ts';
import type { Admin, Line, State } from './model.ts';
import { here } from './path.ts';
import type { FieldId, FlagId, Page, SecretId, TextId } from './settings.ts';

const AdminContext = createContext<Admin | null>(null);
export const AdminProvider = AdminContext.Provider;

export function useAdmin(): Admin {
  const admin = use(AdminContext);
  if (!admin) throw new Error('outside of AdminProvider');
  return admin;
}
/** What a component shows of the state. */
export const useAdminState = <P,>(pick: (now: State) => P): P => useStore(useAdmin().store, pick);

export const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="mt-[1.6em] mb-[.8em] text-[22.3px]/[1.2] font-normal">{children}</h2>
);
export const Lede = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn('-mt-2.5 mb-5.5 max-w-[54em] text-dim [h2+&]:mt-0', className)}>{children}</p>
);

/** What something is doing now: Jellyfin's info alert. */
export function Notice({
  warn,
  id,
  hidden,
  children
}: {
  warn?: boolean;
  id?: string;
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={warn ? id : undefined}
      hidden={hidden}
      className={cn(
        'mb-[1.8em] flex items-start gap-3 rounded-[4px] px-4 py-2.5 [&_a]:text-inherit',
        warn ? 'bg-warn/12 text-(color:--wp-warn-text)' : 'bg-accent-soft text-accent-text'
      )}
    >
      <Icon name={warn ? 'warning' : 'info'} className={cn('text-[22px]', warn ? 'text-warn' : 'text-accent')} />
      <span id={warn ? undefined : id}>{children}</span>
    </div>
  );
}

export const TONES: Readonly<Record<'ok' | 'bad', string>> = { ok: 'text-live', bad: 'text-alert' };

/** How something went, as it happens: read out too. */
export function Said({ id, line, className }: { id: string; line: Line | null; className?: string }) {
  return (
    <div id={id} role="status" className={cn('mt-[.6em] min-h-[1.35em]', line?.tone && TONES[line.tone], className)}>
      {line?.text}
    </div>
  );
}

/** What a control says about itself: `desc` and what was refused, as aria-describedby finds them. */
function useAbout(id: FieldId, desc: boolean) {
  const error = useAdminState(s => s.errors.get(id));
  return {
    error,
    control: {
      id,
      'aria-describedby': [desc && id + 'Desc', id + 'Err'].filter(Boolean).join(' '),
      'aria-invalid': error ? true : undefined
    }
  };
}
export const Desc = ({ id, children }: { id?: string; children: ReactNode }) => (
  <FieldDescription id={id} className="mt-[.25em] [&+&]:mt-[.6em]">
    {children}
  </FieldDescription>
);
const ErrorLine = ({ id, error }: { id: FieldId; error: string | undefined }) => (
  <FieldError id={`${id}Err`} className="mt-[.35em]">
    {error}
  </FieldError>
);

interface About {
  label: string;
  desc?: ReactNode;
}
const FIELD = 'mb-[1.8em]';
const LABEL = 'mb-[.25em]';
const BOX = 'rounded-[.2em] border-2 border-field px-[.25em] py-[.4em] text-[110%] aria-invalid:border-alert';

/** `kind`: what is typed into it, for the browser: its keyboard on a phone, and the arrows of a number. */
export function TextField({
  id,
  label,
  desc,
  kind = 'text',
  between,
  after,
  ...input
}: About & {
  id: TextId;
  kind?: 'text' | 'url' | 'number';
  /** Between the field and what it does. */
  between?: ReactNode;
  /** After what was refused. */
  after?: ReactNode;
  placeholder?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: 'any';
}) {
  const admin = useAdmin(),
    value = useAdminState(s => s.draft[id]),
    { error, control } = useAbout(id, !!desc);
  return (
    <Field className={FIELD}>
      <FieldLabel htmlFor={id} className={LABEL}>
        {label}
      </FieldLabel>
      <Input
        {...control}
        {...input}
        type={kind}
        inputMode={kind === 'url' ? 'url' : undefined}
        autoComplete="off"
        spellCheck={id === 'instanceName' || id === 'reactionSet' ? undefined : false}
        className={BOX}
        value={value}
        onChange={e => admin.type(id, e.target.value)}
      />
      {between}
      {desc && <Desc id={`${id}Desc`}>{desc}</Desc>}
      <ErrorLine id={id} error={error} />
      {after}
    </Field>
  );
}

/** One thing a line. */
export function LinesField({ id, label, desc, ...area }: About & { id: TextId; rows: number; placeholder: string }) {
  const admin = useAdmin(),
    value = useAdminState(s => s.draft[id]),
    { error, control } = useAbout(id, !!desc);
  return (
    <Field className={FIELD}>
      <FieldLabel htmlFor={id} className={LABEL}>
        {label}
      </FieldLabel>
      <Textarea
        {...control}
        {...area}
        spellCheck={false}
        className={cn(BOX, 'text-[100%] leading-[1.4]')}
        value={value}
        onChange={e => admin.type(id, e.target.value)}
      />
      {desc && <Desc id={`${id}Desc`}>{desc}</Desc>}
      <ErrorLine id={id} error={error} />
    </Field>
  );
}

/** A secret (a token, a password): never shown back. "Saved" in it while one is kept, and Clear to remove it. */
export function SecretField({ id, label, desc, fresh }: About & { id: SecretId; fresh?: boolean }) {
  const admin = useAdmin(),
    { typed, cleared, kept } = useAdminState(s => s.secrets[id]),
    { error, control } = useAbout(id, !!desc);
  const saved = kept && !cleared;
  return (
    <Field className={FIELD}>
      <FieldLabel htmlFor={id} className={LABEL}>
        {label}
      </FieldLabel>
      <div className="flex items-stretch gap-2">
        <Input
          {...control}
          type="password"
          autoComplete={fresh ? 'new-password' : 'off'}
          placeholder={saved ? 'Saved. Type a new one to replace it' : cleared ? 'Cleared when you save' : 'Not set'}
          className={cn(BOX, 'flex-1')}
          value={typed}
          onChange={e => admin.typeSecret(id, e.target.value)}
        />
        <PlainButton
          className="clr min-h-0"
          data-for={id}
          hidden={!saved}
          aria-label={`Clear ${label}`}
          onClick={() => {
            admin.clearSecret(id);
            document.getElementById(id)?.focus(); // (the button is gone)
          }}
        >
          Clear
        </PlainButton>
      </div>
      {desc && <Desc id={`${id}Desc`}>{desc}</Desc>}
      <ErrorLine id={id} error={error} />
    </Field>
  );
}

export function CheckField({
  id,
  label,
  desc,
  more,
  disabled
}: About & { id: FlagId; more?: string; disabled?: boolean }) {
  const admin = useAdmin(),
    checked = useAdminState(s => s.draft[id]),
    { error, control } = useAbout(id, !!desc);
  return (
    <Field className={FIELD}>
      <label className="flex min-h-[1.83em] cursor-pointer items-center gap-[.75em]">
        <Checkbox
          {...control}
          disabled={disabled}
          className="size-[24.4px] border-[1.87px] text-[13.33px]"
          checked={checked}
          onChange={e => admin.tick(id, e.target.checked)}
        />
        {label}
      </label>
      <div className="ml-[2.58em]">
        {desc && <Desc id={`${id}Desc`}>{desc}</Desc>}
        {more && <Desc>{more}</Desc>}
        <ErrorLine id={id} error={error} />
      </div>
    </Field>
  );
}

export function PlainButton({ className, ...props }: ButtonProps) {
  return (
    <Button
      className={cn('min-h-9 gap-2 rounded-[4px] border-0 px-4 py-1.5 text-[14.88px] font-medium text-ink', className)}
      {...props}
    />
  );
}
export function WideButton({ className, ...props }: ButtonProps) {
  return (
    <Button
      variant="primary"
      className={cn(
        'mt-[.5em] flex min-h-10.5 w-full gap-2 rounded-[4px] border-0 px-5.5 py-2 text-[14.88px] font-bold not-data-disabled:hover:brightness-110',
        className
      )}
      {...props}
    />
  );
}

/** Save, and why it didn't. It saves every page's fields, so each page has one. */
export function Save() {
  const saving = useAdminState(s => s.saving),
    note = useAdminState(s => s.note),
    signedOut = useAdminState(s => s.signedOut);
  return (
    <>
      <WideButton type="submit" className="save" disabled={saving}>
        Save
      </WideButton>
      <div className="saveNote mt-[.6em] min-h-[1.35em] text-alert" role="alert">
        {note}
        {signedOut && (
          <>
            Not saved: your sign-in here ended.{' '}
            <a href={here()} target="_blank" rel="noopener">
              Sign in again
            </a>{' '}
            (a new tab), then press Save here.
          </>
        )}
      </div>
    </>
  );
}

/** One of the pages: all are there, one is shown, so what is typed on another stays. */
export function Sheet({
  page,
  shown,
  title,
  children
}: {
  page: Page;
  shown: Page;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      id={`page-${page}`}
      aria-labelledby={`${page}Title`}
      hidden={page !== shown}
      className={cn('page', page !== 'dashboard' && 'max-w-[54em]')}
    >
      <h1 id={`${page}Title`} className="mt-0 mb-5 text-[26.8px]/[1.2] font-normal">
        {title}
      </h1>
      {children}
    </section>
  );
}
