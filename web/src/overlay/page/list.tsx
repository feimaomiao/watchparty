// The chat's list: messages, its own lines, "New messages". What is in it is rows.ts's, and where it is scrolled follow.ts's.
import { cn } from 'cn';
import { Component, createRef, memo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useStore } from '../../ui/use-store.ts';
import { MessageText } from '../message-text.tsx';
import type { MessageRow, Quote, Row, Rows, SystemRow } from '../rows.ts';
import { newMsgLabel } from '../words.ts';
import { chat } from './chat.ts';
import { BASE, state } from './core.ts';
import { gifGone } from './draw.ts';
import { follow, keepPlace, measure, open as openIn, stay, toEnd } from './follow.ts';
import { focusBox } from './input.ts';
import { clearNewbar } from './lines.ts';
import { startReply } from './reply.ts';
import { jumpTo } from './rows.ts';
import { sendReact } from './wire.ts';

declare module 'react' {
  interface CSSProperties {
    '--wp-name'?: string; // whose color .wp-named has
  }
}

/** Whether it was pressed by keyboard: the focus then goes on from it, which a mouse's needn't. */
const byKeys = (e: MouseEvent<HTMLElement>): boolean => e.currentTarget.matches(':focus-visible');

function QuoteLine({ of }: { of: Quote }) {
  return (
    <div
      className="wp-quote"
      role="button"
      tabIndex={0}
      title="Jump to message"
      onClick={() => jumpTo(of.id)}
      onKeyDown={e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        jumpTo(of.id);
      }}
    >
      <span className="wp-quote-user wp-named" style={{ '--wp-name': of.color }}>
        {of.name}
      </span>
      <span className="wp-quote-text">{typeof of.said === 'string' ? of.said : <MessageText tokens={of.said} />}</span>
    </div>
  );
}

/** The account picture before a name: none where there is none, or where it doesn't load. */
function Pic({ src }: { src: string }) {
  const [broken, setBroken] = useState('');
  if (!src || src === broken) return null;
  return <img className="wp-user-pic" alt="" draggable={false} src={src} onError={() => setBroken(src)} />;
}

