// The Sound and Subtitles lists, and the bar's CC button.
import type { Player } from '../app.ts';
import { el, select, setIcon } from '../dom.ts';
import { ownSub, roomSubPick, soundOf, streamsOf, subtitleChoices, trackName } from '../tracks.ts';
import type { SubtitleChoices } from '../tracks.ts';
import { R, pref } from './from-room.ts';

/** A player's subtitles: what it has, and the one that is on, or that it starts with. */
export const subtitlesOf = (p: Player): SubtitleChoices => subtitleChoices(p.ms, p.subNow ?? p.subPick);
export function fillTracks(p: Player): void {
  const a = select('wp-audio'),
    s = select('wp-sub'),
    heard = soundOf(p), // what plays, not what was asked for
    { offered, chosen } = subtitlesOf(p);
  a.innerHTML = '';
  s.innerHTML = '';
  for (const x of streamsOf(p.ms, 'Audio'))
    a.appendChild(new Option(trackName(x), String(x.Index), false, x.Index === heard));
  for (const { index, name } of offered) s.appendChild(new Option(name, String(index)));
  s.value = String(chosen);
  R.avEmpty(); // (the popover may be open: its menus have their tracks now)
}

// what CC turns back on (the page's, not the player's: burned-in subtitles reload it)
let last: { item: string; index: number } | null = null;
let drawn = '';
const isOn = (p: Player | null): boolean => p?.subNow != null && p.subNow !== -1;
/** A subtitle came on, or went (-1). */
export function subChanged(p: Player, index: number): void {
  if (index !== -1) last = { item: p.item, index };
  const list = select('wp-sub'),
    value = String(index);
  if (list.value !== value) list.value = value; // (picked in the list itself, it says so already)
  renderCc();
}
// Subtitles back on: the track last on in this item, else the show's pick, else the source's default, else
// the first one listed (the Subtitles list's tracks only). Neither of the last two is a pick: ownSub.
function ccTrack(p: Player): number | null {
  const { offered } = subtitlesOf(p);
  return (
    [
      last?.item === p.item ? last.index : null,
      roomSubPick(p.ms, pref('wp_room_sub_' + p.show, '')),
      ownSub(p.ms, p.ms?.DefaultSubtitleStreamIndex),
      ownSub(p.ms, offered[1]?.index)
    ].find(i => i != null && i !== -1 && offered.some(o => o.index === i)) ?? null
  );
}
export function renderCc(): void {
  const p = R.P,
    has = !!p && subtitlesOf(p).offered.length > 1,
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
  R.pickSub(to);
}
