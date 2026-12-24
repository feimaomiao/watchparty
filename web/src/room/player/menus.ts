// The Sound and Subtitles lists, and the bar's CC button.
import type { Player } from '../app.ts';
import { el, select, setIcon } from '../dom.ts';
import { ownSub, roomSubPick, soundOf, streamsOf, subtitleKind } from '../tracks.ts';
import type { ItemStream } from '../../shared/jellyfin.ts';
import { R, pref } from './from-room.ts';

const nameOf = (s: ItemStream): string => s.DisplayTitle || s.Language || 'Track ' + s.Index;

/** The subtitle a player starts with: the one asked for if this source has it, else the source's default. */
export function currentSub(p: Player): number {
  const { subPick, ms } = p;
  if (subPick != null && (subPick === -1 || streamsOf(ms, 'Subtitle').some(x => x.Index === subPick))) return subPick;
  return ownSub(ms, ms?.DefaultSubtitleStreamIndex) ?? -1;
}
export function fillTracks(p: Player): void {
  const a = select('wp-audio'),
    s = select('wp-sub'),
    heard = soundOf(p), // what plays, not what was asked for
    on = currentSub(p);
  a.innerHTML = '';
  s.innerHTML = '';
  for (const x of streamsOf(p.ms, 'Audio'))
    a.appendChild(new Option(nameOf(x), String(x.Index), false, x.Index === heard));
  s.appendChild(new Option('Off', '-1'));
  for (const x of streamsOf(p.ms, 'Subtitle')) {
    const kind = subtitleKind(x.Codec);
    if (!kind) continue;
    const name = nameOf(x) + (kind === 'burn' ? ' (burned in)' : '');
    s.appendChild(new Option(name, String(x.Index), false, x.Index === on));
  }
  s.value = String(on);
  R.avEmpty(); // (the popover may be open: its menus have their tracks now)
}

// what CC turns back on (the page's, not the player's: burned-in subtitles reload it)
let last: { item: string; index: number } | null = null;
let drawn = '';
const isOn = (p: Player | null): boolean => p?.subNow != null && p.subNow !== -1;
/** A subtitle came on, or went (-1). */
export function subChanged(p: Player, index: number): void {
  if (index !== -1) last = { item: p.item, index };
  renderCc();
}
// Subtitles back on: the track last on in this item, else the show's pick, else the source's default, else
// the first one listed (the Subtitles list's tracks only). Neither of the last two is a pick: ownSub.
function ccTrack(p: Player): number | null {
  const listed = [...select('wp-sub').options].map(o => o.value),
    first = listed[1];
  return (
    [
      last?.item === p.item ? last.index : null,
      roomSubPick(p.ms, pref('wp_room_sub_' + p.show, '')),
      ownSub(p.ms, p.ms?.DefaultSubtitleStreamIndex),
      first === undefined ? null : ownSub(p.ms, +first)
    ].find(i => i != null && i !== -1 && listed.includes(String(i))) ?? null
  );
}
export function renderCc(): void {
  const p = R.P,
    has = !!p?.ms && select('wp-sub').options.length > 1,
    on = has && isOn(p),
    look = has + '|' + on;
  if (look === drawn) return; // (called with every bar render)
  drawn = look;
  const b = el('wp-cc');
  b.hidden = !has;
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.classList.toggle('wp-on', on);
  setIcon(b, on ? 'closed_caption' : 'closed_caption_off');
  b.title = on ? 'Subtitles off' : 'Subtitles on';
}
export function toggleCc(): void {
  const p = R.P;
  if (!p?.ms) return;
  const to = isOn(p) ? -1 : ccTrack(p);
  if (to === null) return;
  select('wp-sub').value = String(to);
  R.pickSub(to);
}
