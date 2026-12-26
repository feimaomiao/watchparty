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

export function mountDock(dock: HTMLElement): void {
  mount(dock, <Dock />);
  hearLeave(dock);
}

export function mountSettings(): void {
  const panel = document.createElement('div');
  panel.className = 'wp-setpanel';
  panel.dataset.wp = 'laymenu';
  host().settingsSlot()?.appendChild(panel);
  state.setPanel = panel;
  hearSettings();
  renderSettings();
  mount(panel, <OverlaySettings />);
  wheelRange(panel, '.wp-person input');
  refreshDevices();
  host().settingsChanged();
}
