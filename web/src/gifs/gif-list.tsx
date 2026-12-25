import { memo, useRef } from 'react';
import type { OwnGif } from '../shared/protocol.gen.ts';
import { Button } from '../ui/button.tsx';
import { drawNow } from '../ui/page.tsx';
import { RowList } from '../ui/row-list.tsx';
import { useStore } from '../ui/use-store.ts';
import { openGifForm } from './gif-form.tsx';
import type { GifList as List, GifRow as Row } from './list.ts';
import type { GifSet } from './sets.ts';

const GifRow = memo(function GifRow({
  row: { key, name, src, under, may },
  busy,
  remove
}: {
  row: Row;
  busy: boolean;
  remove: (id: string) => void;
}) {
  return (
    <div className="wp-set-item wp-gif-row">
      <img alt="" loading="lazy" src={src} />
      <span className="wp-set-name">
        {name}
        {under && <small>{under}</small>}
      </span>
      <Button
        className="wp-set-btn"
        hidden={!may}
        disabled={busy}
        aria-label={'Remove ' + name}
        onClick={() => remove(key)}
      >
        Remove
      </Button>
    </div>
  );
});

/** Settings: a set's GIFs, and adding one. */
export function GifList<G extends OwnGif>({ set, list }: { set: GifSet<G>; list: List<G> }) {
  const { rows, removing, note, adding } = useStore(list.store, s => s),
    form = useRef<HTMLDivElement>(null),
    open = useRef<HTMLButtonElement>(null);
  return (
    <>
      <h4>{set.head}</h4>
      <RowList none={open}>
        {rows.map(row => (
          <GifRow key={row.key} row={row} busy={removing.includes(row.key)} remove={list.remove} />
        ))}
      </RowList>
      <div role="alert" className="wp-set-note wp-set-warn">
        {note}
      </div>
      <div className="wp-set-item" hidden={adding}>
        <span className="wp-set-name">
          Add a GIF<small>{set.help}</small>
        </span>
        <Button
          ref={open}
          className="wp-set-btn"
          onClick={() => {
            if (!form.current) return;
            list.adding();
            openGifForm(form.current, set, gif => {
              list.added(gif);
              drawNow();
              open.current?.focus();
            });
          }}
        >
          Choose a file…
        </Button>
      </div>
      <div ref={form} />
    </>
  );
}
