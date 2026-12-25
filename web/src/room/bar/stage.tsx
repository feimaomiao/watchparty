// What lies over the picture: what the page has to say, who dropped, the status line, Skip Intro and what comes next.
import { cn } from 'cn';
import type { ReactNode } from 'react';
import { Button } from '../../ui/button.tsx';
import { useStore } from '../../ui/use-store.ts';
import type { MsgAction } from '../app.ts';
import { R } from '../page/core.ts';

/** `className`: where it lies and how its words stand. */
function Panel({
  id,
  hidden,
  className,
  children
}: {
  id?: string;
  hidden?: boolean;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      hidden={hidden}
      className={cn(
        'pointer-events-auto max-w-[34em] rounded-xl border border-solid border-line bg-page/88 text-[15px] leading-[1.45] text-text',
        className
      )}
    >
      {children}
    </div>
  );
}

function Action({ action }: { action: MsgAction }) {
  const look = 'mt-2.5 px-3 py-1.25 text-[15px]';
  if ('href' in action)
    return (
      <a href={action.href} className={cn('wp-primary inline-block rounded-md no-underline', look)}>
        {action.label}
      </a>
    );
  return (
    <Button variant="primary" className={look} onClick={() => action.fn()}>
      {action.label}
    </Button>
  );
}

function Said() {
  const said = useStore(R.shown.stage, s => s.said);
  return (
    <div
      id="wp-msg"
      role="status"
      className="pointer-events-none absolute inset-0 z-6 flex items-center justify-center px-[10%] empty:hidden"
    >
      {said && (
        <Panel className="px-4.5 py-3.5 text-center">
          <div>{said.text}</div>
          {said.action && <Action action={said.action} />}
        </Panel>
      )}
    </div>
  );
}

/** Above the middle, clear of what the page says there. */
function Dropped() {
  const who = useStore(R.shown.stage, s => s.dropped);
  return (
    <Panel
      id="wp-drop"
      hidden={who === null}
      className="absolute top-[18%] left-1/2 z-6 -translate-x-1/2 px-4.5 py-3.5 text-center"
    >
      <div id="wp-drop-who">{who !== null && `${who} dropped`}</div>
      <Button
        id="wp-keepwatching"
        variant="primary"
        className="mt-2.5 px-3 py-1.25 text-[15px]"
        onClick={() => R.togglePlay('button')}
      >
        Keep watching
      </Button>
    </Panel>
  );
}

function Status() {
  const text = useStore(R.shown.stage, s => s.status);
  return (
    <div
      id="wp-status"
      className="pointer-events-none absolute bottom-2.5 left-3 z-6 max-w-[60%] rounded-md bg-paper/60 px-2.5 py-1 text-sm text-text empty:hidden"
    >
      {text}
    </div>
  );
}

function UpNext() {
  const next = useStore(R.shown.stage, s => s.next);
  return (
    <Panel id="wp-upnext" hidden={!next} className="px-3.5 py-2.5 text-left">
      <div>
        <span id="wp-upnext-text">{next?.text}</span>{' '}
        <span id="wp-upnext-title" className="font-semibold">
          {next?.title}
        </span>
      </div>
      <div className="mt-2 flex gap-1">
        <Button
          id="wp-upnext-go"
          variant="primary"
          title="s"
          className="px-3 py-1.25 text-[15px]"
          onClick={() => R.playNext()}
        >
          {next?.go}
        </Button>
        <Button
          id="wp-upnext-cancel"
          hidden={!next?.cancel}
          title="Stop after this one (c)"
          className="px-3 py-1.25 text-[15px]"
          onClick={() => R.cancelNext()}
        >
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

/** The corner opposite the status, never faded: nothing here needs the mouse. */
function SkipBox() {
  const skip = useStore(R.shown.stage, s => s.skip);
  return (
    <div
      id="wp-skipbox"
      className="pointer-events-none absolute right-6 bottom-6 z-(--wp-z-pop) flex max-w-[calc(100%-48px)] flex-col items-end gap-2 transition-[bottom] duration-200"
    >
      <Button
        id="wp-skip"
        variant="primary"
        hidden={skip === null}
        title="Skip (s)"
        className="pointer-events-auto px-4 py-2 text-[15px]"
        onClick={() => R.pressSkip()}
      >
        {skip}
      </Button>
      <UpNext />
    </div>
  );
}

export function OverPicture() {
  return (
    <>
      <Said />
      <Dropped />
      <Status />
      <SkipBox />
    </>
  );
}
