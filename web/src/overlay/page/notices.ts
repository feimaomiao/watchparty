import { draw } from '../../ui/draw.ts';
import { createStore } from '../../ui/store.ts';
import { sysDisplayText } from '../words.ts';

const NOTICE_MS = 5000,
  OUT_MS = 400,
  NOTICE_MAX = 4;
export interface Notice {
  readonly key: string;
  text: string;
  icon: string;
  out: boolean;
}
export const notices = createStore<{ all: readonly Notice[] }>({ all: [] });
const timers = new Map<string, number>();
let made = 0;

const put = (all: readonly Notice[]): boolean => draw(notices, { all });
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
  if (log.length > 200) log.shift();
}
export function setIcon(el: Element | null, name: string, after?: boolean): void {
  const attr = after ? 'data-wp-icon-after' : 'data-wp-icon';
  if (!el || (el.getAttribute(attr) || '') === (name || '')) return;
  if (name) el.setAttribute(attr, name);
  else el.removeAttribute(attr);
}
