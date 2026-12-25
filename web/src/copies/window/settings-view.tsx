// The download settings in the page's Settings. The rows are the sheet's own (room.css .wp-set-item: a name with at most
// a short line about it, and its control at the right), as those beside them are.
import type { ReactNode } from 'react';
import { Button } from '../../ui/button.tsx';
import { Checkbox } from '../../ui/checkbox.tsx';
import { Segmented } from '../../ui/segmented.tsx';
import { Select } from '../../ui/select.tsx';
import { useStore } from '../../ui/use-store.ts';
import { HelpLink } from './help-link.tsx';
import type { Choice, Downloads, DownloadsShown } from './settings.ts';

const Name = ({ label, note, warn }: { label: string; note?: ReactNode; warn?: boolean }) => (
  <span className="wp-set-name">
    {label}
    {note && <small className={warn ? 'wp-set-warn' : undefined}>{note}</small>}
  </span>
);

/** One that is on or off: all of the row is its label. */
function Tick({ name, label, note, on, disabled, onTick }: TickProps) {
  return (
    <label className="wp-set-item">
      <Name label={label} note={note} />
      <Checkbox name={name} checked={on} disabled={disabled} onChange={e => onTick(e.currentTarget.checked)} />
    </label>
  );
}
interface TickProps {
  name: string;
  label: string;
  note: string;
  on: boolean;
  disabled?: boolean;
  onTick: (on: boolean) => void;
}

/** One of a list. */
function Pick({ name, label, note, warn, choice, onPick }: PickProps) {
  return (
    <div className="wp-set-item">
      <Name label={label} note={note} warn={warn} />
      <Select
        name={name}
        aria-label={label}
        value={choice.value}
        onChange={e => onPick(e.currentTarget.value)}
        className="wp-set-sel"
      >
        {choice.options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </div>
  );
}
interface PickProps {
  name: string;
  label: string;
  note?: string;
  warn?: boolean;
  choice: Choice;
  onPick: (value: string) => void;
}

/** Where they are kept: this browser, or a folder, which a button can change for another one. */
function Where({ s, downloads }: { s: DownloadsShown; downloads: Downloads }) {
  return (
    <div className="wp-set-item">
      <span className="wp-set-name">
        Save copies in
        {s.where && <small>{s.where}</small>}
        {s.inFolder && s.kind === 'folder' && (
          <Button variant="soft" size="small" data-lc="pick" onClick={downloads.pickFolder}>
            Choose another folder…
          </Button>
        )}
      </span>
      <Segmented
        label="Save copies in"
        value={s.kind}
        choices={[
          ['browser', 'This browser', !s.inBrowser],
          ['folder', 'A folder', !s.inFolder]
        ]}
        onPick={downloads.keepIn}
        className="min-w-53 flex-none"
      />
    </div>
  );
}

export function DownloadSettings({ downloads, help }: { downloads: Downloads; help: string }) {
  const s = useStore(downloads.store, now => now);
  return (
    <div>
      <h4>For you, in this room</h4>
      <Tick
        name="wp-lc-download"
        label="Download party copies"
        note={
          s.on
            ? "What the room will watch, ahead of time, so it doesn't stall."
            : 'Streaming only: nothing downloads or plays from a copy. Copies you have stay until you delete them.'
        }
        on={s.on}
        onTick={downloads.download}
      />
      {s.on && (
        <>
          <Pick
            name="wp-lc-quality"
            label="Quality"
            note={s.link}
            warn={s.over}
            choice={s.quality}
            onPick={downloads.quality}
          />
          <Tick
            name="wp-lc-play"
            label="Play from my copy"
            note="Off: stream from the server even when you have one."
            on={s.play}
            onTick={downloads.play}
          />
          <Pick name="wp-lc-ahead" label="Episodes to keep ahead" choice={s.ahead} onPick={downloads.ahead} />
          <Tick
            name="wp-lc-stream-share"
            label="Download ahead while I stream"
            note="Only when the stream can spare the connection."
            on={s.share}
            disabled={s.ahead.value === '0'}
            onTick={downloads.share}
          />
          <h4>For you, in every room</h4>
          <Pick name="wp-lc-budget" label="Storage limit" note={s.used} choice={s.limit} onPick={downloads.limit} />
          <Where s={s} downloads={downloads} />
          <Pick name="wp-lc-clean" label="Episodes I've watched" choice={s.episodes} onPick={downloads.episodes} />
          <Pick name="wp-lc-movies" label="Movies I've watched" choice={s.movies} onPick={downloads.movies} />
          <HelpLink href={help} className="wp-set-foot" />
        </>
      )}
    </div>
  );
}
