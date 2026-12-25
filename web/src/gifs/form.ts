import type { OwnGif } from '../shared/protocol.gen.ts';
import { GIF_MAX, gifName } from './names.ts';
import { make } from './make.ts';
import { whyNot, type GifSet } from './sets.ts';

/**
 * The form, into `box`, for `set`: a file, what it looks like, its name. done(gif) once it's saved, done(null) when
 * it's given up; whoever asked for it takes it away. Not a <form>: the chat's picker is inside one.
 */
export function gifForm<G extends OwnGif>(box: HTMLElement, set: GifSet<G>, done: (gif: G | null) => void): void {
  const f = make('div', 'wp-gifform'),
    file = make('input', ''),
    pic = make('button', 'wp-gifform-pic', 'Choose a file'),
    name = make('input', 'wp-gifform-name'),
    note = make('div', 'wp-gifform-note'),
    save = make('button', 'wp-primary', 'Save'),
    no = make('button', '', 'Cancel'),
    row = make('div', 'wp-gifform-row');
  let picked: File | null = null, // the file to send
    url = '', // its preview's
    typed = false; // the name is the viewer's own: another file leaves it
  f.setAttribute('role', 'group');
  f.setAttribute('aria-label', set.formName);
  file.type = 'file';
  file.accept = '.gif,.webp,image/gif,image/webp';
  file.hidden = true;
  file.setAttribute('aria-label', 'A GIF or WebP file from this device');
  pic.setAttribute('data-wp-icon', 'add_photo_alternate');
  name.type = 'text';
  name.maxLength = 32;
  name.placeholder = 'Name';
  name.spellcheck = false;
  name.autocomplete = 'off';
  name.setAttribute('aria-label', 'Its name: letters, digits, _ or -');
  note.setAttribute('role', 'alert');
  row.append(save, no);
  f.append(file, pic, name, note, row);
  function able(): void {
    save.disabled = !picked || !name.value.trim();
  }
  function show(text: string): void {
    note.textContent = text;
    able();
  }
  function drop(): void {
    if (url) URL.revokeObjectURL(url);
    url = '';
    picked = null;
    pic.textContent = 'Choose a file';
    pic.setAttribute('data-wp-icon', 'add_photo_alternate');
  }
  function pick(got: File): void {
    drop();
    if (got.size > GIF_MAX) return show('That file is over 8 MB.');
    picked = got;
    url = URL.createObjectURL(got);
    const img = document.createElement('img');
    img.alt = 'The file you chose. Click to choose another.';
    img.onerror = function () {
      if (picked !== got) return;
      drop();
      show('That file is not a GIF or a WebP picture.');
    };
    img.src = url;
    pic.textContent = '';
    pic.removeAttribute('data-wp-icon');
    pic.appendChild(img);
    if (!typed) name.value = gifName(got.name);
    show('');
    name.focus();
    name.select();
  }
  function close(gif: G | null): void {
    drop();
    done(gif);
  }
  function busy(on: boolean): void {
    save.disabled = pic.disabled = name.disabled = on;
    save.textContent = on ? 'Saving…' : 'Save';
  }
  function send(): void {
    if (save.disabled || !picked) return;
    busy(true);
    note.textContent = '';
    set.add(name.value.trim(), picked).then(close, async e => {
      const text = await whyNot(e);
      busy(false);
      show(text);
      name.focus();
    });
  }
  pic.addEventListener('click', () => file.click());
  file.addEventListener('change', function () {
    const got = file.files?.[0];
    if (got) pick(got);
    file.value = ''; // (the same file again is a change too)
  });
  name.addEventListener('input', function () {
    typed = !!name.value;
    able();
  });
  f.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return; // the IME's own Enter / Escape
    if (e.key === 'Escape' && !name.disabled) {
      e.preventDefault(); // (Settings stays up)
      close(null);
    } else if (e.key === 'Enter' && e.target === name) {
      e.preventDefault();
      send();
    }
  });
  save.addEventListener('click', send);
  no.addEventListener('click', () => close(null));
  able();
  box.replaceChildren(f);
  pic.focus();
  file.click(); // (the file is what comes first)
}
