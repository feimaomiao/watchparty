// The lists in the row of a show or a movie: the episode it is at, and how much of a movie comes here.
import { cn } from 'cn';
import { useState } from 'react';
import { Select } from '../ui/select.tsx';
import { useStore } from '../ui/use-store.ts';
import type { Choice, EpisodePicker } from './episode-picker.ts';

const options = (all: readonly Choice[]) =>
  all.map(({ id, text }) => (
    <option key={id} value={id}>
      {text}
    </option>
  ));

/** Its season, and that season's episodes. */
export function EpisodePick({ picker, className }: { picker: EpisodePicker; className?: string }) {
  const { seasons, season, episodes, episode } = useStore(picker.store, s => s);
  return (
    <div
      data-slot="episode-pick"
      className={cn('flex items-center gap-1.5', className)}
      onFocus={() => picker.held(true)}
      onBlur={() => picker.held(false)}
    >
      <Select
        aria-label="Season"
        className="max-w-35 shrink-0"
        value={season}
        onChange={e => picker.pickSeason(e.target.value)}
      >
        {options(seasons)}
      </Select>
      <Select
        aria-label="Next episode"
        className="flex-1"
        value={episode}
        onChange={e => picker.pickEpisode(e.target.value)}
      >
        {episodes && !episode && (
          <option value="" disabled>
            Choose an episode
          </option>
        )}
        {options(episodes ?? [])}
      </Select>
    </div>
  );
}

/**
 * How much of a movie this browser downloads, in this room: in parts as it is watched, or the whole of it. `text`: what
 * the whole of it is called. While the list has the keyboard, and may be open, it stays as it is.
 */
export function WholePick({
  whole,
  text,
  onPick,
  className,
  hidden
}: {
  whole: boolean;
  text: string;
  onPick: (whole: boolean) => void;
  className?: string;
  hidden?: boolean;
}) {
  const [held, hold] = useState<{ whole: boolean; text: string } | null>(null),
    now = held ?? { whole, text };
  return (
    <Select
      className={cn('wp-whole', className)}
      title="What this browser downloads of it, in this room (the others pick their own)"
      aria-label="How much of it to download"
      hidden={hidden}
      value={now.whole ? 'whole' : 'part'}
      onFocus={() => hold({ whole, text })}
      onBlur={() => hold(null)}
      onChange={e => {
        const all = e.target.value === 'whole';
        if (held) hold({ ...held, whole: all });
        onPick(all);
      }}
    >
      <option value="part">In parts</option>
      <option value="whole">{now.text}</option>
    </Select>
  );
}
