import { el } from '../dom.ts';

export type Mode = 'lobby' | 'card' | null;

const FADE_MS = 600;

export interface Stage {
  readonly show: (mode: Mode, lingerMs: number) => void;
  readonly look: (mode: 'lobby' | 'card', short: boolean) => void;
  readonly backdrop: (url: string | null) => void;
  readonly shut: () => void;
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
      box.style.setProperty('--wp-fade', FADE_MS + 'ms');
      box.style.setProperty('--wp-linger', lingerMs + 'ms');
      gone = window.setTimeout(() => (box.hidden = true), FADE_MS + lingerMs);
    },
    look(mode, short) {
      body.className = `wp-info-${mode}${short ? ' wp-info-quick' : ''}`;
    },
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
