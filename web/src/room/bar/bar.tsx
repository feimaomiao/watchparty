// The player's bar: where the film is, play and the jumps, what comes next, this browser's download, volume, subtitles
// on and off, and full screen.
import { cn } from 'cn';
import type { MouseEvent } from 'react';
import { Button } from '../../ui/button.tsx';
import { Icon } from '../../ui/icon.tsx';
import { PickInput } from '../../ui/pick-input.tsx';
import { useStore } from '../../ui/use-store.ts';
import { fmtTime } from '../words.ts';
import { R, shown } from '../page/core.ts';
import { IconButton } from './icon-button.tsx';
import { drag, drop, grab, lose, release } from './seek.ts';
import { Settings } from './settings.tsx';
import { hearWheel } from './volume.ts';
import type { Clock } from '../shown.ts';

const { clock, bar } = shown;
/** Where it is, of how long: under a hand, where that is. */
const timeOf = ({ held, pos, duration }: Clock): string =>
  fmtTime(held !== null && duration ? (held * duration) / 1000 : pos) + ' / ' + fmtTime(duration);

/**
 * A slider the mouse let go of (keys make no click on one): the keyboard is the player's again, and the bars go in full
 * screen.
 */
const letGo = (e: MouseEvent<HTMLInputElement>): void => e.currentTarget.blur();

function Seek() {
  const at = useStore(clock, c => c.held ?? c.at),
    time = useStore(clock, timeOf);
  return (
    <PickInput
      type="range"
      id="wp-seek"
      aria-label="Position"
      aria-valuetext={time}
      min={0}
      max={1000}
      step={1}
      value={at}
      className="mb-0.5 h-3.5 flex-[1_0_100%] accent-accent"
      onPointerDown={e => grab(e.currentTarget.value)}
      onPointerUp={e => release(e.currentTarget.value)}
      onPointerCancel={lose}
      onBlur={lose}
      onClick={letGo}
      onStep={drag}
      onPick={drop}
    />
  );
}

/** ⏮ −10 ▶ +10 ⏭ sit together, closer than the bar's gap. */
function Transport() {
  const going = useStore(bar, b => b.going),
    next = useStore(bar, b => b.next),
    slim = '@max-[401px]/wp-bar:px-0.75';
  return (
    <>
      <IconButton
        id="wp-start"
        icon="skip_previous"
        label="Back to the start"
        title="Back to the start"
        quiet
        className={cn('-mr-1', slim)}
        onClick={() => R.seekRoom(0)}
      />
      <IconButton
        id="wp-back10"
        icon="replay_10"
        label="Back 10 seconds"
        title="Back 10 s (←)"
        quiet
        className={cn('-ml-1', slim)}
        onClick={() => R.seekRoom(R.curPos() - 10)}
      />
      <IconButton
        id="wp-pp"
        icon={going ? 'pause' : 'play_arrow'}
        label="Play or pause"
        title="Play / pause (space)"
        onClick={() => R.togglePlay('button')}
      />
      <IconButton
        id="wp-fwd10"
        icon="forward_10"
        label="Forward 10 seconds"
        title="Forward 10 s (→)"
        quiet
        className={cn('-mr-1', slim)}
        onClick={() => R.seekRoom(R.curPos() + 10)}
      />
      <IconButton
        id="wp-next"
        icon="skip_next"
        label="Next episode"
        title={next.title}
        disabled={!next.on}
        quiet
        className={cn('-ml-1 data-disabled:opacity-35 data-disabled:hover:border-transparent', slim)}
        onClick={() => R.playNext()}
      />
    </>
  );
}

function Time() {
  return (
    <span
      id="wp-time"
      className="whitespace-nowrap text-dim tabular-nums @max-[401px]/wp-bar:mr-auto @max-[401px]/wp-bar:text-xs"
    >
      {useStore(clock, timeOf)}
    </span>
  );
}
function Ends() {
  return (
    <span
      id="wp-ends"
      title="When this ends, by your clock, if nobody pauses"
      className={
        'mr-auto pl-2.5 text-sm whitespace-nowrap text-dim tabular-nums ' +
        '@max-[621px]/wp-bar:pl-1 @max-[621px]/wp-bar:text-xs @max-[401px]/wp-bar:hidden'
      }
    >
      {useStore(bar, b => b.ends)}
    </span>
  );
}

