// Party copies: the window that lists every copy here, and the download settings in the page's Settings. A part of
// local-copy.js (its header says what party copies are), which loads it, after ui-base.js, at the first need of either;
// they share window.__wpLocalCopyApp (LC). What it is made of is in copies/window/.
import type { CopiesApp } from './copies/app.ts';
import { CopiesWindow } from './copies/window/list-view.tsx';
import { createList } from './copies/window/list.ts';
import { createOpener } from './copies/window/opener.ts';
import { DownloadSettings } from './copies/window/settings-view.tsx';
import { createDownloads } from './copies/window/settings.ts';
import { mount } from './ui/page.tsx';

function start(LC: CopiesApp): void {
  const help = LC.BASE + '/help.html#downloads',
    list = createList(LC),
    opener = createOpener();
  const settings = () => {
    // (the window is over the sheet)
    opener.leaves();
    list.close();
    window.__wpHost?.openSettings('downloads');
  };
  mount(
    document.body.appendChild(document.createElement('div')),
    <CopiesWindow list={list} opener={opener} help={help} onSettings={settings} />
  );
  LC.openManager = () => {
    if (!list.store.get().open) opener.opens();
    list.open();
  };

  const downloads = createDownloads(LC);
  let into: HTMLElement | null = null;
  LC.settingsInto = box => {
    // (asked each time they come up, and the first time once Settings has said so)
    if (into !== box) mount(box, <DownloadSettings downloads={downloads} help={help} />);
    into = box;
    downloads.show(true);
  };
  window.addEventListener('wp-settings', ({ detail }) => {
    if (into) downloads.show(detail.open && detail.part === 'downloads');
  });
  (LC.parts = LC.parts ?? {}).dialog = true;
}
// (without local-copy.js there is nothing to be a part of)
if (window.__wpLocalCopyApp) start(window.__wpLocalCopyApp);
