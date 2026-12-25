import { flushSync } from 'react-dom';
import { createStore } from '../../ui/store.ts';
import { sysDisplayText } from '../words.ts';

// What happened in the party (who paused, renamed the room, synced subtitles, joined the call...):
// a black pop-up at the bottom, like the copies' "Downloading ahead", not a line in the chat
// (10-31). The chat keeps what answers the viewer (/help, nick, not connected, auth, reload).
// A key folds a notice into the one still showing with that key (playback's coalescing; the
// copies' single toast). window.__wpNotice is the stack, for local-copy.js too.
const NOTICE_MS = 5000,
  OUT_MS = 400, // (.wp-notice-out)
  NOTICE_MAX = 4;
export interface Notice {
  readonly key: string;
  text: string;
  icon: string; // a Material icon's name, '' for none
  out: boolean; // it fades
}
/** The ones showing, the oldest first (notice-list.tsx draws them). */
export const notices = createStore<{ all: readonly Notice[] }>({ all: [] });
const timers = new Map<string, number>(); // by key: until it fades, then until it is gone
let made = 0;

const put = (all: readonly Notice[]): void => flushSync(() => notices.set({ all }));
const others = (key: string): Notice[] => notices.get().all.filter(n => n.key !== key);

export function notice(said: string | null | undefined, wanted?: string | null, icon = ''): string | null {
  const text = sysDisplayText(said);
  if (!text) return null;
  const { all } = notices.get(),
    key = wanted ?? 'n' + ++made,
    now: Notice = { key, text, icon, out: false },
    fold = all.some(n => n.key === key);
  noticeLog(fold, key, text, icon);
  const next = fold ? all.map(n => (n.key === key ? now : n)) : [...all, now];
  for (const old of next.slice(0, -NOTICE_MAX)) {
    clearTimeout(timers.get(old.key));
    timers.delete(old.key);
  }
  put(next.slice(-NOTICE_MAX));
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => fade(key), NOTICE_MS)
  );
  return key;
}
function fade(key: string): void {
  put(notices.get().all.map(n => (n.key === key ? { ...n, out: true } : n)));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      put(others(key));
    }, OUT_MS)
  );
}
// the harnesses' record (they run on compressed time: a pop-up may be gone before they look):
// __WATCHPARTY_TEST__.notices = [{key, text, icon}], a fold updating its notice's entry
function noticeLog(fold: boolean, key: string, text: string, icon: string): void {
  const T = window.__WATCHPARTY_TEST__;
  if (!T) return;
  const log = (T.notices = T.notices || []);
  const last = fold ? log.filter(x => x.key === key).pop() : null;
  if (last) {
    last.text = text;
    last.icon = icon;
    return;
  }
  log.push({ key, text, icon });
  if (log.length > 200) log.shift(); // (the hook object exists in production too)
}
// An element's icon, by name: a Material Icons ligature the stylesheet draws from the attribute
// (before the element's text, or after it), so the text itself stays plain. '' takes it off.
// Written only on a change: the renders that call this run about once a second.
export function setIcon(el: Element | null, name: string, after?: boolean): void {
  const attr = after ? 'data-wp-icon-after' : 'data-wp-icon';
  if (!el || (el.getAttribute(attr) || '') === (name || '')) return;
  if (name) el.setAttribute(attr, name);
  else el.removeAttribute(attr);
}
