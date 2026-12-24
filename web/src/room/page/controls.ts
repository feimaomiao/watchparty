// The room's bars: what their controls do.
import type { CopyJob } from '../../copies/app.ts';
import { wheelSteps } from '../../shared/wheel.ts';
import type { LoadOptions } from '../app.ts';
import { BASE, R } from './core.ts';
import { around, el, input, onClick, select, setIcon } from '../dom.ts';
import { wake, wireFullscreen } from '../fullscreen.ts';
import { wireKeys } from './keys.ts';
import { setPref } from './prefs.ts';
import { qualityMenu } from './quality.ts';
import { wireSearch } from './search.ts';
import { dlText } from '../shows.ts';
import { roomSoundSave, roomSubSave } from '../tracks.ts';
import { send } from './wire.ts';
import { fmtTime } from '../words.ts';

export function wireUi(): void {
  onClick('wp-pp', e => R.togglePlay(e));
  window.addEventListener('focus', () => {
    R.focusAt = Date.now(); // (room-sync.ts cameBy)
  });
  onClick('wp-start', () => R.seekRoom(0));
  onClick('wp-back10', () => R.seekRoom(R.curPos() - 10));
  onClick('wp-fwd10', () => R.seekRoom(R.curPos() + 10));
  onClick('wp-next', () => R.playNext());
  onClick('wp-keepwatching', e => R.togglePlay(e));
  onClick('wp-skip', () => R.pressSkip());
  onClick('wp-upnext-go', () => R.playNext());
  onClick('wp-upnext-cancel', () => R.cancelNext());
  onClick('wp-fs', () => R.toggleFullscreen());
  el('wp-off').hidden = true;
  wirePopover();
  wireFullscreen();
  wireSeek();
  wireSound();
  wireSubtitles();
  wireQuality();
  onClick('wp-copy', copyLink);
  R.wireShows();
  wireHome();
  setInterval(() => R.sendCopyState(), 15000); // how much of what's on this browser holds (Settings, Shows)
  wireDownload();
  wireSearch();
  wireKeys();
  // the page goes: Jellyfin hears Stopped, the transcode ends
  window.addEventListener('pagehide', () => {
    if (R.P?.reported) void R.report('Stopped');
  });
}

// with nothing on there are no sound or subtitle tracks to pick: a line says so (Quality, a setting
// of this browser's, stays)
// (a picker with nothing in it is left out by itself: a movie with no sound track keeps its subtitles)
export function avEmpty(): void {
  const audio = select('wp-audio'),
    sub = select('wp-sub'),
    noAudio = !R.P || !audio.options.length,
    noSub = !R.P || !sub.options.length;
  el('wp-avnone').hidden = !(noAudio && noSub);
  around(audio).hidden = noAudio;
  around(sub).hidden = noSub;
}
function wirePopover(): void {
  const pop = el('wp-avpop');
  onClick('wp-avbtn', e => {
    e.stopPropagation();
    pop.hidden = !pop.hidden;
    avEmpty();
    wake();
  });
  // A click elsewhere closes the popover, on the way DOWN (capture): before the clicked thing's own handler
  document.addEventListener(
    'click',
    e => {
      if (!pop.hidden && !(e.target instanceof Node && el('wp-avwrap').contains(e.target))) pop.hidden = true;
    },
    true
  );
}

function wireSeek(): void {
  const seek = input('wp-seek'),
    to = (duration: number): number => (duration * +seek.value) / 1000;
  seek.addEventListener('input', () => {
    R.dragging = true;
    const duration = R.P?.duration;
    if (duration) el('wp-time').textContent = fmtTime(to(duration)) + ' / ' + fmtTime(duration);
  });
  seek.addEventListener('change', () => {
    R.dragging = false;
    if (R.P?.duration) R.seekRoom(to(R.P.duration));
  });
}

