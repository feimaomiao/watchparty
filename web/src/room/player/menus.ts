import type { ItemSource } from '../../shared/jellyfin.ts';
import type { Player } from '../app.ts';
import { tracksOf } from '../bar-view.ts';
import { AFRESH } from '../loading.ts';
import { say } from '../shown.ts';
import { ownSub, roomSoundSave, roomSubPick, roomSubSave, subtitleChoices } from '../tracks.ts';
import type { SubtitleChoices } from '../tracks.ts';
import { R } from '../page/core.ts';
import { pref, setPref } from '../page/prefs.ts';

export const subtitlesOf = (p: Player): SubtitleChoices => subtitleChoices(p.ms, p.subNow ?? p.subPick);

interface Known {
  item: string;
  show: string;
  ms: ItemSource;
}
let known: Known | null = null;
const knownOf = (p: Player): Known | null => (known?.item === p.item ? known : null);
export function renderTracks(): void {
  const p = R.P;
  if (p?.ms && p.show && !p.loading && known?.ms !== p.ms) known = { item: p.item, show: p.show, ms: p.ms };
  say(R.shown.bar, { tracks: tracksOf(p, R.shown.bar.get().tracks) });
}

export function pickSound(index: number): void {
  const p = R.P,
    of = p && knownOf(p);
  if (!of) return;
  setPref('wp_room_audio_' + of.show, roomSoundSave(of.ms, index));
  window.__wpLocalCopy?.soundPick(of.show, of.ms, index);
  R.loadAgain(p, { ...AFRESH, audio: index, trigger: 'track' });
}
export function pickSub(index: number): void {
  const p = R.P,
    of = p && knownOf(p);
  if (!of) return;
  p.subPick = index;
  setPref('wp_room_sub_' + of.show, roomSubSave(of.ms, index));
  R.setSub(index);
  renderTracks();
}

let last: { item: string; index: number } | null = null;
export function subChanged(p: Player, index: number): void {
  if (index !== -1) last = { item: p.item, index };
  renderTracks();
}
function ccTrack({ item, show, ms }: Known): number | null {
  const { offered } = subtitleChoices(ms, null);
  return (
    [
      last?.item === item ? last.index : null,
      roomSubPick(ms, pref('wp_room_sub_' + show, '')),
      ownSub(ms, ms.DefaultSubtitleStreamIndex),
      ownSub(ms, offered[1]?.index)
    ].find(i => i != null && i !== -1 && offered.some(o => o.index === i)) ?? null
  );
}
export function toggleCc(): void {
  const of = R.P && knownOf(R.P);
  if (!of) return;
  const to = R.shown.bar.get().tracks.sub !== -1 ? -1 : ccTrack(of);
  if (to !== null) R.pickSub(to);
}
