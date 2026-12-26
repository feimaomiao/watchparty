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
          if (keys) focusChatButton();
        }}
      />
    </div>
  );
}

function SeatCameras() {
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
      <SeatCameras />
      <Messages />
      <NewBar />
      <Form />
      <div className="wp-chat-size" title="Drag to resize" onPointerDown={e => chatPointerDown(e.nativeEvent, true)} />
    </>
  );
}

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

export function buildPanel(): void {
  const p = document.createElement('div');
  p.className = 'wp-panel';
  document.body.appendChild(p);
  state.panel = p;
  state.callRoot = mkCallRoot();
  mount(p, <Panel />);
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
  contain(p, '[data-wp="msgs"],[data-wp="ac"],.wp-emote-scroll');
  wirePicker(p);
}
