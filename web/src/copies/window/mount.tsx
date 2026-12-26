import { mount } from '../../ui/page.tsx';
import { BASE } from '../state.ts';
import { engine } from './engine.ts';
import { CopiesWindow } from './list-view.tsx';
import { createList } from './list.ts';
import { createOpener } from './opener.ts';
import { DownloadSettings } from './settings-view.tsx';
import { createDownloads } from './settings.ts';

const HELP = BASE + '/help.html#downloads';

function makeWindow() {
  const list = createList(engine),
    opener = createOpener();
  const settings = () => {
    opener.leaves();
    list.close();
    window.__wpHost?.openSettings('downloads');
  };
  mount(
    document.body.appendChild(document.createElement('div')),
    <CopiesWindow list={list} opener={opener} help={HELP} onSettings={settings} />
  );
  return { list, opener };
}
function makeSettings() {
  const downloads = createDownloads(engine);
  let into: HTMLElement | null = null;
  window.addEventListener('wp-settings', ({ detail }) => {
    if (into) downloads.show(detail.open && detail.part === 'downloads');
  });
  return (box: HTMLElement) => {
    if (into !== box) mount(box, <DownloadSettings downloads={downloads} help={HELP} />);
    into = box;
    downloads.show(true);
  };
}
let made: ReturnType<typeof makeWindow> | null = null,
  draw: ReturnType<typeof makeSettings> | null = null;

// A moment later: mount() draws at once, which React doesn't do in the middle of an effect.
export function open(): void {
  queueMicrotask(() => {
    const { list, opener } = (made ??= makeWindow());
    if (!list.store.get().open) opener.opens();
    list.open();
  });
}
export function settingsInto(box: HTMLElement): void {
  queueMicrotask(() => {
    if (box.offsetParent !== null) (draw ??= makeSettings())(box);
  });
}
