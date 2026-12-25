// Where the overlay's views go on the page.
import { mount } from '../ui/page.tsx';
import { refreshDevices } from './devices.ts';
import { Dock } from './dock-view.tsx';
import { hearLeave } from './dock.ts';
import { O, state } from './from-overlay.ts';
import { OverlaySettings } from './settings-view.tsx';
import { hearSettings } from './settings.ts';
import { renderSettings } from './settings-draw.ts';
import { Shots } from './shots-view.tsx';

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
  O.host().settingsSlot()?.appendChild(panel);
  state.setPanel = panel;
  hearSettings();
  renderSettings(); // (up already, after a reload at #settings: its parts are drawn now)
  mount(panel, <OverlaySettings />);
  O.wheelRange(panel, '.wp-person input'); // the wheel turns the volumes
  refreshDevices(); // ready before Settings first opens (it can be slow)
  O.host().settingsChanged(); // (the list of its parts, if the sheet is up)
}

let shots: HTMLElement | null = null;
/** The photos' cards: on the page from the first one on. (Settings puts out of reach what is there as it opens.) */
export function mountShots(): void {
  if (shots) return;
  shots = document.createElement('div');
  shots.className = 'wp-shots wp-dark';
  shots.setAttribute('aria-live', 'polite');
  document.body.appendChild(shots);
  mount(shots, <Shots />);
}
