// What a room does while its people watch: in Settings, This room, each change saved at once, and in New room.
import { useId, useState } from 'react';
import { GIF_FILTERS, parseEmoteSets } from '../room/settings.ts';
import { Checkbox } from '../ui/checkbox.tsx';
import { PickInput } from '../ui/pick-input.tsx';
import { Select } from '../ui/select.tsx';
import { useHeld } from '../ui/use-held.ts';
import { TextSetting } from './text-setting.tsx';
import type { Watching } from './this-room.ts';

export function WatchSettings({
  now,
  gifSearch,
  onChange
}: {
  now: Watching;
  /** The server has a GIF search. */
  gifSearch: boolean;
  onChange: (what: Partial<Watching>) => void;
}) {
  const { dropPause, duck, emoteSets } = now,
    id = useId(),
    filter = useHeld(now.gifFilter),
    [dragged, drag] = useState<number | null>(null),
    db = dragged ?? duck.db;
  return (
    <div className="wp-ed-set">
      <b>While you watch</b>
      <label>
        <Checkbox checked={dropPause} onChange={e => onChange({ dropPause: e.target.checked })} />
        <span>Pause when someone drops</span>
      </label>
      <label>
        <Checkbox checked={duck.on} onChange={e => onChange({ duck: { on: e.target.checked, db: duck.db } })} />
        <span>Lower the movie while your partner talks</span>
      </label>
      <div className="wp-ed-amount">
        <label htmlFor={id}>Lower it by</label>
        <PickInput
          id={id}
          type="range"
          min={3}
          max={30}
          step={1}
          disabled={!duck.on}
          value={db}
          onStep={v => drag(+v)}
          onPick={v => {
            drag(null);
            onChange({ duck: { on: duck.on, db: +v } });
          }}
        />
        <span>{db} dB</span>
      </div>
      <b className="wp-ed-sub">7TV emotes</b>
      <TextSetting
        className="wp-ed-sets"
        spellCheck={false}
        placeholder="The server's 7TV emotes"
        aria-label="7TV emote sets for this room"
        aria-describedby={id + 'sets'}
        value={emoteSets.join(' ')}
        onSave={typed => onChange({ emoteSets: parseEmoteSets(typed) })}
      />
      <div id={id + 'sets'} className="wp-ed-note">
        Up to 5 set links or ids (7tv.app/emote-sets/…). Empty: the server&apos;s.
      </div>
      <div hidden={!gifSearch}>
        <b className="wp-ed-sub">GIF search</b>
        <Select
          className="wp-ed-filter"
          aria-label="What GIF search finds in this room"
          aria-describedby={id + 'gifs'}
          value={filter.value}
          onFocus={filter.enter}
          onBlur={filter.leave}
          onChange={e => {
            filter.set(e.target.value);
            onChange({ gifFilter: e.target.value });
          }}
        >
          {GIF_FILTERS.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </Select>
        <div id={id + 'gifs'} className="wp-ed-note">
          For everyone’s GIF searches in this room. KLIPY rates its GIFs itself, and one already posted stays.
        </div>
      </div>
    </div>
  );
}
