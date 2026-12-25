// The room bar's Quality (the stream's, this room's): the connection as measured first (a line that
// can't be picked), Auto with what it measured, and the level the connection usually carries marked.
import { R } from './core.ts';
import { fmtRate } from '../../shared/connection.ts';
import { LEVELS } from '../link.ts';
import { AFRESH } from '../loading.ts';
import { pref, setPref } from './prefs.ts';
import { say } from '../shown.ts';

export function qualityMenu(): void {
  const lk = R.link(),
    set = +pref('wp_room_bitrate', '0'),
    level = set > 0 ? set : 0,
    auto = !level && R.bitrate && R.bitrate > 0 && R.bitrate < 1e9 ? 'Auto (≈' + fmtRate(R.bitrate) + ')' : 'Auto';
  const choices = [
    {
      value: '',
      text: lk.usual ? 'Your connection: usually ' + fmtRate(lk.usual) : 'Your connection: not measured yet'
    },
    { value: '0', text: auto },
    ...LEVELS.map(b => ({ value: String(b), text: fmtRate(b) + (b === lk.fits ? ' (recommended)' : '') }))
  ];
  const title =
    'The most the stream may use, in this browser (Auto: what the connection carries)' +
    (lk.usual ? '. Your connection to the server usually carries ' + fmtRate(lk.usual) + '.' : '');
  say(R.shown.bar, { quality: { choices, value: String(level), title } });
}
export function pickQuality(level: string): void {
  setPref('wp_room_bitrate', level === '0' ? null : level);
  R.bitrate = null;
  qualityMenu();
  if (R.P) R.loadAgain(R.P, { ...AFRESH, trigger: 'track' });
}
