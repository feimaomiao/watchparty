// Settings, This room. Its colors and GIFs are drawn by others, in the places they have here.
import { cn } from 'cn';
import { useStore } from '../ui/use-store.ts';
import { GuestPicker } from './guest-picker.tsx';
import type { Guests } from './guests.ts';
import { TextSetting } from './text-setting.tsx';
import type { ThisRoom } from './this-room.ts';
import { WatchSettings } from './watch-settings.tsx';
import { Button } from '../ui/button.tsx';

function WhoCanJoin({ guests, save }: { guests: Guests; save: () => void }) {
  const dirty = useStore(guests.store, s => s.dirty),
    saved = useStore(guests.store, s => s.saved);
  return (
    <>
      <div id="wp-roomguests">
        <GuestPicker guests={guests} />
      </div>
      {/* (the one setting here with a Save: it comes with the first change, and stays in sight until it is pressed) */}
      <div className={cn('wp-guests-save', dirty && 'wp-guests-dirty', !dirty && !saved && 'wp-guests-same')}>
        <span id="wp-guests-note" role="status">
          {dirty ? 'Who can join is not saved yet' : saved ? 'Saved' : ''}
        </span>
        <Button
          id="wp-guests-save"
          variant={dirty ? 'primary' : 'plain'}
          className="wp-set-btn"
          disabled={!dirty}
          onClick={save}
        >
          Save
        </Button>
      </div>
    </>
  );
}

export function RoomPart({ room }: { room: ThisRoom }) {
  const { name, watching, gifSearch, mine, guests, deleting, note } = useStore(room.store, s => s);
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
          <Button
            id="wp-delroom"
            className="wp-set-btn wp-danger"
            onClick={() => void room.remove()}
            disabled={deleting}
          >
            Delete room
          </Button>
        </div>
        <div role="alert" className="wp-set-note wp-set-warn empty:hidden">
          {note}
        </div>
      </div>
    </>
  );
}
