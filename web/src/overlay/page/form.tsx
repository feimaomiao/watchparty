// The form under the chat: the box, what is over it, and the emote picker's place.
import { cn } from 'cn';
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { isIme } from '../../ui/keys.ts';
import { useStore } from '../../ui/use-store.ts';
import { nameColor } from '../messages.ts';
import type { ReplyTo } from '../messages.ts';
import { replyExcerpt } from '../words.ts';
import { ChatPicker, togglePicker } from './chat-picker.tsx';
import { chat } from './chat.ts';
import { submit } from './compose.ts';
import { state } from './core.ts';
import { autoGrow, focusBox } from './input.ts';
import { cancelReply } from './reply.ts';
import { hideAc, moveAc, suggestFor, suggesting, takeAc } from './suggest.ts';
import { stopTyping, typedNow } from './wire.ts';
import { PlainButton } from '../../ui/button.tsx';

/** The suggestion marked, or the one pressed, in place of the word being typed. */
function accept(ta: HTMLTextAreaElement, at?: number): void {
  const next = takeAc(ta.value, ta.selectionStart, at);
  ta.value = next.text;
  ta.selectionStart = ta.selectionEnd = next.caret;
  ta.focus();
  autoGrow(ta);
}
function send(ta: HTMLTextAreaElement): void {
  if (!submit(ta.value)) return;
  ta.value = '';
  autoGrow(ta);
  hideAc();
}
function onKey(e: KeyboardEvent<HTMLTextAreaElement>): void {
  // Enter (and the arrows) while an IME is composing belong to the IME: that Enter accepts a
  // Japanese/Chinese/Korean conversion, and sending there sent the half-typed text
  if (isIme(e)) return;
  const ta = e.currentTarget,
    listed = suggesting();
  if (listed && e.key === 'ArrowDown') moveAc(1);
  else if (listed && e.key === 'ArrowUp') moveAc(-1);
  else if (listed && e.key === 'Tab') accept(ta);
  else if (listed && e.key === 'Escape') hideAc();
  else if (e.key === 'Escape' && chat.get().reply) cancelReply();
  else if (e.key === 'Enter' && !e.shiftKey) send(ta);
  else return;
  e.preventDefault();
}

/** (The box is a combobox over it, and keeps the focus: aria-activedescendant says which one is marked.) */
function Suggestions({ box }: { box: RefObject<HTMLTextAreaElement | null> }) {
  const { items, at } = useStore(chat, s => s.suggested),
    marked = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    marked.current?.scrollIntoView({ block: 'nearest' });
  }, [items, at]);
  return (
    <div
      className="wp-ac"
      data-wp="ac"
      id="wp-ac-list"
      role="listbox"
      aria-label="Emote suggestions"
      style={{ display: items.length ? '' : 'none' }}
    >
      {items.map((it, i) => (
        <div
          key={('char' in it ? 'face ' : 'emote ') + it.name} // (an emote can have a face's name)
          ref={i === at ? marked : undefined}
          id={'wp-ac-opt-' + i}
          className={cn('wp-ac-item', i === at && 'wp-ac-item--active')}
          role="option"
          aria-selected={i === at}
          onMouseDown={e => {
            e.preventDefault();
            if (box.current) accept(box.current, i);
          }}
        >
          {'char' in it ? (
            <span className="wp-emoji">{it.char}</span>
          ) : (
            <img className="wp-emote" srcSet={it.srcset} src={it.url} alt={it.name} />
          )}
          <span>{it.name}</span>
        </div>
      ))}
    </div>
  );
}

function ReplyChip({ to }: { to: ReplyTo }) {
  return (
    <>
      <span className="wp-quote-user wp-named" style={{ '--wp-name': nameColor(to) }}>
        {'Replying to ' + to.name}
      </span>
      <span className="wp-quote-text">{replyExcerpt(to.text)}</span>
      <PlainButton
        className="wp-reply-x"
        data-wp-icon="close"
        title="Cancel reply"
        aria-label="Cancel reply"
        onClick={() => {
          focusBox();
          cancelReply();
        }}
      />
    </>
  );
}

export function Form() {
  const reply = useStore(chat, s => s.reply),
    typing = useStore(chat, s => s.typing),
    picker = useStore(chat, s => s.picker),
    { items, at } = useStore(chat, s => s.suggested),
    box = useRef<HTMLTextAreaElement>(null);
  return (
    <form
      className="wp-form"
      data-wp="form"
      onSubmit={e => {
        e.preventDefault();
        if (box.current) send(box.current);
      }}
    >
      <div className="wp-emote-picker" data-wp="emotepicker" style={{ display: picker ? '' : 'none' }}>
        <ChatPicker />
      </div>
      <Suggestions box={box} />
      <div className="wp-replychip" data-wp="replychip" style={{ display: reply ? '' : 'none' }}>
        {reply && <ReplyChip to={reply} />}
      </div>
      <div className="wp-typing" data-wp="typing">
        {typing}
      </div>
      <div className="wp-input-row">
        <textarea
          ref={box}
          className="wp-input"
          data-wp="input"
          autoComplete="off"
          enterKeyHint="send"
          rows={1}
          placeholder="Message…"
          maxLength={2000}
          aria-label="Message"
          aria-autocomplete="list"
          aria-controls="wp-ac-list"
          aria-expanded={items.length > 0}
          aria-activedescendant={items.length ? 'wp-ac-opt-' + at : undefined}
          onInput={e => {
            const ta = e.currentTarget;
            autoGrow(ta);
            suggestFor(ta.value, ta.selectionStart);
            typedNow(ta.value);
          }}
          onBlur={() => {
            hideAc();
            stopTyping();
          }}
          onKeyDown={onKey}
        />
        <PlainButton
          className="wp-emote-btn"
          data-wp="emotebtn"
          data-wp-icon="mood"
          title="Emotes"
          aria-label="Emotes"
          aria-expanded={picker}
          onClick={() => {
            if (state.panel) togglePicker(state.panel);
          }}
        />
      </div>
    </form>
  );
}
