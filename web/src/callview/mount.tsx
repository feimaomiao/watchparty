// Where the overlay's views go on the page.
import { state } from '../overlay/page/core.ts';
import { wheelRange } from '../overlay/page/float.ts';
import { host } from '../room/host.ts';
import { mount } from '../ui/page.tsx';
import { refreshDevices } from './devices.ts';
import { Dock } from './dock-view.tsx';
import { hearLeave } from './dock.ts';
import { renderSettings } from './settings-draw.ts';
import { OverlaySettings } from './settings-view.tsx';
import { hearSettings } from './settings.ts';

/** What is in the dock. */
export function mountDock(dock: HTMLElement): void {
  mount(dock, <Dock />);
  hearLeave(dock);
}

/** The overlay's parts of Settings, in the place the page has for them. */
export function mountSettings(): void {
  const panel = document.createElement('div');
  panel.className = 'wp-setpanel';
  panel.dataset.wp = 'laymenu';
  host().settingsSlot()?.appendChild(panel);
  state.setPanel = panel;
  hearSettings();
  renderSettings(); // (up already, after a reload at #settings: its parts are drawn now)
  mount(panel, <OverlaySettings />);
  wheelRange(panel, '.wp-person input'); // the wheel turns the volumes
  refreshDevices(); // ready before Settings first opens (it can be slow)
  host().settingsChanged(); // (the list of its parts, if the sheet is up)
}
