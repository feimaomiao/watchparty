// Settings, This room. Its colors and GIFs are drawn by others, in the places they have here.
import { useRef } from 'react';
import { useStore } from '../ui/use-store.ts';
import { GuestPicker } from './guest-picker.tsx';
import type { Guests } from './guests.ts';
import { TextSetting } from './text-setting.tsx';
import type { ThisRoom } from './this-room.ts';
import { WatchSettings } from './watch-settings.tsx';

function WhoCanJoin({ guests, save }: { guests: Guests; save: () => void }) {
  const dirty = useStore(guests.store, s => s.dirty),
    saved = useStore(guests.store, s => s.saved),
    picker = useRef<HTMLDivElement>(null);
  return (
    <>
      <div id="wp-roomguests" ref={picker}>
        <GuestPicker guests={guests} />
      </div>
      <div className="wp-guests-save">
        <span id="wp-guests-note" role="status">
          {dirty ? 'Not saved yet' : saved ? 'Saved' : ''}
        </span>
        <button
          id="wp-guests-save"
          className="wp-set-btn"
          type="button"
          disabled={!dirty}
          onClick={() => {
            save();
            // (it is off now, and would lose the keyboard)
            if (!guests.store.get().dirty) picker.current?.querySelector<HTMLElement>('input:checked')?.focus();
          }}
        >
          Save
        </button>
      </div>
    </>
  );
}

export function RoomPart({ room, remove }: { room: ThisRoom; remove: () => void }) {
  const { name, watching, gifSearch, mine, guests } = useStore(room.store, s => s);
  return (
    <>
      <div className="wp-set-item">
        <label className="wp-set-name" htmlFor="wp-set-roomname">
          Name<small>A room with a name stays until its creator deletes it.</small>
        </label>
        <TextSetting
          id="wp-set-roomname"
          className="wp-set-sel"
          maxLength={60}
          placeholder="e.g. Friday Movie Night"
          value={name}
          onSave={room.rename}
        />
      </div>
      <div id="wp-roomcolors" />
      <div id="wp-roomset">
        <WatchSettings now={watching} gifSearch={gifSearch} onChange={room.change} />
      </div>
      <div id="wp-roomgifs" />
      <div id="wp-roomowner" hidden={!mine}>
        {guests && <WhoCanJoin guests={guests} save={room.saveGuests} />}
        <div className="wp-set-item wp-set-del">
          <span className="wp-set-name">
            Delete this room<small>Its chat, shows, GIFs and place go too, for everyone.</small>
          </span>
          <button id="wp-delroom" className="wp-set-btn wp-danger" type="button" onClick={remove}>
            Delete room
          </button>
        </div>
      </div>
    </>
  );
}
