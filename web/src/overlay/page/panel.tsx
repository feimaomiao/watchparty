import { cn } from 'cn';
import { useLayoutEffect } from 'react';
import { mount } from '../../ui/page.tsx';
import { useStore } from '../../ui/use-store.ts';
import { chatPointerDown, wakeChat } from './chat-box.ts';
import { wirePicker } from './chat-picker.tsx';
import { chat } from './chat.ts';
import { state } from './core.ts';
import { contain } from './float.ts';
import { Form } from './form.tsx';
import { seatCameras } from './layout.ts';
import { Messages, NewBar } from './list.tsx';
import { focusChatButton, toggle } from './toggle.ts';
import { PlainButton } from '../../ui/button.tsx';

/** (Floating, the chat is dragged by it.) */
function Head() {
  const title = useStore(chat, s => s.title),
    status = useStore(chat, s => s.status);
  return (
    <div className="wp-head" onPointerDown={e => chatPointerDown(e.nativeEvent, false)}>
      <span className="wp-title">{title}</span>
      <span className={cn('wp-status', !status.live && 'wp-status--off')} data-wp="status" title={status.tip}>
        {status.text}
      </span>
      <PlainButton
        className="wp-close"
        data-wp="close"
        data-wp-icon="close"
        aria-label="Close chat"
        title="Close chat"
        onClick={e => {
          const keys = e.currentTarget.matches(':focus-visible');
          toggle();
          if (keys) focusChatButton(); // (this one goes with the panel)
        }}
      />
    </div>
  );
}

/**
 * The cameras are the call's: the node is made once, and nothing here draws it, or a video would lose its picture. It is put
 * in whenever the panel is made: at first, and after a break.
 */
function Cameras() {
  useLayoutEffect(() => {
    const { panel, callRoot } = state;
    if (panel && callRoot && (!callRoot.isConnected || panel.contains(callRoot))) seatCameras(panel, callRoot);
  }, []);
  return null;
}

function Panel() {
  return (
    <>
      <Head />
      <Cameras />
      <Messages />
      <NewBar />
      <Form />
      <div className="wp-chat-size" title="Drag to resize" onPointerDown={e => chatPointerDown(e.nativeEvent, true)} />
    </>
  );
}

/** What the cameras are in, above the messages or in a column of its own (layout.ts). */
function mkCallRoot(): HTMLElement {
  const call = document.createElement('div'),
    grid = document.createElement('div');
  call.className = 'wp-call wp-dark';
  call.setAttribute('data-wp', 'call');
  grid.className = 'wp-call-grid';
  grid.setAttribute('data-wp', 'callgrid');
  call.appendChild(grid);
  return call;
}

/** The chat's panel. Its own classes, place and size are layout.ts's and chat-box.ts's; what is in it is drawn here. */
export function buildPanel(): void {
  const p = document.createElement('div');
  p.className = 'wp-panel';
  document.body.appendChild(p);
  state.panel = p;
  state.callRoot = mkCallRoot();
  mount(p, <Panel />);
  // Floating chat goes see-through when idle; hover, focus and new messages make it solid.
  p.addEventListener('mouseenter', function () {
    state.chatHover = true;
    wakeChat();
  });
  p.addEventListener('mouseleave', function () {
    state.chatHover = false;
    wakeChat();
  });
  p.addEventListener('focusin', () => wakeChat());
  p.addEventListener('focusout', () => wakeChat());
  // The room's player shortcuts (m, f, space, the arrows) never hear a key pressed in here, and the wheel scrolls
  // the chat's own lists, never the page behind it.
  contain(p, '[data-wp="msgs"],[data-wp="ac"],.wp-emote-scroll');
  wirePicker(p);
}
