// The Sound and Subtitles lists, and the bar's CC button: what they show, and what a pick does.
import type { ItemSource } from '../../shared/jellyfin.ts';
import type { Player } from '../app.ts';
import { tracksOf } from '../bar-view.ts';
import { AFRESH } from '../loading.ts';
import { say } from '../shown.ts';
import { ownSub, roomSoundSave, roomSubPick, roomSubSave, subtitleChoices } from '../tracks.ts';
import type { SubtitleChoices } from '../tracks.ts';
import { R } from '../page/core.ts';
import { pref, setPref } from '../page/prefs.ts';

/** A player's subtitles: what it has, and the one that is on, or that it starts with. */
export const subtitlesOf = (p: Player): SubtitleChoices => subtitleChoices(p.ms, p.subNow ?? p.subPick);

// what the item's file is, for a pick made while it is loaded again: the lists stay
interface Known {
  item: string;
  show: string;
  ms: ItemSource;
}
let known: Known | null = null;
const knownOf = (p: Player): Known | null => (known?.item === p.item ? known : null);
/** The lists, as the player is now. */
export function renderTracks(): void {
  const p = R.P;
  if (p?.ms && p.show && !p.loading && known?.ms !== p.ms) known = { item: p.item, show: p.show, ms: p.ms };
  say(R.shown.bar, { tracks: tracksOf(p, R.shown.bar.get().tracks) });
}

export function pickSound(index: number): void {
  const p = R.P,
    of = p && knownOf(p);
  if (!of) return;
  setPref('wp_room_audio_' + of.show, roomSoundSave(of.ms, index)); // (by language: episodes number tracks differently)
  window.__wpLocalCopy?.soundPick(of.show, of.ms, index); // (the show's next copies carry it)
  R.loadAgain(p, { ...AFRESH, audio: index, trigger: 'track' });
}
/** From the Subtitles list, or the CC button; -1: none. */
export function pickSub(index: number): void {
  const p = R.P,
    of = p && knownOf(p);
  if (!of) return;
  p.subPick = index;
  setPref('wp_room_sub_' + of.show, roomSubSave(of.ms, index)); // the next episode of the show starts with it
  R.setSub(index);
  renderTracks();
}

// what CC turns back on (the page's, not the player's: burned-in subtitles reload it)
let last: { item: string; index: number } | null = null;
/** A subtitle came on, or went (-1). */
export function subChanged(p: Player, index: number): void {
  if (index !== -1) last = { item: p.item, index };
  renderTracks();
}
// Subtitles back on: the track last on in this item, else the show's pick, else the source's default, else
// the first one listed (the Subtitles list's tracks only). Neither of the last two is a pick: ownSub.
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
