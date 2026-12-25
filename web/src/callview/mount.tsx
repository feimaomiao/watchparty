// Where the overlay's views go on the page.
import { mount } from '../ui/page.tsx';
import { refreshDevices } from './devices.ts';
import { O, state } from './from-overlay.ts';
import { OverlaySettings } from './settings-view.tsx';
import { hearSettings, renderSettings } from './settings.ts';

/** The overlay's parts of Settings, in the place the page has for them. */
export function mountSettings(): void {
  const panel = document.createElement('div');
  panel.className = 'wp-setpanel';
  panel.dataset.wp = 'laymenu';
  O.host().settingsSlot()?.appendChild(panel);
  state.setPanel = panel;
  hearSettings();
  renderSettings(); // (up already, after a reload at #settings: its parts are drawn now)
  mount(panel, <OverlaySettings />);
  O.wheelRange(panel, '.wp-person input'); // the wheel turns the volumes
  refreshDevices(); // ready before Settings first opens (it can be slow)
  O.host().settingsChanged(); // (the list of its parts, if the sheet is up)
}
