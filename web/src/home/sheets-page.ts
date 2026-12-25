// What the side panel and Settings do to the page around them, and find on it.
import type { RoomApp } from '../room/app.ts';
import { el } from '../room/dom.ts';
import { drawNow } from '../ui/page.tsx';
import type { Address, Part, Place, SheetsPage, SheetsState } from './sheets.ts';

const partOf = (section: HTMLElement): Part => ({
  id: section.id.replace('wp-set-', ''),
  name: section.dataset.jump ?? '',
  icon: section.dataset.icon ?? '',
  group: section.dataset.group ?? ''
});
/** Not what the body holds that shows nothing, nor the panel and Settings themselves. */
const isBehind = (e: HTMLElement) =>
  e.id !== 'wp-side' && !e.inert && !/^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(e.tagName);

export function sheetsPage(R: Pick<RoomApp, 'appName'>): SheetsPage {
  let inRoom = false,
    shown: Pick<SheetsState, 'settings' | 'part'> | null = null, // what the page last said
    behind: HTMLElement[] = [], // the page under them, as long as it is out of reach
    opener: Element | null = null;
  const menuButton = () => el(inRoom ? 'wp-room-navbtn' : 'wp-navbtn');
  const sections = () => el('wp-set-body').querySelectorAll<HTMLElement>('.wp-set-part');

  /** The scrim keeps the mouse off the page under them, and this the keyboard. */
  function reach(on: boolean) {
    if (on === !behind.length) return;
    for (const e of behind) e.inert = false;
    behind = on ? [] : [...document.body.querySelectorAll<HTMLElement>(':scope > *')].filter(isBehind);
    for (const e of behind) e.inert = true;
  }
  function draw(now: SheetsState) {
    ({ inRoom } = now);
    const up = now.nav || now.settings,
      { classList } = document.body;
    drawNow();
    reach(!up);
    classList.toggle('wp-nav-open', up);
    classList.toggle('wp-settings-open', now.settings);
    if (inRoom) menuButton().setAttribute('aria-expanded', String(now.nav)); // (the homepage's says so itself)
    if (!inRoom && shown?.settings !== now.settings) document.title = (now.settings ? 'Settings · ' : '') + R.appName;
    // (by hand: some of them are other scripts')
    for (const s of sections()) s.classList.toggle('wp-set-on', partOf(s).id === now.part);
    if (shown?.part !== now.part) el('wp-set-body').scrollTop = 0;
    shown = now;
  }
  function find(to: Place): HTMLElement | null {
    if (typeof to === 'object') return el('wp-set-jump').querySelector(`[data-for="wp-set-${to.part}"]`);
    switch (to) {
      case 'menu button':
        return menuButton();
      case 'panel':
        return el(inRoom ? 'wp-nav-settings' : 'wp-nav-rooms'); // (the homepage's view that is up: its rooms)
      case 'panel, Settings':
        return el('wp-nav-settings');
      case 'Close':
        return el('wp-settings-close');
      case 'Back':
        return el('wp-settings-back');
    }
  }
  return {
    draw,
    parts: () => [...sections()].filter(s => s.matches('[data-jump]') && !s.closest('[hidden]')).map(partOf),
    downloads() {
      const lc = window.__wpLocalCopy;
      if (!lc?.settingsInto) return false;
      lc.settingsInto(el('wp-dlsettings'));
      return true;
    },
    focus: to => find(to)?.focus(),
    has: what => el(what === 'panel' ? 'wp-nav' : 'wp-settings').contains(document.activeElement),
    leaveField() {
      const at = document.activeElement;
      if (at instanceof HTMLInputElement && el('wp-settings').contains(at)) at.blur();
    },
    remember() {
      opener = document.activeElement;
    },
    goBack(from) {
      if (opener instanceof HTMLElement && opener !== document.body && opener.getClientRects().length) opener.focus();
      else (from === 'shows' ? el('wp-showsbtn') : menuButton()).focus();
    },
    tell(open, at) {
      window.dispatchEvent(new CustomEvent('wp-settings', { detail: { open, part: at } }));
    }
  };
}

const here = () => location.pathname + location.search;
const isOurs = (state: unknown) => typeof state === 'object' && state !== null && 'wpSettings' in state;
export const pageAddress: Address = {
  atSettings: () => location.hash === '#settings',
  added: () => isOurs(history.state),
  disown: () => history.replaceState(null, '', location.href),
  add: () => history.pushState({ wpSettings: true }, '', here() + '#settings'),
  clear: () => history.replaceState(null, '', here()),
  back: () => history.back()
};
