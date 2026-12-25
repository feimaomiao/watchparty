// The room info view's words, as they lie over the backdrop: the title, the facts, the actions, and the room's shows.
import { cn } from 'cn';
import { useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react';
import { Button } from '../../ui/button.tsx';
import { Face } from '../../ui/face.tsx';
import { Icon } from '../../ui/icon.tsx';
import { useStore } from '../../ui/use-store.ts';
import { ShowStrip } from './strip.tsx';
import type { InfoView } from './view.ts';
import type { Act, Here, Says, Together } from './words.ts';

/** Buttons that come and go: when the one the keyboard is on goes, the first of those that stay has it. */
function Row({ className, children }: { className: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null),
    had = useRef(false);
  useLayoutEffect(() => {
    if (!had.current || document.activeElement !== document.body) return;
    had.current = false; // (with none left the keyboard is nowhere, and those that come later leave it there)
    row.current?.querySelector('button')?.focus();
  });
  const left = (e: FocusEvent<HTMLElement>) => {
    had.current = e.currentTarget.contains(e.relatedTarget);
  };
  return (
    <div ref={row} onFocus={() => void (had.current = true)} onBlur={left} className={className}>
      {children}
    </div>
  );
}

function Title({ title: { name, logo } }: { title: Says['title'] }) {
  const [broken, setBroken] = useState('');
  const pictured = logo && logo !== broken;
  return (
    <h2
      className={cn(
        'm-0 font-serif text-[clamp(34px,5.4vw,72px)] leading-[1.02] font-semibold tracking-[-.012em] text-balance',
        'text-shadow-title incall:text-[clamp(30px,3.6vw,56px)]',
        pictured && 'leading-0'
      )}
    >
      {pictured ? (
        <img
          src={logo}
          alt={name}
          onError={() => setBroken(logo)}
          className={cn(
            'block max-h-[clamp(72px,20vh,180px)] max-w-[min(28rem,100%)] object-contain object-bottom-left drop-shadow-logo',
            'incall:upright:max-h-16'
          )}
        />
      ) : (
        name
      )}
    </h2>
  );
}

function Words({ says, short }: { says: Says; short: boolean }) {
  const { episode, meta, over } = says;
  return (
    <>
      {episode && (
        <p
          className={cn(
            'mx-0 mt-5.5 mb-0 flex flex-wrap items-baseline gap-x-3.5 gap-y-1',
            short && 'text-shadow-words'
          )}
        >
          {episode.name && (
            <span className="wp-info-epname font-serif text-[clamp(19px,1.7vw,24px)] leading-tight">
              {episode.name}
            </span>
          )}
          {episode.where && <span className="text-base text-dim">{episode.where}</span>}
        </p>
      )}
      {meta.length > 0 && (
        <p
          className={cn(
            'mx-0 mb-0 flex flex-wrap items-center gap-x-4.5 gap-y-1 text-[13.5px] text-dim tabular-nums',
            episode ? 'mt-2' : 'mt-5'
          )}
        >
          {meta.map(({ k, t }) => (
            <span key={k}>{t}</span>
          ))}
        </p>
      )}
      {over && (
        <p
          className={cn(
            'mx-0 mb-0 line-clamp-4 text-[15.5px] leading-[1.6] text-text/86',
            'max-[641px]:line-clamp-3 max-[641px]:text-[14.5px] low:line-clamp-2 incall:upright:line-clamp-2',
            episode || meta.length ? 'mt-4' : 'mt-4.5'
          )}
        >
          {over}
        </p>
      )}
    </>
  );
}

function Doing({ info, className, alone }: { info: InfoView; className: string; alone?: boolean }) {
  const text = useStore(info.store, s => s.doing),
    As = alone ? 'p' : 'span';
  return <As className={cn('text-[14.5px]', className)}>{text}</As>;
}

/** Who is in the room: their faces, then in words, in the live green once someone else is here. */
function People({ here: { faces, more, text, live } }: { here: Here }) {
  return (
    <p className={cn('m-0 inline-flex items-center gap-2.5 text-[13.5px]', live ? 'text-live' : 'text-dim')}>
      {faces.length > 0 && (
        <span aria-hidden="true" className="flex items-center">
          {faces.map(({ user, name, color, pic }) => (
            <Face
              key={user}
              name={name}
              color={color}
              pic={pic}
              className="wp-info-face -ml-1.5 size-6.5 text-xs ring-2 ring-page first:ml-0"
            />
          ))}
          {more > 0 && <span className="ml-1.5 text-xs tabular-nums">+{more}</span>}
        </span>
      )}
      <span>{text}</span>
    </p>
  );
}

function Actions({ says, info }: { says: Says; info: InfoView }) {
  const starting = useStore(info.store, s => s.starting);
  const off = ({ start }: Act) => !!start && start.id === starting;
  return (
    <Row className="wp-info-act mt-6.5 flex flex-wrap items-center gap-x-4.5 gap-y-2.5">
      {says.acts.map(act => (
        <Button
          key={act.k}
          data-k={act.k}
          variant={act.primary ? 'primary' : 'plain'}
          disabled={off(act)}
          onClick={() => info.press(act)}
          className={cn(
            'rounded-lg py-2.25 text-[15px] data-disabled:opacity-60',
            act.primary ? 'border-accent pr-4.5 pl-3.5 hover:brightness-108' : 'bg-page/60 px-4'
          )}
        >
          {act.icon && <Icon name={act.icon} />}
          {act.label}
        </Button>
      ))}
      {says.doing === 'beside' && <Doing info={info} className="" />}
      {says.here && <People here={says.here} />}
    </Row>
  );
}

const OVERLAY = cn(
  'px-2.5 py-1.25 text-[13.5px] text-dim',
  'not-data-disabled:hover:border-ink/10 not-data-disabled:hover:bg-page/62 not-data-disabled:hover:text-text'
);
/**
 * The overlay's call, chat and stickers as plain buttons: quieter than Play, louder than the dock. Who is in a call
 * already leads.
 */
function Overlay({ together }: { together: Together }) {
  const { who, inCall, canCall, chat, unread } = together;
  const button = (k: string, icon: string, label: string, does: (e: MouseEvent) => void, badge?: ReactNode) => (
    <Button key={k} data-k={k} variant="ghost" className={OVERLAY} onClick={does}>
      <Icon name={icon} className="text-lg" />
      {label}
      {badge}
    </Button>
  );
  const calls = !inCall && canCall;
  return (
    <Row className="mt-4 -ml-2.5 flex flex-wrap items-center gap-x-0.5 gap-y-1">
      {who && (
        <span
          className={cn(
            'mb-0.5 ml-2.5 flex flex-[1_0_100%] items-center gap-2 text-base text-live',
            'before:size-2 before:rounded-full before:bg-current before:ring-4 before:ring-live/18'
          )}
        >
          {who}
        </span>
      )}
      {calls &&
        button('voice', 'call', who ? 'Join with voice' : 'Voice call', () => void window.__wpOverlay?.call(false))}
      {calls &&
        button('video', 'videocam', who ? 'Join with video' : 'Video call', () => void window.__wpOverlay?.call(true))}
      {button(
        'chat',
        'chat',
        chat ? 'Hide chat' : 'Chat',
        () => window.__wpOverlay?.chat(),
        unread > 0 && !chat && (
          <span
            aria-label={`${unread} unread`}
            className="box-border min-w-4.5 rounded-[9px] bg-fill px-1.25 text-center text-[11.5px] leading-4.5 font-semibold text-on-accent tabular-nums"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )
      )}
      {button('stickers', 'emoji_emotions', 'Stickers', e => {
        e.stopPropagation(); // (a click on the page shuts the tray)
        window.__wpOverlay?.stickers();
      })}
    </Row>
  );
}

export function Info({ info }: { info: InfoView }) {
  const says = useStore(info.store, s => s.says);
  if (!says) return null;
  const short = says.doing === 'alone';
  return (
    <>
      <Title title={says.title} />
      <Words says={says} short={short} />
      {says.allWatched && (
        <p className="mx-0 mt-5.5 mb-0 text-[14.5px] text-text/86">The room has watched every episode.</p>
      )}
      {short ? (
        <Doing
          info={info}
          alone
          className="mx-0 mt-5.5 mb-0 animate-[wp-info-in_.4s_ease_1.5s_both] text-text/86 in-[[class~=wp-info-out]]:invisible motion-reduce:animate-none"
        />
      ) : (
        <Actions says={says} info={info} />
      )}
      {says.together && <Overlay together={says.together} />}
      {says.strip && <ShowStrip strip={says.strip} lookAt={info.lookAt} />}
    </>
  );
}
