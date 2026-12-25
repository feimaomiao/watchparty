// The window: every copy here, with its buttons.
import { cn } from 'cn';
import { memo, useRef, type ReactNode, type RefObject } from 'react';
import { Button } from '../../ui/button.tsx';
import { Dialog, DialogClose } from '../../ui/dialog.tsx';
import { Icon } from '../../ui/icon.tsx';
import { RowList } from '../../ui/row-list.tsx';
import { useStore } from '../../ui/use-store.ts';
import { HelpLink } from './help-link.tsx';
import type { CopiesList } from './list.ts';
import type { Opener } from './opener.ts';
import type { CopyRow, GroupRow, RollRow } from './rows.ts';

// (on a phone the name has a line of its own, over the rest)
function Row({ inGroup, children, ...hooks }: RowProps) {
  return (
    <div
      className={cn(
        'flex items-center gap-x-2.5 gap-y-1 border-0 border-t border-solid border-line py-1.75 first:border-t-0 max-[480px]:flex-wrap',
        inGroup && 'pl-3.5'
      )}
      {...hooks}
    >
      {children}
    </div>
  );
}
interface RowProps {
  inGroup?: boolean;
  'data-copy'?: string;
  'data-group'?: string;
  children: ReactNode;
}

function Name({ title, className, children }: { title?: string; className?: string; children: string }) {
  return (
    <span title={title} className={cn('min-w-16 flex-1 truncate max-[480px]:basis-full', className)}>
      {children}
    </span>
  );
}
const About = ({ children }: { children: string }) => (
  <small className="min-w-0 truncate text-[11.67px] text-dim max-[480px]:flex-1">{children}</small>
);

// (each is drawn again when what it says has changed: list.ts keeps the others as they are)
const Copy = memo(function Copy({ row, list }: { row: CopyRow; list: CopiesList }) {
  const { id, label, mark } = row;
  return (
    <Row data-copy={id} inGroup={row.inGroup}>
      <Name title={row.title}>{label}</Name>
      <About>{row.about}</About>
      {mark && (
        <Button
          variant="soft"
          size="small"
          data-lc={mark}
          aria-label={(mark === 'watched' ? 'Mark watched: ' : 'Unmark: ') + label}
          title={
            mark === 'watched'
              ? 'Watched: this copy then goes like one played to the end (only here, not in Jellyfin)'
              : 'Not watched after all: keep this copy'
          }
          onClick={() => list.mark(id, mark === 'watched')}
        >
          {mark === 'watched' ? 'Mark watched' : 'Unmark'}
        </Button>
      )}
      <Button
        variant="soft"
        size="small"
        data-lc="delete"
        aria-label={'Delete: ' + label}
        onClick={() => list.remove(id)}
      >
        Delete
      </Button>
    </Row>
  );
});

const Group = memo(function Group({ row, list }: { row: GroupRow; list: CopiesList }) {
  const { key, ids, label } = row;
  const sure = useStore(list.store, s => s.sure === key);
  const what = sure
    ? `Delete ${ids.length} cop${ids.length === 1 ? 'y' : 'ies'}?`
    : row.inGroup
      ? 'Delete season'
      : 'Delete all';
  return (
    <Row data-group={key} inGroup={row.inGroup}>
      <Name className={row.inGroup ? 'font-medium' : 'font-semibold'}>{label}</Name>
      <About>{row.about}</About>
      <Button
        variant={sure ? 'danger' : 'soft'}
        size="small"
        data-lc="delgroup"
        aria-label={what + ' ' + label}
        onClick={() => list.removeGroup(key, ids, row.seriesId)}
      >
        {what}
      </Button>
    </Row>
  );
});

const Roll = memo(function Roll({ row, list }: { row: RollRow; list: CopiesList }) {
  const name = row.name || 'A movie';
  return (
    <Row>
      <Name title={row.name}>{name}</Name>
      <About>{row.about}</About>
      <Button
        variant="soft"
        size="small"
        data-lc="delroll"
        aria-label={'Delete: ' + name}
        onClick={() => list.removeRoll(row.id)}
      >
        Delete
      </Button>
    </Row>
  );
});