function Download() {
  const copy = useStore(bar, b => b.copy);
  return (
    <Button
      id="wp-dl"
      hidden={!copy}
      title={copy?.title ?? "This browser's party copy downloading now"}
      className="block max-w-55 truncate text-xs text-dim tabular-nums"
      onClick={() => R.openSettings('shows')}
    >
      {copy?.text}
    </Button>
  );
}

/** The subtitle check's suggestion, only while it's worth acting on. */
function Suggestion() {
  const chip = useStore(bar, b => b.check?.chip ?? null);
  return (
    <div
      id="wp-syncchip"
      role="status"
      hidden={chip === null}
      className={
        'flex max-w-85 min-w-0 items-center gap-1.5 rounded-full border border-solid border-accent/35 bg-accent-soft ' +
        'py-0.5 pr-0.5 pl-2.5 text-sm text-text motion-safe:animate-[wp-chip-in_.3s_ease-out] ' +
        '@max-[621px]/wp-bar:order-1 @max-[621px]/wp-bar:box-border @max-[621px]/wp-bar:max-w-none @max-[621px]/wp-bar:flex-[1_0_100%]'
      }
    >
      <Icon name="subtitles" className="text-[17px] text-accent" />
      <span id="wp-syncchip-t" className="min-w-0 truncate tabular-nums">
        {chip}
      </span>
      <Button
        id="wp-syncchip-go"
        variant="primary"
        title="Fix the subtitle timing for everyone in the room"
        className="rounded-full px-2.5 py-px text-sm"
        onClick={() => R.applySync()}
      >
        Apply
      </Button>
      <Button
        id="wp-syncchip-x"
        variant="ghost"
        title="Hide this suggestion (it stays under Sound, subtitles and quality)"
        aria-label="Hide this suggestion"
        className="rounded-full border-0 p-0.5 text-dim hover:text-text"
        onClick={() => R.hideSyncChip()}
      >
        <Icon name="close" className="text-[16px]" />
      </Button>
    </div>
  );
}

function Volume() {
  const volume = useStore(bar, b => b.volume),
    set = (value: string) => R.setVolume(+value / 100),
    muted = volume === 0;
  return (
    <div
      id="wp-volbox"
      ref={hearWheel}
      title="Volume, in this browser only (↑ / ↓ by 5%, Shift for 1%; past 100% the sound is boosted)"
      className="flex items-center gap-1"
    >
      <IconButton
        id="wp-mute"
        icon={muted ? 'volume_off' : volume < 50 ? 'volume_down' : 'volume_up'}
        label={muted ? 'Unmute' : 'Mute'}
        title={muted ? 'Unmute (m)' : 'Mute (m)'}
        aria-pressed={muted}
        quiet
        onClick={() => R.toggleMute()}
      />
      <PickInput
        type="range"
        id="wp-vol"
        aria-label="Volume"
        aria-valuetext={`${volume}%`}
        min={0}
        max={150}
        step={1}
        value={volume}
        className="w-24 min-w-0 accent-accent @max-[621px]/wp-bar:w-18 @max-[401px]/wp-bar:w-13"
        onClick={letGo}
        onStep={set}
        onPick={set}
      />
      <span
        id="wp-volv"
        className={cn(
          'min-w-[3.2em] text-xs tabular-nums @max-[621px]/wp-bar:hidden',
          volume > 100 ? 'text-accent' : 'text-dim'
        )}
      >
        {volume}%
      </span>
    </div>
  );
}

function Captions() {
  const has = useStore(bar, b => b.tracks.subs.length > 1),
    on = useStore(bar, b => b.tracks.sub !== -1);
  return (
    <IconButton
      id="wp-cc"
      icon={on ? 'closed_caption' : 'closed_caption_off'}
      label="Subtitles"
      title={on ? 'Subtitles off' : 'Subtitles on'}
      aria-pressed={on}
      hidden={!has}
      className={on ? 'border-accent/45 bg-accent-soft text-accent' : ''}
      onClick={() => R.toggleCc()}
    />
  );
}

function FullScreen() {
  const full = useStore(bar, b => b.full);
  return (
    <IconButton
      id="wp-fs"
      icon={full ? 'fullscreen_exit' : 'fullscreen'}
      label="Full screen"
      title="Full screen (f)"
      hidden={!('requestFullscreen' in document.documentElement)} // (an iPhone has it for a <video> alone: no chat, no call)
      onClick={() => R.toggleFullscreen()}
    />
  );
}

export function Bar() {
  return (
    <>
      <Seek />
      <Transport />
      <Time />
      <Ends />
      <Download />
      <Suggestion />
      <Volume />
      <Captions />
      <Settings />
      <FullScreen />
    </>
  );
}
