// The stage as the info view changes it: the view's own box (room.html's #wp-info, faded out as the picture comes up),
// its backdrop, the picture's small window, and what the header's link leads to.
import { el } from '../dom.ts';

export type Mode = 'lobby' | 'card' | null;

const OUT_MS = 600; // the fade as the picture comes up (room.css)

export interface Stage {
  /** null: the picture. The words stay over it for `lingerMs`. */
  readonly show: (mode: Mode, lingerMs: number) => void;
  /** `short`: a card of words only. */
  readonly look: (mode: 'lobby' | 'card', short: boolean) => void;
  readonly backdrop: (url: string | null) => void;
  /** Nobody is let in here: only the words are left (room.css), and they are read out. */
  readonly shut: () => void;
  /** `small`: the picture is in its small window; `on`: there is one. */
  readonly picture: (small: boolean, on: boolean) => void;
}

export function createStage(): Stage {
  const box = el('wp-info'),
    body = el('wp-info-body'),
    layers = [...box.querySelectorAll<HTMLElement>('.wp-info-art')];
  let gone: number | undefined,
    art: string | null = null,
    front = 0;
  return {
    show(mode, lingerMs) {
      document.body.classList.toggle('wp-info-on', !!mode);
      clearTimeout(gone);
      box.classList.toggle('wp-info-out', !mode);
      if (mode) {
        box.hidden = false;
        return;
      }
      box.style.setProperty('--wp-linger', lingerMs + 'ms');
      gone = window.setTimeout(() => (box.hidden = true), OUT_MS + lingerMs);
    },
    look(mode, short) {
      body.className = `wp-info-${mode}${short ? ' wp-info-quick' : ''}`;
    },
    // Two layers: a new picture fades in over the old one once it has loaded.
    backdrop(url) {
      if (url === art) return;
      art = url;
      if (!url) {
        for (const l of layers) l.classList.remove('wp-in');
        return;
      }
      const picture = new Image();
      picture.onload = () => {
        if (art !== url) return;
        front ^= 1;
        const next = layers[front];
        if (next) next.style.backgroundImage = `url("${url}")`;
        layers.forEach((l, i) => l.classList.toggle('wp-in', i === front));
      };
      picture.src = url;
    },
    shut() {
      document.body.classList.add('wp-shut');
      body.role = 'status';
    },
    picture(small, on) {
      const link = el('wp-homelink'),
        toRoom = on && !small,
        title = toRoom
          ? "This room's home: its shows, with what's on playing in a small window"
          : 'The homepage: all rooms';
      if (link.title !== title) {
        link.title = title;
        el('wp-homelink-t').textContent = toRoom ? 'Room' : 'Home page';
      }
      document.body.classList.toggle('wp-mini', small);
      el('wp-mini').hidden = !small;
    }
  };
}