function Message({ row, lit }: { row: MessageRow; lit: boolean }) {
  // the emoji to react with, while they are open
  const [emojis, setEmojis] = useState<string[] | null>(null),
    add = useRef<HTMLButtonElement>(null),
    first = useRef<HTMLButtonElement>(null);
  const { said } = row;
  function open(e: MouseEvent<HTMLElement>): void {
    if (emojis) return shut();
    openIn(() => {
      flushSync(() => setEmojis(state.reactionSet));
      return first.current?.parentElement ?? null;
    });
    if (byKeys(e)) first.current?.focus();
  }
  /** at: what has the focus from here on. */
  function shut(at?: HTMLElement | null): void {
    at?.focus();
    flushSync(() => setEmojis(null));
  }
  function pick(e: MouseEvent<HTMLElement>, emoji: string): void {
    if (row.id) sendReact(row.id, emoji);
    const keys = byKeys(e);
    shut(keys ? add.current : null);
    if (!keys && matchMedia('(hover: hover)').matches) focusBox(); // (by touch, that would bring its keyboard up)
  }
  const react = (emoji: string): void => void (row.id && sendReact(row.id, emoji));
  return (
    <div
      className={cn(
        'wp-msg',
        !row.named && 'wp-msg--cont',
        row.mention && 'wp-msg--mention',
        said.look === 'gif' && 'wp-msg--gif',
        said.look === 'jumbo' && 'wp-msg--jumbo',
        lit && 'wp-flash'
      )}
      data-wp-id={row.id || undefined}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === 'Escape' && emojis) shut(add.current);
      }}
    >
      {row.quote && <QuoteLine of={row.quote} />}
      {row.time && (
        <span className="wp-time" title={row.tip}>
          {row.time}
        </span>
      )}
      {row.named && (
        <>
          <Pic src={row.pic} />
          <span className="wp-user wp-named" style={{ '--wp-name': row.color }}>
            {row.meta.name}
          </span>
          <span className="wp-sep">: </span>
        </>
      )}
      <span className="wp-text">
        <MessageText
          tokens={said.tokens}
          names={said.names}
          large
          onGone={said.attached ? () => gifGone(said.attached) : undefined}
        />
      </span>
      <div className="wp-reacts" data-wp="reacts">
        {row.chips.map(({ emoji, count, mine }) => (
          <button
            key={emoji}
            type="button"
            className={cn('wp-chip', mine && 'wp-chip--mine')}
            aria-pressed={mine}
            aria-label={`${emoji} ${count}${mine ? ', you reacted' : ''}`}
            onClick={() => react(emoji)}
          >
            {`${emoji} ${count}`}
          </button>
        ))}
      </div>
      <button
        ref={add}
        type="button"
        className="wp-react-add"
        data-wp-icon="add_reaction"
        title="React"
        aria-label="Add reaction"
        aria-expanded={!!emojis}
        onClick={open}
      />
      <button
        type="button"
        className="wp-reply-add"
        data-wp-icon="reply"
        title="Reply"
        aria-label="Reply"
        onClick={() => startReply(row)}
      />
      {emojis && (
        <div className="wp-react-picker" data-wp="picker">
          {emojis.map((emoji, i) => (
            <button key={emoji} ref={i ? undefined : first} type="button" onClick={e => pick(e, emoji)}>
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function System({ row }: { row: SystemRow }) {
  return (
    <div className="wp-sys">
      <span className="wp-sys-t">
        {row.text}
        {/* the viewers' guide (web/help.html); a new tab, so a party room's own tab stays in the room */}
        {row.more === 'help' && (
          <a href={BASE + '/help.html'} target="_blank" rel="noopener" style={{ color: 'inherit' }}>
            How Watch Party works
          </a>
        )}
        {row.more === 'reload' && (
          <button type="button" className="wp-sys-reload" data-wp="reload" onClick={() => location.reload()}>
            Reload
          </button>
        )}
      </span>
    </div>
  );
}

const Line = memo(function Line({ row, lit }: { row: Row; lit: boolean }) {
  switch (row.kind) {
    case 'message':
      return <Message row={row} lit={lit} />;
    case 'system':
      return <System row={row} />;
    case 'divider':
      return <div className="wp-divider">New messages</div>;
  }
});

interface ListProps {
  readonly rows: Rows;
  readonly flash: number | null;
}
/** (A class: only one is asked how things are before what it draws is on the page.) */
class List extends Component<ListProps> {
  box = createRef<HTMLDivElement>();
  all = createRef<HTMLDivElement>();
  unfollow: (() => void) | undefined;

  override componentDidMount() {
    if (this.box.current && this.all.current) this.unfollow = follow(this.box.current, this.all.current);
  }

  override componentWillUnmount() {
    this.unfollow?.();
  }

  /** The row a keyboard is at, and what puts back whoever reads further up. */
  override getSnapshotBeforeUpdate(was: ListProps): { row: Element | null; back: (() => void) | null } {
    measure();
    const at = document.activeElement,
      gone = was.rows[0]?.key !== this.props.rows[0]?.key;
    return {
      row: at?.matches(':focus-visible') && this.box.current?.contains(at) ? at.closest('.wp-msg') : null,
      back: gone ? keepPlace(this.all.current?.lastElementChild ?? null) : null
    };
  }

  /** What had the focus can be gone, a reaction taken back or a row too many: its row has it then, or the first one. */
  override componentDidUpdate(
    _was: ListProps,
    _state: unknown,
    { row, back }: ReturnType<List['getSnapshotBeforeUpdate']>
  ) {
    stay();
    back?.();
    const box = this.box.current;
    if (!row || !box || box.contains(document.activeElement)) return;
    (row.isConnected ? row : box).querySelector<HTMLElement>('.wp-react-add')?.focus({ preventScroll: true });
  }

  override render() {
    return (
      <div ref={this.box} className="wp-msgs" data-wp="msgs" role="log" aria-live="polite">
        <div ref={this.all}>
          {this.props.rows.map(row => (
            <Line key={row.key} row={row} lit={row.key === this.props.flash} />
          ))}
        </div>
      </div>
    );
  }
}

export function Messages() {
  return <List rows={useStore(chat, s => s.rows)} flash={useStore(chat, s => s.flash)} />;
}

/** How many came while the viewer reads further up. */
export function NewBar() {
  const n = useStore(chat, s => s.fresh);
  return (
    <button
      type="button"
      className="wp-newbar"
      data-wp="newbar"
      data-wp-icon-after="arrow_downward"
      style={{ display: n ? '' : 'none' }}
      onClick={e => {
        if (byKeys(e)) focusBox(); // (it goes)
        toEnd();
        clearNewbar();
      }}
    >
      {n ? newMsgLabel(n) : ''}
    </button>
  );
}
