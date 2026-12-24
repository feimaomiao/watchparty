// The room bar's Quality (the stream's, this room's): the connection as measured first (a line that
// can't be picked), Auto with what it measured, and the level the connection usually carries marked.
import { roomApp } from '../app.ts';
import { R } from './core.ts';
import { around, select } from '../dom.ts';
import { LEVELS, fmtMbps } from '../link.ts';
import { pref } from './prefs.ts';

// Built again only when what it says changes (a rebuild under an open menu would close it).
let drawn = '';
export function qualityMenu(): void {
  const menu = select('wp-quality'),
    lk = roomApp().link(),
    set = pref('wp_room_bitrate', '0'),
    level = +set > 0 ? +set : 0,
    auto = !level && R.bitrate && R.bitrate > 0 && R.bitrate < 1e9 ? 'Auto (≈' + fmtMbps(R.bitrate) + ')' : 'Auto';
  const opts: [value: string, text: string][] = [
    ['', lk.usual ? 'Your connection: usually ' + fmtMbps(lk.usual) : 'Your connection: not measured yet'],
    ['0', auto]
  ];
  for (const b of LEVELS) opts.push([String(b), fmtMbps(b) + (b === lk.fits ? ' (recommended)' : '')]);
  const look = JSON.stringify(opts) + set;
  if (look !== drawn) {
    drawn = look;
    menu.textContent = '';
    for (const [value, text] of opts) {
      const op = new Option(text, value);
      if (!value) op.disabled = true;
      menu.appendChild(op);
    }
  }
  menu.value = String(level);
  around(menu).title =
    'The most the stream may use, in this browser (Auto: what the connection carries)' +
    (lk.usual ? '. Your connection to the server usually carries ' + fmtMbps(lk.usual) + '.' : '');
}