const Section = ({ children }: { children: string }) => (
  <div className="mt-4 mb-1.5 text-[11px] tracking-[.08em] text-dim uppercase">{children}</div>
);
const Note = ({ className, children, ...hooks }: { className?: string; children: ReactNode; 'data-lc-total'?: '' }) => (
  <div className={cn('mt-1 text-[12.5px] text-dim', className)} {...hooks}>
    {children}
  </div>
);

const CARD = 'rounded-[9px] bg-elev px-3.5 py-3';
interface ListProps {
  list: CopiesList;
  /** What has the focus once there is no row for it. */
  none: RefObject<HTMLElement | null>;
}

function Copies({ list, none: close }: ListProps) {
  const rows = useStore(list.store, s => s.rows),
    none = useStore(list.store, s => s.none),
    total = useStore(list.store, s => s.total);
  return (
    <RowList none={close} className={CARD}>
      {none && <Note>{none}</Note>}
      {rows.map(row =>
        row.kind === 'copy' ? (
          <Copy key={row.key} row={row} list={list} />
        ) : (
          <Group key={row.key} row={row} list={list} />
        )
      )}
      {total && <Note data-lc-total="">{total}</Note>}
    </RowList>
  );
}

function Rolls({ list, none }: ListProps) {
  const rolls = useStore(list.store, s => s.rolls),
    some = rolls.length > 0;
  return (
    <>
      {some && <Section>Movies in parts</Section>}
      <RowList none={none} className={some ? CARD : undefined}>
        {rolls.map(row => (
          <Roll key={row.key} row={row} list={list} />
        ))}
      </RowList>
    </>
  );
}

export function CopiesWindow({
  list,
  opener,
  help,
  onSettings
}: {
  list: CopiesList;
  opener: Opener;
  help: string;
  onSettings: () => void;
}) {
  const open = useStore(list.store, s => s.open),
    note = useStore(list.store, s => s.note),
    locked = useStore(list.store, s => s.locked);
  const close = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={list.close}
      from={opener.from}
      back={opener.back}
      label="Party copies"
      className="wp-lc-dlg inset-0 m-auto h-fit max-h-[calc(100dvh-16px)] w-[min(602px,calc(100vw-16px))] rounded-[12px] border border-solid border-line px-5 py-4.5 text-base/[1.45] [color-scheme:var(--wp-scheme)]"
    >
      <div className="mb-1.5 flex items-center justify-between">
        <h2 className="m-0 font-serif text-lg/normal font-semibold">Party copies</h2>
        <DialogClose
          ref={close}
          variant="ghost"
          data-lc="close"
          aria-label="Close"
          className="px-1.5 py-0.5 text-dim hover:text-text"
        >
          <Icon name="close" className="text-[20px]" />
        </DialogClose>
      </div>
      <Note>
        This browser downloads what the room will watch and plays its own copy, in step with everyone. Keep this tab
        open while it downloads. <HelpLink href={help} />{' '}
        <a
          href="#settings"
          data-lc="settings"
          className="whitespace-nowrap text-accent"
          onClick={e => {
            e.preventDefault(); // (the page's Settings, by its own way there)
            onSettings();
          }}
        >
          Download settings
        </a>
      </Note>
      {note && <Note className={cn(note.includes('failed') && 'text-warn')}>{note}</Note>}
      {/* the browser asks again after a restart: the pop-up that says so sends people here, Streaming only or not */}
      {locked && (
        <Note className="mt-2.5 text-warn">
          The copies folder needs permission again.{' '}
          <Button
            variant="primary"
            data-lc="allow"
            className="ml-1.5 border-0 px-3.25 py-1.75 text-[12.5px]"
            onClick={list.allowFolder}
          >
            Allow access to the folder
          </Button>
        </Note>
      )}
      <Section>Your copies</Section>
      <Copies list={list} none={close} />
      <Rolls list={list} none={close} />
    </Dialog>
  );
}