/** The item loaded again where the room is, for another of its tracks or another quality. */
function loadAgain(o: LoadOptions): void {
  const p = R.P;
  if (p) R.loadItem(p.item, { sub: p.subPick, start: R.curPos(), h264: p.h264, trigger: 'track', ...o });
}
function wireSound(): void {
  const audio = select('wp-audio'),
    vol = input('wp-vol');
  audio.addEventListener('change', () => {
    const p = R.P,
      index = +audio.value;
    if (!p) return;
    setPref('wp_room_audio_' + p.show, roomSoundSave(p.ms, index)); // (by language: episodes number tracks differently)
    if (p.show) window.__wpLocalCopy?.soundPick(p.show, p.ms, index); // (the show's next copies carry it)
    loadAgain({ audio: index });
  });
  vol.addEventListener('input', () => R.setVolume(+vol.value / 100));
  let turned = 0; // the wheel over the volume: 5% a step (Shift: 1%), like the arrow keys
  vol.addEventListener(
    'wheel',
    e => {
      e.preventDefault();
      const { steps, acc } = wheelSteps(turned, e.deltaY || e.deltaX, e.deltaMode);
      turned = acc;
      if (steps) R.setVolume(Math.round(+vol.value + steps * (e.shiftKey ? 1 : 5)) / 100);
    },
    { passive: false }
  );
  R.applyVolume();
  onClick('wp-mute', () => R.toggleMute());
}

// a subtitle picked (the Subtitles list, or the bar's CC button)
export function pickSub(index: number): void {
  if (!R.P) return;
  R.P.subPick = index;
  setPref('wp_room_sub_' + R.P.show, roomSubSave(R.P.ms, index)); // the next episode of the show starts with it
  R.setSub(index);
}
function wireSubtitles(): void {
  const sub = select('wp-sub');
  sub.addEventListener('change', () => pickSub(+sub.value));
  onClick('wp-cc', () => R.toggleCc());
  onClick('wp-syncbtn', () => R.applySync());
  onClick('wp-syncchip-go', () => R.applySync());
  onClick('wp-syncchip-x', () => R.hideSyncChip());
  for (const b of el('wp-off').querySelectorAll('button'))
    b.addEventListener('click', () => {
      if (!R.P) return;
      const s = Math.round((R.subOffset() + +(b.getAttribute('data-d') ?? 0)) * 100) / 100;
      send({ type: 'suboffset', item: R.P.item, s });
    });
  R.wireSubStyle();
}

function wireQuality(): void {
  const quality = select('wp-quality');
  qualityMenu();
  quality.addEventListener('focus', qualityMenu); // (what's measured may have changed since)
  quality.addEventListener('change', () => {
    setPref('wp_room_bitrate', quality.value === '0' ? null : quality.value);
    R.bitrate = null;
    loadAgain({ audio: R.P?.audioPick, burn: R.P?.burn });
  });
}

function copyLink(): void {
  const link = location.origin + BASE + '/room/' + R.roomId,
    b = el('wp-copy');
  (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject(new Error('no clipboard'))).then(
    () => {
      setIcon(b, 'check');
      b.classList.add('wp-done');
      b.title = 'Copied';
      setTimeout(() => {
        setIcon(b, 'link');
        b.classList.remove('wp-done');
        b.title = "Copy this room's link";
      }, 1500);
    },
    () => void window.prompt('Room link:', link)
  );
}

// ← Room while an item is on: the room's home first (room-info.js goHome), the picture in a small window;
// from there, or with nothing on, ← Home page: the homepage (a middle or modified click opens that as usual)
function wireHome(): void {
  el('wp-homelink').setAttribute('href', BASE + '/');
  onClick('wp-homelink', e => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (R.goHome()) e.preventDefault();
  });
  onClick('wp-mini', () => R.leaveHome());
}

// this browser's download under way, in the bar
function wireDownload(): void {
  const dl = el('wp-dl');
  setInterval(() => {
    const j = window.__wpLocalCopy?.job() ?? null,
      t = dlText(j);
    dl.hidden = !t;
    if (dl.textContent !== t) dl.textContent = t;
    if (j) dl.title = (j.name || 'A party copy') + ' — ' + howIt(j) + ': ' + j.text;
  }, 1000);
}
function howIt(j: CopyJob): string {
  if (!j.share) return 'downloading';
  return (
    'downloading alongside the stream (' + (j.mode === 'tail' ? 'it holds the rest of the episode' : 'paced') + ')'
  );
}
