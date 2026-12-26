// New room's form, in a dialog over the homepage.
import { useRef } from 'react';
import { Colors } from '../colors/colors.tsx';
import { EpisodePick, WholePick } from '../shows/lists.tsx';
import { RowButton, RowHead } from '../shows/row.tsx';
import { SearchBox } from '../shows/search-box.tsx';
import { Dialog, DialogClose } from '../ui/dialog.tsx';
import { Button } from '../ui/button.tsx';
import { RowList } from '../ui/row-list.tsx';
import { useStore } from '../ui/use-store.ts';
import type { Form, FormRow, NewRoom } from './create.ts';
import { GuestPicker } from './guest-picker.tsx';
import { WatchSettings } from './watch-settings.tsx';

function Row({ row, form }: { row: FormRow; form: Form }) {
  const { id, name } = row,
    movie = row.kind === 'movie';
  return (
    <div
      role="group"
      aria-label={name}
      className={`wp-ed-row${movie ? ' wp-ed-movie' : ''} flex flex-col gap-1.5 border-0 border-b border-solid border-line py-2`}
    >
      <RowHead name={name}>
        <RowButton
          icon="arrow_upward"
          title={`Earlier in the list (${movie ? 'it downloads' : 'its episodes download'} first)`}
          of={name}
          onClick={() => form.moveUp(id)}
        />
        <RowButton icon="close" title="Take it off" of={name} onClick={() => form.takeOff(id)} />
      </RowHead>
      {movie ? (
        <WholePick
          className="self-start"
          whole={row.whole}
          text={row.wholeText}
          onPick={whole => form.pickWhole(id, whole)}
        />
      ) : (
        <EpisodePick picker={row.picker} />
      )}
    </div>
  );
}

function Editor({ form }: { form: Form }) {
  const { name, rows, watching, saving, note } = useStore(form.store, s => s),
    field = useRef<HTMLInputElement>(null);
  return (
    <div id="wp-editor">
      <label className="wp-ed-lbl" htmlFor="wp-ed-name">
        Room name
      </label>
      <input
        id="wp-ed-name"
        type="text"
        className="wp-ed-name"
        maxLength={60}
        placeholder="e.g. Friday Movie Night"
        title="A named room stays until someone deletes it"
        value={name}
        onChange={e => form.rename(e.target.value)}
      />
      <div className="wp-ed-lbl">Shows and movies</div>
      <RowList none={field}>
        {rows.map(row => (
          <Row key={row.id} row={row} form={form} />
        ))}
      </RowList>
      <div className="wp-ed-note" hidden={!rows.some(r => r.kind === 'movie')}>
        In parts or whole is what this browser downloads of a movie, in this room: everyone picks their own (Shows, in
        the room). One that plays as it is comes whole either way.
      </div>
      <SearchBox search={form.search} field={field} onPick={form.add} float />
      {/* (a first room needs a name and a show; the rest has good defaults) */}
      <details className="wp-ed-more">
        <summary>
          <b>More options</b>
          <span>Colors, pausing when someone drops, the sound while you talk, emotes, who can join</span>
        </summary>
        <Colors block={form.colors} />
        <WatchSettings now={watching} gifSearch={false} onChange={form.watch} />
        <GuestPicker guests={form.guests} />
      </details>
      <div className="wp-ed-foot">
        {/* (in the foot, which stays in sight however far the options are scrolled) */}
        <div role="alert" data-wp="ednote" className="mr-auto self-center text-sm text-alert">
          {note}
        </div>
        <DialogClose>Cancel</DialogClose>
        <Button
          variant="primary"
          className="wp-primary border-accent"
          disabled={saving}
          onClick={() => void form.save()}
        >
          Create room
        </Button>
      </div>
    </div>
  );
}

export function NewRoomDialog({ room, from }: { room: NewRoom; from: { readonly current: HTMLElement | null } }) {
  const form = useStore(room.store, s => s.form),
    panel = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      id="wp-edit"
      form
      open={!!form}
      onClose={room.close}
      from={from}
      first={() => panel.current?.querySelector('input') ?? null}
      label="New room"
      className="wp-edit-box inset-0 m-auto h-fit max-h-[min(90vh+34px,100vh)] w-[min(674px,calc(100%-32px))] rounded-xl border border-solid border-line p-4"
    >
      <div ref={panel}>
        <h2 id="wp-edit-title">New room</h2>
        <p id="wp-edit-note" className="wp-dim">
          Add what you&apos;ll watch: everyone&apos;s browser downloads it ahead, so it plays without stalling. A named
          room stays until someone deletes it; an unnamed one goes once it&apos;s been empty a while.
        </p>
        {form && <Editor form={form} />}
      </div>
    </Dialog>
  );
}
