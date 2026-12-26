// Who can join: anyone signed in, or only the people ticked.
import { useState } from 'react';
import { Checkbox } from '../ui/checkbox.tsx';
import { isIme } from '../ui/keys.ts';
import { Segmented } from '../ui/segmented.tsx';
import { useStore } from '../ui/use-store.ts';
import type { Guests } from './guests.ts';

const CHOICES = [
  ['anyone', 'Anyone signed in'],
  ['list', 'Only these people']
] as const;

export function GuestPicker({ guests }: { guests: Guests }) {
  const { only, names, ticked } = useStore(guests.store, s => s),
    [typed, type] = useState('');
  return (
    <div className="wp-ed-access">
      <b>Who can join</b>
      <Segmented
        label="Who can join"
        choices={CHOICES}
        value={only ? 'list' : 'anyone'}
        onPick={who => guests.pickOnly(who === 'list')}
        className="my-2"
      />
      <div className="wp-ed-people" hidden={!only}>
        {names.map(name => (
          <label key={name}>
            <Checkbox value={name} checked={ticked.has(name)} onChange={e => guests.tick(name, e.target.checked)} />
            {name}
          </label>
        ))}
      </div>
      <input
        type="text"
        className="wp-ed-addp"
        placeholder="Someone else? Their Jellyfin user name, then Enter"
        aria-label="Someone else: their Jellyfin user name, then Enter"
        hidden={!only}
        value={typed}
        onChange={e => type(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || isIme(e)) return;
          e.preventDefault();
          guests.add(typed);
          type('');
        }}
      />
      <div className="wp-ed-note">You can always join. A room needs a name to keep a guest list.</div>
    </div>
  );
}
