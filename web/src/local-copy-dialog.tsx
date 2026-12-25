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

  const boxes = new Map<HTMLElement, () => void>();
  LC.settingsInto = box => {
    const look = boxes.get(box);
    if (look) return look(); // (Settings opens again)
    const downloads = createDownloads(LC);
    boxes.set(box, downloads.look);
    mount(box, <DownloadSettings downloads={downloads} help={help} />);
    LC.onChange(() => {
      if (box.offsetParent) downloads.look(); // (Settings is closed: it is asked for as that opens)
    });
  };
  (LC.parts = LC.parts ?? {}).dialog = true;
}
// (without local-copy.js there is nothing to be a part of)
if (window.__wpLocalCopyApp) start(window.__wpLocalCopyApp);
