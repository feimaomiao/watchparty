import { sysDisplayText } from '../words.ts';

// What happened in the party (who paused, renamed the room, synced subtitles, joined the call...):
// a black pop-up at the bottom, like the copies' "Downloading ahead", not a line in the chat
// (10-31). The chat keeps what answers the viewer (/help, nick, not connected, auth, reload).
// A key folds a notice into the one still showing with that key (playback's coalescing; the
// copies' single toast). window.__wpNotice is the stack, for local-copy.js too.
const NOTICE_MS = 5000,
  NOTICE_MAX = 4;
interface Notice {
  key: string;
  el: HTMLElement;
  timer: number | undefined;
}
let noticeSeq = 0;
let notices: Notice[] = []; // the ones showing
export function noticeBox(): HTMLElement {
  let box = document.querySelector<HTMLElement>('.wp-notices');
  if (!box) {
    box = document.createElement('div');
    box.className = 'wp-notices wp-dark';
    document.body.appendChild(box);
  }
  if (!box.hasAttribute('role')) {
    // a live region: a screen reader reads each notice out as it appears
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
  }
  return box;
}
// icon: a Material icon's name, drawn before the text (chat-overlay.css [data-wp-icon]); none: no icon
export function notice(said: string | null | undefined, key?: string | null, icon = ''): string | null {
  const text = sysDisplayText(said);
  if (!text) return null;
  const showing = key == null ? undefined : notices.find(x => x.key === key);
  const n = showing ?? { key: key ?? 'n' + ++noticeSeq, el: document.createElement('div'), timer: undefined };
  noticeLog(!!showing, n.key, text, icon);
  if (!showing) {
    n.el.className = 'wp-notice';
    noticeBox().appendChild(n.el);
    notices.push(n);
    for (const old of notices.slice(0, -NOTICE_MAX)) dropNotice(old);
  }
  n.el.textContent = text; // textContent — XSS-safe
  setIcon(n.el, icon);
  clearTimeout(n.timer);
  n.timer = setTimeout(function () {
    n.el.classList.add('wp-notice-out');
    n.timer = setTimeout(function () {
      dropNotice(n);
    }, 400);
  }, NOTICE_MS);
  return n.key;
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
function dropNotice(n: Notice): void {
  clearTimeout(n.timer);
  notices = notices.filter(x => x !== n);
  n.el.remove();
}
