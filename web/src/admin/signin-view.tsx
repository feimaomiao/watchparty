// The sign-in, laid out as Jellyfin's own is: User, Password, Sign in, and under it Use Quick Connect.
import { useEffect, useRef, type ReactNode } from 'react';
import { Field, FieldLabel } from '../ui/field.tsx';
import { Input } from '../ui/input.tsx';
import { useStore } from '../ui/use-store.ts';
import { Brand } from './brand.tsx';
import { PlainButton, WideButton } from './parts.tsx';
import type { SignIn } from './signin.ts';

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <Field className="mb-[1.8em]">
      <FieldLabel htmlFor={id} className="mb-[.25em]">
        {label}
      </FieldLabel>
      {children}
    </Field>
  );
}
const BOX = 'rounded-[.2em] border-2 border-field px-[.25em] py-[.4em] text-[110%]';

export function SignInView({ signIn, server, jellyfin }: { signIn: SignIn; server: string; jellyfin: boolean }) {
  const { note, bad, asking, quick, busy, at } = useStore(signIn.store, s => s);
  const name = useRef<HTMLInputElement>(null),
    password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = at && (at.field === 'name' ? name : password).current;
    field?.focus();
    if (at?.select) field?.select();
  }, [at]);
  return (
    <main className="mx-auto max-w-[24em] px-4 pt-[9vh] pb-12">
      <Brand name={server} href="./" className="mb-[30px] min-h-19" />
      <h1 className="mt-0 mb-2.5 text-[26.8px]/[1.2] font-normal">Server settings</h1>
      <p id="lede" hidden={!asking} className="mt-0 mb-5.5 text-dim">
        {jellyfin
          ? 'For Jellyfin administrators: sign in with your Jellyfin account.'
          : "Enter this server's admin password."}
      </p>
      <div className="[&>.bad]:text-alert [&>p]:mt-0 [&>p]:mb-[1.2em] [&>p]:min-h-[1.35em] [&>p:empty]:hidden">
        <p id="note" role="status" className={bad ? 'note bad' : 'note'}>
          {note}
        </p>
      </div>
      <form
        id="signin"
        noValidate
        hidden={!asking}
        onSubmit={e => {
          e.preventDefault();
          void signIn.submit(name.current?.value ?? '', password.current?.value ?? '');
        }}
      >
        {jellyfin && (
          <Labeled id="name" label="User">
            <Input
              ref={name}
              id="name"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="note"
              className={BOX}
            />
          </Labeled>
        )}
        <Labeled id="password" label="Password">
          <Input
            ref={password}
            id="password"
            type="password"
            autoComplete="current-password"
            aria-describedby="note"
            className={BOX}
          />
        </Labeled>
        <WideButton id="go" type="submit" disabled={busy}>
          Sign in
        </WideButton>
      </form>
      <PlainButton id="qc" hidden={!quick} className="mt-3 flex min-h-9 w-full" onClick={() => signIn.quickConnect()}>
        Use Quick Connect
      </PlainButton>
      <p className="mt-[30px]">
        <a href="./">Back to the home page</a>
      </p>
    </main>
  );
}
