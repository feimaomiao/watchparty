import { cn } from 'cn';
import { useLayoutEffect, useRef } from 'react';
import type { OwnGif } from '../shared/protocol.gen.ts';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';
import { isIme } from '../ui/keys.ts';
import { mount } from '../ui/page.tsx';
import { useStore } from '../ui/use-store.ts';
import { canSave, createForm, type Form } from './form.ts';
import type { GifSet } from './sets.ts';

// (not a <form>: the chat's picker is inside one)
export function GifForm({ form, label }: { form: Form; label: string }) {
  const now = useStore(form.store, s => s),
    { file, url, saving } = now;
  const chooser = useRef<HTMLInputElement>(null),
    pic = useRef<HTMLButtonElement>(null),
    name = useRef<HTMLInputElement>(null),
    wasSaving = useRef(false);
  useLayoutEffect(() => {
    pic.current?.focus();
    chooser.current?.click(); // (the file is what comes first)
  }, []);
  useLayoutEffect(() => {
    if (!url) return;
    name.current?.focus();
    name.current?.select();
  }, [url]);
  useLayoutEffect(() => {
    if (wasSaving.current && !saving) name.current?.focus(); // (it wasn't saved)
    wasSaving.current = saving;
  }, [saving]);
  return (
    <div
      role="group"
      aria-label={label}
      className="wp-gifform grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 py-2.5 text-sm"
      onKeyDown={e => {
        if (e.key !== 'Escape' || saving || isIme(e)) return;
        e.preventDefault(); // (the picker stays up)
        e.stopPropagation(); // (and so does Settings: the form is gone by the time it would look at the key)
        form.giveUp();
      }}
    >
      <input
        ref={chooser}
        type="file"
        hidden
        accept=".gif,.webp,image/gif,image/webp"
        aria-label="A GIF or WebP file from this device"
        onChange={e => {
          const got = e.target.files?.[0];
          if (got) form.pick(got);
          e.target.value = ''; // (the same file again is a change too)
        }}
      />
      <Button
        ref={pic}
        disabled={saving}
        data-wp-icon={file ? undefined : 'add_photo_alternate'}
        className={cn(
          'wp-gifform-pic row-[1/4] h-25 w-28 flex-col gap-1 overflow-hidden p-1 text-xs whitespace-normal text-dim',
          !file && 'before:mr-0! before:text-[24px] before:content-[attr(data-wp-icon)]'
        )}
        onClick={() => chooser.current?.click()}
      >
        {file ? (
          <img
            key={url}
            src={url}
            alt="The file you chose. Click to choose another."
            className="max-h-full max-w-full object-contain"
            onError={() => form.broken(file)}
          />
        ) : (
          'Choose a file'
        )}
      </Button>
      <Input
        ref={name}
        maxLength={32}
        placeholder="Name"
        spellCheck={false}
        autoComplete="off"
        aria-label="Its name: letters, digits, _ or -"
        disabled={saving}
        className="wp-gifform-name px-2 py-1.5 text-sm"
        value={now.name}
        onChange={e => form.rename(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || isIme(e)) return;
          e.preventDefault();
          if (!e.repeat) form.send();
        }}
      />
      <div role="alert" className="wp-gifform-note text-[12.5px] leading-[1.35] text-accent-text">
        {now.note}
      </div>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!canSave(now)} className="wp-primary text-sm" onClick={form.send}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        <Button className="text-sm" disabled={saving} onClick={form.giveUp}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The form in the chat's picker, in `box` until it is done: done(gif) once it's saved, done(null) when it's given up. */
export function openGifForm<G extends OwnGif>(box: HTMLElement, set: GifSet<G>, done: (gif: G | null) => void): void {
  const form = createForm(set, URL, gif => {
    close();
    done(gif);
  });
  const close = mount(box, <GifForm form={form} label={set.formName} />);
}
