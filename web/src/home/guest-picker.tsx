// Who can join: anyone signed in, or only the people ticked.
import { useId, useState } from 'react';
import { isIme } from '../ui/keys.ts';
import { useStore } from '../ui/use-store.ts';
import type { Guests } from './guests.ts';

export function GuestPicker({ guests }: { guests: Guests }) {
  const { only, names, ticked } = useStore(guests.store, s => s),
    [typed, type] = useState(''),
    group = useId();
  const choice = (list: boolean, text: string) => (
    <label>
      <input
        type="radio"
        name={group}
        value={list ? 'list' : 'anyone'}
        checked={only === list}
        onChange={() => guests.pickOnly(list)}
      />{' '}
      {text}
    </label>
  );
  return (
    <div className="wp-ed-access">
      <b>Who can join</b>
      {choice(false, 'Anyone signed in')}
      {choice(true, 'Only these people:')}
      <div className="wp-ed-people" hidden={!only}>
        {names.map(name => (
          <label key={name}>
            <input
              type="checkbox"
              value={name}
              checked={ticked.has(name)}
              onChange={e => guests.tick(name, e.target.checked)}
            />{' '}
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
